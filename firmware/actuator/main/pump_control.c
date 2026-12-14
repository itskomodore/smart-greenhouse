#include "pump_control.h"

#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_check.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "nvs.h"

#define PUMP_GPIO GPIO_NUM_17
#define US_PER_SECOND INT64_C(1000000)
#define HISTORY_SIZE 64

typedef struct {
    int64_t expires_ms;
    uint16_t max_s;
    uint8_t code;
    char id[65];
} command_record_t;

static const char *TAG = "pump_control";
static command_record_t history[HISTORY_SIZE];
static nvs_handle_t history_nvs;
static bool storage_ready;
static atomic_bool time_synced;
static char last_id[65];
static esp_timer_handle_t run_timer;

// The timer ISR and shutdown handler share the same lock as pump transitions.
static portMUX_TYPE pump_lock = portMUX_INITIALIZER_UNLOCKED;
static int64_t deadline_us;
static bool shutting_down;

static void IRAM_ATTR drive_off(void)
{
    gpio_set_level(PUMP_GPIO, 0);
    deadline_us = 0;
}

static void IRAM_ATTR on_timeout(void *arg)
{
    portENTER_CRITICAL_ISR(&pump_lock);
    if (deadline_us && esp_timer_get_time() >= deadline_us) {
        drive_off();
    }
    portEXIT_CRITICAL_ISR(&pump_lock);
}

static void pump_shutdown(void)
{
    portENTER_CRITICAL(&pump_lock);
    shutting_down = true;
    drive_off();
    portEXIT_CRITICAL(&pump_lock);
}

static esp_err_t switch_pump(unsigned max_s)
{
    portENTER_CRITICAL(&pump_lock);
    drive_off();
    // A one-shot timer that has fired or was never armed is already stopped.
    esp_timer_stop(run_timer);

    esp_err_t error = ESP_OK;
    if (max_s) {
        if (shutting_down) {
            error = ESP_ERR_INVALID_STATE;
        } else {
            deadline_us = esp_timer_get_time() + max_s * US_PER_SECOND;
            error = esp_timer_start_once_at(run_timer, deadline_us);
            if (error == ESP_OK) {
                error = gpio_set_level(PUMP_GPIO, 1);
            }
            if (error != ESP_OK) {
                drive_off();
                esp_timer_stop(run_timer);
            }
        }
    }
    portEXIT_CRITICAL(&pump_lock);
    return error;
}

static int64_t wall_time_ms(void)
{
    struct timeval now;
    gettimeofday(&now, NULL);
    return (int64_t)now.tv_sec * 1000 + now.tv_usec / 1000;
}

static void record_key(char key[8], unsigned slot)
{
    snprintf(key, 8, "cmd%u", slot);
}

static bool save_record(unsigned slot, const command_record_t *record)
{
    char key[8];
    record_key(key, slot);
    esp_err_t error = nvs_set_blob(history_nvs, key, record, sizeof(*record));
    if (error == ESP_OK) {
        error = nvs_commit(history_nvs);
    }
    if (error != ESP_OK) {
        ESP_LOGE(TAG, "Command history write failed: %s", esp_err_to_name(error));
        storage_ready = false;
        switch_pump(0);
        return false;
    }
    history[slot] = *record;
    return true;
}

esp_err_t pump_control_init_gpio(void)
{
    const gpio_config_t config = {
        .pin_bit_mask = UINT64_C(1) << PUMP_GPIO,
        .mode = GPIO_MODE_OUTPUT,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
    };
    ESP_RETURN_ON_ERROR(gpio_set_level(PUMP_GPIO, 0), TAG, "set initial pump level");
    return gpio_config(&config);
}

esp_err_t pump_control_init(void)
{
    const esp_timer_create_args_t timer = {
        .callback = on_timeout,
        .dispatch_method = ESP_TIMER_ISR,
        .name = "pump cutoff",
    };
    ESP_RETURN_ON_ERROR(esp_timer_create(&timer, &run_timer), TAG, "create cutoff timer");
    ESP_RETURN_ON_ERROR(esp_register_shutdown_handler(pump_shutdown), TAG, "register fail-off handler");
    ESP_RETURN_ON_ERROR(nvs_open("pump_history", NVS_READWRITE, &history_nvs), TAG, "open command history");

    for (unsigned slot = 0; slot < HISTORY_SIZE; ++slot) {
        char key[8];
        record_key(key, slot);
        size_t size = sizeof(history[slot]);
        esp_err_t error = nvs_get_blob(history_nvs, key, &history[slot], &size);
        if (error == ESP_ERR_NVS_NOT_FOUND) {
            continue;
        }
        ESP_RETURN_ON_ERROR(error, TAG, "read command history");
        ESP_RETURN_ON_FALSE(size == sizeof(history[slot]) && history[slot].id[64] == '\0',
                            ESP_ERR_INVALID_SIZE, TAG, "invalid command history");
    }
    storage_ready = true;
    return ESP_OK;
}

void pump_control_time_synced(void)
{
    atomic_store(&time_synced, true);
}

void pump_control_get(pump_state_t *state)
{
    portENTER_CRITICAL(&pump_lock);
    int64_t remaining_us = deadline_us - esp_timer_get_time();
    if (deadline_us && remaining_us <= 0) {
        drive_off();
    }
    portEXIT_CRITICAL(&pump_lock);

    memcpy(state->id, last_id, sizeof(state->id));
    state->on = remaining_us > 0;
    state->remaining_s = state->on ? (remaining_us + US_PER_SECOND - 1) / US_PER_SECOND : 0;
}

static otCoapCode replay(const command_record_t *record, pump_state_t *reply)
{
    if (record->code == OT_COAP_CODE_CHANGED) {
        memcpy(reply->id, record->id, sizeof(reply->id));
        reply->on = record->max_s != 0;
        reply->remaining_s = record->max_s;
    }
    return record->code;
}

otCoapCode pump_control_apply(const pump_command_t *command, pump_state_t *reply)
{
    bool synchronized = atomic_load(&time_synced);
    int64_t now = synchronized ? wall_time_ms() : 0;
    int slot = -1;
    for (int i = 0; i < HISTORY_SIZE; ++i) {
        const command_record_t *record = &history[i];
        if (strcmp(command->id, record->id) == 0) {
            return replay(record, reply);
        }
        if (record->expires_ms <= now && (slot < 0 || record->expires_ms < history[slot].expires_ms)) {
            slot = i;
        }
    }
    if (!synchronized) {
        return OT_COAP_CODE_SERVICE_UNAVAILABLE;
    }
    if (command->expires_ms <= now) {
        return OT_COAP_CODE_REQUEST_INCOMPLETE;
    }
    if (!command->on) {
        switch_pump(0);
        memcpy(last_id, command->id, sizeof(last_id));
    }
    if (!storage_ready || slot < 0) {
        return OT_COAP_CODE_SERVICE_UNAVAILABLE;
    }

    command_record_t record = {
        .expires_ms = command->expires_ms,
        .max_s = command->on ? command->max_s : 0,
        .code = OT_COAP_CODE_SERVICE_UNAVAILABLE,
    };
    memcpy(record.id, command->id, sizeof(record.id));

    // Persist the ON intent first. A reset between writes must never repeat a run.
    if (command->on) {
        if (!save_record(slot, &record)) {
            return OT_COAP_CODE_SERVICE_UNAVAILABLE;
        }
        if (command->expires_ms <= wall_time_ms()) {
            record.code = OT_COAP_CODE_REQUEST_INCOMPLETE;
        } else if (switch_pump(command->max_s) == ESP_OK) {
            memcpy(last_id, command->id, sizeof(last_id));
            record.code = OT_COAP_CODE_CHANGED;
        }
    } else {
        record.code = OT_COAP_CODE_CHANGED;
    }
    if (!save_record(slot, &record)) {
        return OT_COAP_CODE_SERVICE_UNAVAILABLE;
    }
    return replay(&record, reply);
}

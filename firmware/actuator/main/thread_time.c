#include "thread_time.h"

#include <stdint.h>
#include <string.h>
#include <sys/time.h>

#include "esp_log.h"
#include "esp_openthread.h"
#include "esp_openthread_lock.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "openthread/message.h"
#include "openthread/thread.h"
#include "openthread/udp.h"
#include "pump_control.h"

#define NTP_PORT 123
#define NTP_SIZE 48
#define RESPONSE_TIMEOUT_US (5LL * 1000000)
#define RETRY_US (30LL * 1000000)
#define REFRESH_US (3600LL * 1000000)
#define NTP_UNIX_OFFSET 2208988800LL
/* Choose the NTP era nearest to the present (approximately 2026). */
#define NTP_ERA_THRESHOLD 1820000000U

static const char *TAG = "thread_time";
static otUdpSocket socket;
static otIp6Address server_address;
static esp_timer_handle_t timer;
static bool socket_open;
static uint8_t cookie[8];
static bool outstanding;
static int64_t query_started;
static int64_t next_query;

static uint32_t read_be32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) | p[3];
}

/* OpenThread invokes this callback while its lock is held. */
static void receive_time(void *context, otMessage *message, const otMessageInfo *info)
{
    (void)context;
    uint8_t packet[NTP_SIZE];
    uint16_t offset = otMessageGetOffset(message);
    uint16_t length = otMessageGetLength(message);
    int64_t now = esp_timer_get_time();
    int64_t round_trip = now - query_started;
    if (!outstanding || round_trip >= RESPONSE_TIMEOUT_US || info->mPeerPort != NTP_PORT ||
        !otIp6IsAddressEqual(&info->mPeerAddr, &server_address) ||
        length < offset || length - offset < NTP_SIZE ||
        otMessageRead(message, offset, packet, sizeof(packet)) != sizeof(packet)) {
        return;
    }
    unsigned int version = (packet[0] >> 3) & 7;
    uint32_t seconds = read_be32(packet + 40);
    uint32_t fraction = read_be32(packet + 44);
    if ((packet[0] >> 6) == 3 || (version != 3 && version != 4) ||
        (packet[0] & 7) != 4 || packet[1] == 0 || packet[1] > 15 ||
        memcmp(packet + 24, cookie, sizeof(cookie)) != 0 ||
        (seconds == 0 && fraction == 0)) {
        return;
    }
    int64_t ntp_seconds = seconds;
    if (seconds < NTP_ERA_THRESHOLD) {
        ntp_seconds += (1LL << 32);
    }
    int64_t fraction_us = (int64_t)(((uint64_t)fraction * 1000000) >> 32);
    // Bound the reply's travel time so it cannot extend a command's validity.
    int64_t unix_us = (ntp_seconds - NTP_UNIX_OFFSET) * 1000000 + fraction_us + round_trip;
    struct timeval tv = {
        .tv_sec = (time_t)(unix_us / 1000000),
        .tv_usec = (suseconds_t)(unix_us % 1000000),
    };
    if (settimeofday(&tv, NULL) != 0) {
        ESP_LOGE(TAG, "Could not set clock");
        return;
    }
    outstanding = false;
    next_query = now + REFRESH_US;
    pump_control_time_synced();
    ESP_LOGI(TAG, "Actuator clock synchronized");
}

/* Caller holds the OpenThread lock. */
static void query_time(otInstance *instance)
{
    if (otThreadGetDeviceRole(instance) < OT_DEVICE_ROLE_CHILD) {
        outstanding = false;
        return;
    }
    uint8_t packet[NTP_SIZE] = {0};
    packet[0] = 0x23; /* NTPv4 client */
    do {
        esp_fill_random(cookie, sizeof(cookie));
    } while (memcmp(cookie, (uint8_t[8]){0}, sizeof(cookie)) == 0);
    memcpy(packet + 40, cookie, sizeof(cookie));
    outstanding = false;
    otMessage *message = otUdpNewMessage(instance, NULL);
    if (!message) {
        ESP_LOGW(TAG, "Could not allocate NTP packet");
        return;
    }
    otError error = otMessageAppend(message, packet, sizeof(packet));
    if (error == OT_ERROR_NONE) {
        otMessageInfo info = {0};
        info.mPeerAddr = server_address;
        info.mPeerPort = NTP_PORT;
        query_started = esp_timer_get_time();
        error = otUdpSend(instance, &socket, message, &info);
    }
    if (error != OT_ERROR_NONE) {
        otMessageFree(message);
        ESP_LOGW(TAG, "Could not send NTP packet: %d", error);
        return;
    }
    outstanding = true;
}

static void on_timer(void *arg)
{
    (void)arg;
    if (!esp_openthread_lock_acquire(portMAX_DELAY)) {
        return;
    }
    int64_t now = esp_timer_get_time();
    if (now >= next_query) {
        next_query = now + RETRY_US;
        query_time(esp_openthread_get_instance());
    }
    esp_openthread_lock_release();
}

esp_err_t thread_time_start(const otIp6Address *server)
{
    if (!server) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!esp_openthread_lock_acquire(portMAX_DELAY)) {
        return ESP_FAIL;
    }
    otInstance *instance = esp_openthread_get_instance();
    if (!instance) {
        esp_openthread_lock_release();
        return ESP_ERR_INVALID_STATE;
    }
    esp_err_t result = ESP_OK;
    if (!socket_open) {
        otError error = otUdpOpen(instance, &socket, receive_time, NULL);
        if (error == OT_ERROR_NONE) {
            otSockAddr local = {0};
            error = otUdpBind(instance, &socket, &local, OT_NETIF_THREAD_INTERNAL);
            if (error != OT_ERROR_NONE) {
                otUdpClose(instance, &socket);
            }
        }
        if (error != OT_ERROR_NONE) {
            ESP_LOGE(TAG, "Could not open Thread UDP socket: %d", error);
            result = ESP_FAIL;
            goto done;
        }
        socket_open = true;
    }
    if (!timer) {
        esp_timer_create_args_t args = {
            .callback = on_timer,
            .name = "thread_sntp",
        };
        result = esp_timer_create(&args, &timer);
        if (result != ESP_OK) {
            goto done;
        }
        result = esp_timer_start_periodic(timer, RETRY_US);
        if (result != ESP_OK) {
            esp_timer_delete(timer);
            timer = NULL;
            goto done;
        }
    }
    server_address = *server;
    next_query = esp_timer_get_time() + RETRY_US;
    query_time(instance);
done:
    esp_openthread_lock_release();
    return result;
}

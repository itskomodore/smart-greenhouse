#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "openthread/coap.h"

typedef struct {
    char id[65];
    int64_t expires_ms;
    unsigned max_s;
    bool on;
} pump_command_t;

typedef struct {
    char id[65];
    bool on;
    unsigned remaining_s;
} pump_state_t;

esp_err_t pump_control_init_gpio(void);
esp_err_t pump_control_init(void);
void pump_control_time_synced(void);

// Only the OpenThread resource handler calls these functions.
void pump_control_get(pump_state_t *state);
otCoapCode pump_control_apply(const pump_command_t *command, pump_state_t *reply);

/*
 * SPDX-FileCopyrightText: 2021-2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 *
 * OpenThread Command Line Example
 *
 * This example code is in the Public Domain (or CC0 licensed, at your option.)
 *
 * Unless required by applicable law or agreed to in writing, this
 * software is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
 * CONDITIONS OF ANY KIND, either express or implied.
*/

#include <stdio.h>
#include <unistd.h>
#include <string.h>

#include "sdkconfig.h"
#include "esp_err.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_sntp.h"
#include "esp_netif_types.h"
#include "esp_openthread.h"
#include "esp_openthread_lock.h"
#include "esp_openthread_netif_glue.h"
#include "esp_openthread_types.h"
#include "esp_ot_config.h"
#include "esp_vfs_eventfd.h"
#include "nvs_flash.h"
#include "ot_examples_common.h"
#include "openthread/dataset.h"
#include "openthread/thread.h"
#include "openthread/thread_ftd.h"
#include "pump_control.h"
#include "pump_coap.h"
#include "thread_time.h"

#if CONFIG_OPENTHREAD_STATE_INDICATOR_ENABLE
#include "ot_led_strip.h"
#endif

#if CONFIG_OPENTHREAD_CLI_ESP_EXTENSION
#include "esp_ot_cli_extension.h"
#endif // CONFIG_OPENTHREAD_CLI_ESP_EXTENSION

#if CONFIG_ESP_COEX_EXTERNAL_COEXIST_ENABLE
#include "ext_coex_cmd.h"
#endif

#define TAG "ot_esp_cli"

static otIp6Address time_server;
static bool use_thread_sntp;

static void on_time_synced(struct timeval *tv)
{
    (void)tv;
    pump_control_time_synced();
    ESP_LOGI(TAG, "Actuator clock synchronized");
}

static void start_time_sync(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    esp_err_t error;
    if (use_thread_sntp) {
        error = thread_time_start(&time_server);
    } else {
        esp_netif_t *netif = esp_openthread_get_netif();
        error = netif ? esp_netif_set_default_netif(netif) : ESP_ERR_INVALID_STATE;
        if (error == ESP_OK) {
            error = esp_netif_sntp_start();
        }
    }
    if (error == ESP_OK) {
        ESP_LOGI(TAG, "%s SNTP started for %s", use_thread_sntp ? "OpenThread UDP" : "lwIP",
                 CONFIG_ACTUATOR_SNTP_SERVER);
    } else {
        ESP_LOGE(TAG, "Could not start Thread SNTP: %s", esp_err_to_name(error));
    }
}

void app_main(void)
{
    // Used eventfds:
    // * netif
    // * ot task queue
    // * radio driver
    esp_vfs_eventfd_config_t eventfd_config = {
        .max_fds = 3,
    };

    ESP_ERROR_CHECK(pump_control_init_gpio());
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(pump_control_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
#if CONFIG_OPENTHREAD_PLATFORM_NETIF
    ESP_ERROR_CHECK(esp_netif_init());
#endif
    ESP_ERROR_CHECK(esp_vfs_eventfd_register(&eventfd_config));

    if (CONFIG_ACTUATOR_SNTP_SERVER[0] != '\0') {
        use_thread_sntp = otIp6AddressFromString(CONFIG_ACTUATOR_SNTP_SERVER, &time_server) == OT_ERROR_NONE;
        if (!use_thread_sntp) {
            esp_sntp_config_t sntp = ESP_NETIF_SNTP_DEFAULT_CONFIG(CONFIG_ACTUATOR_SNTP_SERVER);
            sntp.sync_cb = on_time_synced;
            sntp.wait_for_sync = false;
            sntp.start = false;
            ESP_ERROR_CHECK(esp_netif_sntp_init(&sntp));
        }
        ESP_ERROR_CHECK(esp_event_handler_register(OPENTHREAD_EVENT, OPENTHREAD_EVENT_ATTACHED,
                                                   start_time_sync, NULL));
    }

#if CONFIG_OPENTHREAD_CLI
    ot_console_start();
    ot_register_external_commands();
#if CONFIG_ESP_COEX_EXTERNAL_COEXIST_ENABLE
    register_cmd_extcoex();
#endif
#endif

    static esp_openthread_config_t config = {
#if CONFIG_OPENTHREAD_PLATFORM_NETIF
        .netif_config = ESP_NETIF_DEFAULT_OPENTHREAD(),
#endif
        .platform_config = {
            .radio_config = ESP_OPENTHREAD_DEFAULT_RADIO_CONFIG(),
            .host_config = ESP_OPENTHREAD_DEFAULT_HOST_CONFIG(),
            .port_config = ESP_OPENTHREAD_DEFAULT_PORT_CONFIG(),
        },
    };

    ESP_ERROR_CHECK(esp_openthread_start(&config));

    otInstance *instance = esp_openthread_get_instance();
    otLinkModeConfig mode = {
        .mRxOnWhenIdle = true,
        .mDeviceType = true,
        .mNetworkData = true,
    };
    ESP_ERROR_CHECK(esp_openthread_lock_acquire(portMAX_DELAY) ? ESP_OK : ESP_FAIL);
    otError mode_error = otThreadSetLinkMode(instance, mode);
    otError router_error = otThreadSetRouterEligible(instance, false);
    otError coap_error = pump_coap_start(instance);
    esp_err_t join_error = ESP_OK;
    if (mode_error == OT_ERROR_NONE && router_error == OT_ERROR_NONE && coap_error == OT_ERROR_NONE) {
        otOperationalDatasetTlvs dataset;
        otError dataset_error = otDatasetGetActiveTlvs(instance, &dataset);
        if (dataset_error == OT_ERROR_NONE) {
            join_error = esp_openthread_auto_start(&dataset);
#if CONFIG_ACTUATOR_PROVISION_THREAD_FROM_CONFIG
        } else if (dataset_error == OT_ERROR_NOT_FOUND) {
            join_error = esp_openthread_auto_start(NULL);
#endif
        }
    }
    esp_openthread_lock_release();
    ESP_ERROR_CHECK(mode_error == OT_ERROR_NONE ? ESP_OK : ESP_FAIL);
    ESP_ERROR_CHECK(router_error == OT_ERROR_NONE ? ESP_OK : ESP_FAIL);
    ESP_ERROR_CHECK(coap_error == OT_ERROR_NONE ? ESP_OK : ESP_FAIL);
    ESP_ERROR_CHECK(join_error);

#if CONFIG_OPENTHREAD_CLI_ESP_EXTENSION
    esp_cli_custom_command_init();
#endif
#if CONFIG_OPENTHREAD_STATE_INDICATOR_ENABLE
    ESP_ERROR_CHECK(esp_openthread_state_indicator_init(esp_openthread_get_instance()));
#endif
}

idf_component_register(SRCS "esp_ot_cli.c" "pump_control.c" "pump_coap.c" "thread_time.c"
                       INCLUDE_DIRS "."
                       REQUIRES esp_driver_gpio esp_timer nvs_flash esp_netif openthread)

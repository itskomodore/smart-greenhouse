#pragma once

#include "esp_err.h"
#include "openthread/ip6.h"

/* Call from the event task after Thread attaches; safe to call again on reattach. */
esp_err_t thread_time_start(const otIp6Address *server);

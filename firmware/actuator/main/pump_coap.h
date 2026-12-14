#pragma once

#include <openthread/error.h>
#include <openthread/instance.h>

/* Caller holds the OpenThread lock. */
otError pump_coap_start(otInstance *instance);

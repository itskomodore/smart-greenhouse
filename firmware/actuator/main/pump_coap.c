#include "pump_coap.h"
#include "pump_control.h"

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include <cJSON.h>
#include <openthread/coap.h>
#include <openthread/ip6.h>
#include <openthread/message.h>

#define MAX_PAYLOAD 512

/* Accept only a flat object of strings and JSON numbers. This also bounds
 * cJSON's recursion and rejects embedded NULs before decoding strings. */
static bool json_string(const char **cursor)
{
    if (*(*cursor)++ != '"') {
        return false;
    }
    while (**cursor && **cursor != '"') {
        unsigned char ch = (unsigned char)*(*cursor)++;
        if (ch < 0x20) {
            return false;
        }
        if (ch == '\\') {
            char esc = *(*cursor)++;
            if (!esc) {
                return false;
            }
            if (esc == 'u') {
                for (int i = 0; i < 4; i++) {
                    if (!(*cursor)[i] || !isxdigit((unsigned char)(*cursor)[i])) {
                        return false;
                    }
                }
                if (strncmp(*cursor, "0000", 4) == 0) {
                    return false;
                }
                *cursor += 4;
            } else if (!strchr("\"\\/bfnrt", esc)) {
                return false;
            }
        }
    }
    if (**cursor != '"') {
        return false;
    }
    ++*cursor;
    return true;
}

static void whitespace(const char **cursor)
{
    while (**cursor == ' ' || **cursor == '\t' || **cursor == '\n' || **cursor == '\r') {
        ++*cursor;
    }
}

static bool json_number(const char **cursor)
{
    if (**cursor == '-') {
        ++*cursor;
    }
    if (**cursor == '0') {
        ++*cursor;
    } else {
        if (**cursor < '1' || **cursor > '9') {
            return false;
        }
        while (**cursor >= '0' && **cursor <= '9') {
            ++*cursor;
        }
    }
    if (**cursor == '.') {
        ++*cursor;
        if (**cursor < '0' || **cursor > '9') {
            return false;
        }
        while (**cursor >= '0' && **cursor <= '9') {
            ++*cursor;
        }
    }
    if (**cursor == 'e' || **cursor == 'E') {
        ++*cursor;
        if (**cursor == '+' || **cursor == '-') {
            ++*cursor;
        }
        if (**cursor < '0' || **cursor > '9') {
            return false;
        }
        while (**cursor >= '0' && **cursor <= '9') {
            ++*cursor;
        }
    }
    return true;
}

static bool flat_json(const char *cursor)
{
    whitespace(&cursor);
    if (*cursor++ != '{') {
        return false;
    }
    whitespace(&cursor);
    if (*cursor == '}') {
        ++cursor;
        whitespace(&cursor);
        return *cursor == '\0';
    }
    for (;;) {
        if (*cursor != '"' || !json_string(&cursor)) {
            return false;
        }
        whitespace(&cursor);
        if (*cursor++ != ':') {
            return false;
        }
        whitespace(&cursor);
        if (*cursor == '"') {
            if (!json_string(&cursor)) {
                return false;
            }
        } else if (!json_number(&cursor)) {
            return false;
        }
        whitespace(&cursor);
        if (*cursor == '}') {
            ++cursor;
            whitespace(&cursor);
            return *cursor == '\0';
        }
        if (*cursor++ != ',') {
            return false;
        }
        whitespace(&cursor);
    }
}

static int digits(const char *s, unsigned n)
{
    int value = 0;
    for (unsigned i = 0; i < n; i++) {
        if (s[i] < '0' || s[i] > '9') {
            return -1;
        }
        value = value * 10 + s[i] - '0';
    }
    return value;
}

static bool parse_expiry(const char *s, int64_t *out)
{
    size_t len = strlen(s);
    if (len != 20 && len != 24) {
        return false;
    }
    if (s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':' ||
        s[len - 1] != 'Z' || (len == 24 && s[19] != '.')) {
        return false;
    }
    int y = digits(s, 4), m = digits(s + 5, 2), d = digits(s + 8, 2);
    int h = digits(s + 11, 2), min = digits(s + 14, 2), sec = digits(s + 17, 2);
    int ms = len == 24 ? digits(s + 20, 3) : 0;
    static const int month_days[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (y < 1 || m < 1 || m > 12 || d < 1 || h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 ||
        sec > 59 || ms < 0) {
        return false;
    }
    bool leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    if (d > month_days[m - 1] + (m == 2 && leap)) {
        return false;
    }
    int year = y - (m <= 2);
    int era = year / 400;
    unsigned yoe = (unsigned)(year - era * 400);
    unsigned mp = (unsigned)(m + (m > 2 ? -3 : 9));
    unsigned doy = (153 * mp + 2) / 5 + (unsigned)d - 1;
    int64_t days = (int64_t)era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    *out = ((days * 24 + h) * 3600 + min * 60 + sec) * 1000 + ms;
    return true;
}

static bool valid_id(const char *id)
{
    size_t len = strlen(id);
    if (!len || len > 64) {
        return false;
    }
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)id[i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
              c == '_' || c == '.' || c == ':' || c == '-')) {
            return false;
        }
    }
    return true;
}

static bool parse_command(const char *payload, pump_command_t *cmd)
{
    if (!flat_json(payload)) {
        return false;
    }
    cJSON *root = cJSON_Parse(payload);
    if (!cJSON_IsObject(root)) {
        cJSON_Delete(root);
        return false;
    }
    const cJSON *id = NULL, *exp = NULL, *action = NULL, *max = NULL, *item;
    bool ok = true;
    cJSON_ArrayForEach(item, root)
    {
        const cJSON **slot = NULL;
        if (!strcmp(item->string, "id")) {
            slot = &id;
        } else if (!strcmp(item->string, "exp")) {
            slot = &exp;
        } else if (!strcmp(item->string, "cmd")) {
            slot = &action;
        } else if (!strcmp(item->string, "max_s")) {
            slot = &max;
        }
        if (!slot || *slot) {
            ok = false;
            break;
        }
        *slot = item;
    }
    if (!ok || !cJSON_IsString(id) || !cJSON_IsString(exp) || !cJSON_IsString(action) ||
        !valid_id(id->valuestring) || !parse_expiry(exp->valuestring, &cmd->expires_ms)) {
        ok = false;
    }
    if (ok) {
        cmd->on = !strcmp(action->valuestring, "on");
        if (!cmd->on && strcmp(action->valuestring, "off")) {
            ok = false;
        }
        if (cmd->on) {
            if (!cJSON_IsNumber(max) || !isfinite(max->valuedouble) || max->valuedouble < 1 ||
                max->valuedouble > 600 || floor(max->valuedouble) != max->valuedouble) {
                ok = false;
            } else {
                cmd->max_s = (unsigned)max->valuedouble;
            }
        } else if (max) {
            ok = false;
        }
        if (ok) {
            strcpy(cmd->id, id->valuestring);
        }
    }
    cJSON_Delete(root);
    return ok;
}

static void respond(otInstance *instance, const otMessage *request, const otMessageInfo *info,
                    otCoapCode code, const char *payload)
{
    otMessage *response = otCoapNewMessage(instance, NULL);
    if (!response) {
        return;
    }
    otCoapType type = otCoapMessageGetType(request) == OT_COAP_TYPE_CONFIRMABLE
                          ? OT_COAP_TYPE_ACKNOWLEDGMENT
                          : OT_COAP_TYPE_NON_CONFIRMABLE;
    otError error = otCoapMessageInitResponse(response, request, type, code);
    if (error == OT_ERROR_NONE && payload) {
        error =
            otCoapMessageAppendContentFormatOption(response, OT_COAP_OPTION_CONTENT_FORMAT_JSON);
    }
    if (error == OT_ERROR_NONE && payload) {
        error = otCoapMessageSetPayloadMarker(response);
    }
    if (error == OT_ERROR_NONE && payload) {
        error = otMessageAppend(response, payload, (uint16_t)strlen(payload));
    }
    if (error == OT_ERROR_NONE) {
        error = otCoapSendResponse(instance, response, info);
    }
    if (error != OT_ERROR_NONE) {
        otMessageFree(response);
    }
}

static void handle_request(void *context, otMessage *message, const otMessageInfo *info)
{
    otInstance *instance = context;
    if (info->mSockAddr.mFields.m8[0] == 0xff) {
        return;
    }
    otCoapType type = otCoapMessageGetType(message);
    if (type != OT_COAP_TYPE_CONFIRMABLE && type != OT_COAP_TYPE_NON_CONFIRMABLE) {
        return;
    }
    otCoapCode method = otCoapMessageGetCode(message), code;
    pump_state_t state = {0};
    char reply[160];
    const char *body = NULL;
    if (method == OT_COAP_CODE_GET) {
        pump_control_get(&state);
        if (state.id[0]) {
            snprintf(reply, sizeof(reply), "{\"id\":\"%s\",\"pump\":\"%s\",\"remaining_s\":%u}",
                     state.id, state.on ? "on" : "off", state.remaining_s);
        } else {
            snprintf(reply, sizeof(reply), "{\"id\":null,\"pump\":\"%s\",\"remaining_s\":%u}",
                     state.on ? "on" : "off", state.remaining_s);
        }
        code = OT_COAP_CODE_CONTENT;
        body = reply;
    } else if (method == OT_COAP_CODE_PUT) {
        uint16_t offset = otMessageGetOffset(message), length = otMessageGetLength(message);
        char payload[MAX_PAYLOAD + 1];
        pump_command_t command = {0};
        if (length < offset || length - offset > MAX_PAYLOAD ||
            otMessageRead(message, offset, payload, length - offset) != length - offset ||
            memchr(payload, '\0', length - offset)) {
            code = OT_COAP_CODE_BAD_REQUEST;
        } else {
            payload[length - offset] = '\0';
            if (!parse_command(payload, &command)) {
                code = OT_COAP_CODE_BAD_REQUEST;
            } else {
                code = pump_control_apply(&command, &state);
                if (code == OT_COAP_CODE_CHANGED) {
                    if (state.on) {
                        snprintf(reply, sizeof(reply),
                                 "{\"id\":\"%s\",\"pump\":\"on\",\"remaining_s\":%u}", state.id,
                                 state.remaining_s);
                    } else {
                        snprintf(reply, sizeof(reply), "{\"id\":\"%s\",\"pump\":\"off\"}",
                                 state.id);
                    }
                    body = reply;
                }
            }
        }
    } else {
        code = OT_COAP_CODE_METHOD_NOT_ALLOWED;
    }
    respond(instance, message, info, code, body);
}

static otCoapResource resource = {.mUriPath = "pump", .mHandler = handle_request};

otError pump_coap_start(otInstance *instance)
{
    otError error = otCoapStart(instance, 5684);
    if (error == OT_ERROR_NONE) {
        resource.mContext = instance;
        otCoapAddResource(instance, &resource);
    }
    return error;
}

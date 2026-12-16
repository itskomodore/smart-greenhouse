# Edge ↔ actuator: CoAP contract

## Actuator

The [actuator firmware](../firmware/actuator/README.md) serves IPv6 CoAP on UDP
5684. The edge adapter lives in `edge/src/integrations/actuator/adapter.ts`.
```
PUT /pump   {"cmd":"on","max_s":60,"id":"<uuid>","exp":"<ISO>"}   → 2.04 {"id":"<uuid>","pump":"on","remaining_s":60}
PUT /pump   {"cmd":"off","id":"<uuid>","exp":"<ISO>"}              → 2.04 {"id":"<uuid>","pump":"off"}
GET /pump                                                          → 2.05 {"id":null|"<uuid>","pump":"on|off","remaining_s":n}
```
`exp` is a UTC timestamp in the format emitted by `Date.toISOString()`.
New commands at or past `exp` get `4.08` without changing the output. ON
requires integer `max_s` from 1 to 600, enforced by a local timer. The output
starts off at boot. A duplicate ID returns the cached command reply without
reapplying it. Use GET for current output and remaining time.

The actuator persists command IDs across reset. It retains up to 64 records,
reclaiming expired entries as needed. A new PUT gets `5.03` if the actuator
cannot validate expiry or record the command. A valid OFF can still drive
the output low if recording fails.


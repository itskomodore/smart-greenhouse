# Sensor → edge: CoAP contract

## CoAP (sensor ingest) — UDP `COAP_PORT`
| Method/Path | Behaviour |
|---|---|
| `POST` or `PUT /sensor` | JSON `{"t":23.41,"rh":55.20,"light":812,"soil":1530}` (+ optional `"id":"node-a"`). Valid → store, reply `2.04 Changed` (PUT) / `2.01 Created` (POST). Invalid → `4.00` + short text. Unsupported content → `4.15`. Never throws. |
| `GET /health` | `2.05` JSON `{"ok":true,"db":bool,"uptime_s":n}` |

Validation: object; `t` number −40..85; `rh` number 0..100; `light`,`soil` integer 0..4095; `id` optional string `^[A-Za-z0-9_.:-]{1,64}$`; unknown keys ignored; payload ≤ 256 B.
`node_id = id ?? CoAP source address`. `ts` = server receipt time (ISO UTC).
`soil_pct = clamp((dry−soil)/(dry−wet)·100, 0, 100)`, `light_pct = light/4095·100`. Dry/wet from settings.


## Known integration mismatch

The sensor firmware currently emits `null` on sensor read errors; edge rejects the entire payload because all four measurements must be numbers. This behavior is not yet reconciled.

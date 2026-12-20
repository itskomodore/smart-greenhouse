# Sensor → edge: CoAP contract

## CoAP (sensor ingest) — UDP `COAP_PORT`
| Method/Path | Behaviour |
|---|---|
| `POST` or `PUT /sensor` | JSON `{"t":23.41,"rh":55.20,"light":812,"soil":1530}` (+ optional `"id":"node-a"`). Valid → store, reply `2.04 Changed` (PUT) / `2.01 Created` (POST). Invalid → `4.00` + short text. Unsupported content → `4.15`. Never throws. |
| `GET /health` | `2.05` JSON `{"ok":true,"db":bool,"uptime_s":n}` |

All four keys are required. Numeric limits are −40..85 for `t`, 0..100 for `rh`, and integers 0..4095 for `light` and `soil`. An optional `id` must match `^[A-Za-z0-9_.:-]{1,64}$`. Unknown keys are ignored. The body is limited to 256 bytes.
`node_id = id ?? CoAP source address`. `ts` = server receipt time (ISO UTC).
`soil_pct = clamp((dry−soil)/(dry−wet)·100, 0, 100)`, `light_pct = light/4095·100`. Dry/wet from settings.


## Partial readings

The SHT41 supplies `t` and `rh` as a pair. The ADC supplies `light` and `soil` as a pair. One failed group may send two explicit JSON nulls. The other must be complete and valid. Missing keys, a single null, or four nulls receive `4.00`.

- `{"t":null,"rh":null,"light":812,"soil":1530}` preserves both probes. Soil remains eligible for irrigation checks.
- `{"t":23.41,"rh":55.2,"light":null,"soil":null}` preserves air readings. The controller blocks new starts until a valid soil sample passes the jump filter. A missing probe cannot supply a calibration point.

The firmware sends unmodified soil ADC counts and inverted light counts. A successful POST receives `2.01`. During a database outage the edge can accept a report into its bounded RAM buffer. The acknowledgement confirms acceptance. The edge flushes buffered reports when SQLite recovers.

# Interface contracts

These contracts describe the current wire behavior shared by the participating components. Coordinate protocol changes across firmware, edge, dashboard and simulator.

- [Sensor to edge (CoAP)](sensor-edge.md)
- [Edge to actuator (CoAP)](edge-actuator.md)
- [Dashboard to edge (HTTP and SSE)](dashboard-edge.md)

The TypeScript and C implementations are maintained separately; these documents do not by themselves guarantee conformance. The sensor contract records a known mismatch on failed readings.

[Examples](examples/) are exercised against the edge implementation in `edge/test/contract/`. Firmware-side conformance is not yet automated.

---
name: coap-agent
description: "Sensor CoAP ingest and device protocol integration."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/src/modules/sensors/`, `edge/src/infrastructure/coap/` and, when necessary, `edge/src/integrations/actuator/`. Follow `contracts/sensor-edge.md` and `contracts/edge-actuator.md`; keep payload validation strict and test malformed messages and device failures.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

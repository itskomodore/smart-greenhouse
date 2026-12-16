---
name: actuator-agent
description: "Pump actuator integration and irrigation control."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/src/integrations/actuator/` and `edge/src/modules/irigation/`. Keep CoAP wire shapes in the adapter, preserve command expiry, acknowledgement, idempotency and all safety limits. Check the shared actuator contract and run relevant actuator and scenario tests.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

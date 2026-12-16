---
name: ui-agent
description: "Local greenhouse dashboard."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/dashboard/` and coordinate API changes through `contracts/dashboard-edge.md`. The dashboard is served by edge, uses session-based accounts and must keep its assets local for offline operation.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

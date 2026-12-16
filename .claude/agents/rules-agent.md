---
name: rules-agent
description: "Pure irrigation rules and reading assessment."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/src/modules/irrigation/rules/`. Keep decision and reading assessment pure, with injected time and no I/O. Preserve safety invariants and cover thresholds, stale data, pump state, limits and suspicious readings.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

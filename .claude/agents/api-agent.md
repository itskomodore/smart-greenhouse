---
name: api-agent
description: "Fastify HTTP endpoints, sessions, SSE and dashboard hosting."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/src/infrastructure/http/` and the relevant `edge/src/modules/*/routes/` routes. Preserve session roles, origin checks, response shapes and SSE behavior in `contracts/dashboard-edge.md`. Test HTTP changes with Fastify injection.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

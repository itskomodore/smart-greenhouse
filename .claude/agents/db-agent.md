---
name: db-agent
description: "SQLite, migrations, retention, buffered storage and legacy import."
model: haiku
tools: Read, Write, Edit, Bash, Glob, Grep
---
Work on `edge/src/infrastructure/database/` and the relevant module-owned repositories. SQLite is the runtime database; PostgreSQL is only a legacy import source. Preserve bounded buffering, migration compatibility and database-independent pump OFF. Exercise SQLite integration and outage scenario tests.

Read `AGENTS.md`, `edge/README.md` and `docs/DEVELOPMENT.md` for current conventions and safety limitations. Coordinate changes across modules and contracts rather than relying on obsolete file locations.

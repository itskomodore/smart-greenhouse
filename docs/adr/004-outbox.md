# ADR 004. Transactional outbox for optional Cloud monitoring

Status — implemented.

## Decision

When forwarding is enabled, persist a reading, irrigation change or alarm transition and a versioned outbox event in one SQLite transaction. Each delivery uses the original UUID and the configured Edge ID. Cloud commits the corresponding facts and receipt together before acknowledging. Duplicate deliveries are acknowledged without inserting additional observations.

The Edge sends a heartbeat every 15 seconds, with up to ten batches of 100 events per pass. An overlapping pass is skipped. Requests time out after five seconds. An unavailable Cloud service cannot delay command dispatch. It has no route to control a pump.

## Consequences

New events are queued only with `CLOUD_ENABLED=true`. Previous unsent events survive a restart. The sync job removes delivered events after one day and expires unsent measurement copies after 30 days with a warning. Unsent irrigation and alarm transitions stay queued. The Cloud database retains history independently of Edge cleanup. Plan disk space and backups for both services.

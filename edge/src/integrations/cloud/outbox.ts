import { createLogger, type Logger } from '../../infrastructure/logger.js';
import type { CloudGateway, OutboxRow, Repo } from '../../types.js';

export interface OutboxPumpDeps {
  repo: Pick<Repo, 'pendingOutbox' | 'markOutboxSent'>;
  gateway: CloudGateway;
  batch?: number;
  log?: Logger;
}

/**
 * Drains unsent outbox rows through the gateway, oldest first. Only ids the gateway
 * reports as sent (and that were actually in the batch) are marked sent.
 * Stops when a batch yields no progress, so a no-op gateway cannot spin.
 * Returns the number of rows marked sent.
 */
export async function pumpOutbox({ repo, gateway, batch = 100, log = createLogger('cloud.outbox') }: OutboxPumpDeps): Promise<number> {
  let total = 0;
  for (let n = 0; n < 10; n++) {
    const rows: OutboxRow[] = await repo.pendingOutbox(batch);
    if (rows.length === 0) {
      if (n === 0) await gateway.push([]); // heartbeat when no telemetry is pending
      break;
    }
    const { sentIds } = await gateway.push(rows);
    const batchIds = new Set(rows.map((r) => r.id));
    const ids = [...new Set(sentIds)].filter((id) => batchIds.has(id));
    if (ids.length === 0) break;
    await repo.markOutboxSent(ids);
    total += ids.length;
  }
  if (total > 0) log.info({ sent: total }, 'outbox pumped');
  return total;
}

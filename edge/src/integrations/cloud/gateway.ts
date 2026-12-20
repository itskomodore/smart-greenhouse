import type { Env } from '../../config/index.js';
import type { CloudGateway, OutboxRow } from '../../types.js';

/** Leave pending rows intact when forwarding is disabled. */
export class NoopCloudGateway implements CloudGateway {
  async push(_rows: OutboxRow[]): Promise<{ sentIds: number[] }> {
    return { sentIds: [] };
  }
}

export function createCloudGateway(config: Env, snapshot: () => Promise<unknown>): CloudGateway {
  if (!config.CLOUD_ENABLED) return new NoopCloudGateway();
  return {
    async push(rows) {
      const response = await fetch(config.CLOUD_URL + '/api/ingest', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + config.CLOUD_TOKEN },
        body: JSON.stringify({ edge_id: config.CLOUD_EDGE_ID, status: await snapshot(), events: rows }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Cloud rejected batch (HTTP ' + response.status + ')');
      }
      const result = (await response.json()) as { accepted?: unknown };
      if (!Array.isArray(result.accepted)) throw new Error('Invalid cloud acknowledgement');
      const accepted = new Set(result.accepted);
      return {
        sentIds: rows
          .filter((row) => accepted.has((row.payload as { event_id: string }).event_id))
          .map((row) => row.id),
      };
    },
  };
}

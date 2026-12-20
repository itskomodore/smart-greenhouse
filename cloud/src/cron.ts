import { READINGS_RETENTION_DAYS, type Env } from './env.js';
import { sendTelegramAlert } from './telegram.js';

export interface CronResult {
  offlineAlerted: string[];
  prunedSamples: number;
  prunedReceipts: number;
}

interface EdgeWithOwner {
  id: string;
  name: string;
  last_sync: string;
  disabled: number;
  telegram_enabled: number;
  telegram_bot_token: string;
  telegram_chat_id: string;
  offline_threshold_min: number;
}

export async function handleScheduled(env: Env, nowMs = Date.now()): Promise<CronResult> {
  const candidates = await env.DB
    .prepare(
      `SELECT e.id, e.name, e.last_sync,
              u.disabled, u.telegram_enabled, u.telegram_bot_token,
              u.telegram_chat_id, u.offline_threshold_min
       FROM edges e
       JOIN users u ON u.id = e.owner_user_id
       WHERE e.last_sync IS NOT NULL AND e.offline_notified = 0`,
    )
    .all<EdgeWithOwner>();

  const offlineAlerted: string[] = [];
  for (const edge of candidates.results) {
    const lastSyncMs = Date.parse(edge.last_sync);
    if (!Number.isFinite(lastSyncMs)) continue;
    const thresholdMin = Number.isFinite(edge.offline_threshold_min) && edge.offline_threshold_min >= 1
      ? edge.offline_threshold_min
      : 5;
    if (nowMs - lastSyncMs <= thresholdMin * 60_000) continue;

    await env.DB
      .prepare('UPDATE edges SET offline_notified = 1 WHERE id = ?')
      .bind(edge.id)
      .run();
    offlineAlerted.push(edge.id);

    if (edge.disabled === 0 && edge.telegram_enabled === 1 && edge.telegram_bot_token && edge.telegram_chat_id) {
      await sendTelegramAlert(
        { botToken: edge.telegram_bot_token, chatId: edge.telegram_chat_id },
        {
          title: 'Edge Offline',
          description: `${edge.name} (${edge.id}) has not synced for over ${thresholdMin} minutes.`,
          level: 'critical',
          fields: [
            { name: 'Last sync', value: edge.last_sync },
          ],
        },
      );
    }
  }

  const retentionCutoff = new Date(nowMs - READINGS_RETENTION_DAYS * 86_400_000).toISOString();
  const prunedSamples = await env.DB
    .prepare(
      `DELETE FROM samples
       WHERE seq IN (
         SELECT seq FROM samples
         WHERE ts < ? AND seq NOT IN (SELECT latest_seq FROM nodes)
         LIMIT 5000
       )`,
    )
    .bind(retentionCutoff)
    .run();

  const prunedReceipts = await env.DB
    .prepare(
      `DELETE FROM receipts
       WHERE (edge_id, event_id) IN (
         SELECT r.edge_id, r.event_id FROM receipts r
         WHERE r.received_at < ?
           AND NOT EXISTS (SELECT 1 FROM samples s WHERE s.edge_id = r.edge_id AND s.event_id = r.event_id)
         LIMIT 5000
       )`,
    )
    .bind(retentionCutoff)
    .run();

  return {
    offlineAlerted,
    prunedSamples: Number(prunedSamples.meta?.changes ?? 0),
    prunedReceipts: Number(prunedReceipts.meta?.changes ?? 0),
  };
}

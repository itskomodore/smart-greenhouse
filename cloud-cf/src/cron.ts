import { READINGS_RETENTION_DAYS, type Env } from './env.js';
import { sendTelegramAlert } from './telegram.js';

export interface CronResult {
  offlineAlerted: string[];
  prunedReadings: number;
}

interface EdgeWithOwner {
  id: string;
  name: string;
  last_seen_at: string;
  disabled: number;
  telegram_enabled: number;
  telegram_bot_token: string;
  telegram_chat_id: string;
  offline_threshold_min: number;
}

export async function handleScheduled(env: Env, nowMs = Date.now()): Promise<CronResult> {
  const candidates = await env.DB
    .prepare(
      `SELECT e.id, e.name, e.last_seen_at,
              u.disabled, u.telegram_enabled, u.telegram_bot_token,
              u.telegram_chat_id, u.offline_threshold_min
       FROM edges e
       JOIN users u ON u.id = e.owner_user_id
       WHERE e.last_seen_at IS NOT NULL AND e.offline_notified = 0`,
    )
    .all<EdgeWithOwner>();

  const offlineAlerted: string[] = [];
  for (const edge of candidates.results) {
    const lastSeenMs = Date.parse(edge.last_seen_at);
    if (!Number.isFinite(lastSeenMs)) continue;
    const thresholdMin = Number.isFinite(edge.offline_threshold_min) && edge.offline_threshold_min >= 1
      ? edge.offline_threshold_min
      : 5;
    if (nowMs - lastSeenMs <= thresholdMin * 60_000) continue;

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
          description: `${edge.name} (${edge.id}) has not reported for over ${thresholdMin} minutes.`,
          level: 'critical',
          fields: [
            { name: 'Last seen', value: edge.last_seen_at },
          ],
        },
      );
    }
  }

  const retentionCutoff = new Date(nowMs - READINGS_RETENTION_DAYS * 86_400_000).toISOString();
  const pruned = await env.DB
    .prepare(
      `DELETE FROM readings
       WHERE (edge_id, outbox_id) IN (
         SELECT edge_id, outbox_id FROM readings WHERE ts < ? LIMIT 5000
       )`,
    )
    .bind(retentionCutoff)
    .run();

  return {
    offlineAlerted,
    prunedReadings: Number(pruned.meta?.changes ?? 0),
  };
}

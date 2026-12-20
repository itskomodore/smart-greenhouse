export type AlertLevel = 'critical' | 'warn' | 'ok';

export interface TelegramAlertField {
  name: string;
  value: string;
}

export interface TelegramAlert {
  title: string;
  description: string;
  level: AlertLevel;
  fields?: TelegramAlertField[];
}

export interface TelegramConfig {
  botToken?: string;
  chatId?: string;
}

const LEVEL_PREFIX: Record<AlertLevel, string> = {
  critical: '[CRITICAL]',
  warn: '[WARN]',
  ok: '[OK]',
};

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function formatMessage(alert: TelegramAlert): string {
  const lines = [
    `<b>${LEVEL_PREFIX[alert.level]} ${escapeHtml(alert.title)}</b>`,
    escapeHtml(alert.description),
  ];
  if (alert.fields && alert.fields.length > 0) {
    lines.push('');
    for (const field of alert.fields) {
      lines.push(`<b>${escapeHtml(field.name)}:</b> ${escapeHtml(field.value)}`);
    }
  }
  return lines.join('\n');
}

export async function sendTelegramAlert(config: TelegramConfig, alert: TelegramAlert): Promise<void> {
  if (!config.botToken || !config.chatId) return;
  try {
    const response = await fetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        chat_id: config.chatId,
        text: formatMessage(alert),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!response.ok) {
      console.warn(JSON.stringify({ msg: 'telegram alert rejected', status: response.status }));
    }
  } catch {
    // Do not log raw errors that could contain the bot token in request URLs.
    console.warn(JSON.stringify({ msg: 'telegram alert failed' }));
  }
}

import type { OutgoingMessage } from 'coap';

/** Write a reply. Never throws (the response may already be closed). */
export function reply(res: OutgoingMessage, code: string, contentFormat: string | null, body: string | null): void {
  try {
    res.code = code;
    if (contentFormat) res.setOption('Content-Format', contentFormat);
    res.end(body ?? undefined);
  } catch {
    // Response already finished or torn down; nothing else can be sent.
  }
}


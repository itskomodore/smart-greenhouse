import { plantSuggestionSchema } from '../../contracts/plant.js';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const PATCH_KEYS = new Set(['low_threshold', 'high_threshold', 'max_run_s', 'daily_max_s', 'min_interval_s']);
const INTEGER_PATCH_KEYS = new Set(['max_run_s', 'daily_max_s', 'min_interval_s']);

export type OpenRouterErrorKind = 'rate_limited' | 'auth' | 'timeout' | 'upstream' | 'invalid_output';

export class OpenRouterError extends Error {
  readonly kind: OpenRouterErrorKind;
  readonly status?: number;

  constructor(kind: OpenRouterErrorKind, message: string, status?: number, cause?: unknown) {
    if (cause !== undefined) {
      super(message, { cause });
    } else {
      super(message);
    }
    this.name = 'OpenRouterError';
    this.kind = kind;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractJson(text: string): unknown {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const cleaned = (match?.[1] ?? text).trim();
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw err;
  }
}

function normalizePatch(rawPatch: unknown): unknown {
  if (rawPatch === null || rawPatch === undefined) return {};
  if (!isPlainObject(rawPatch)) return rawPatch;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawPatch)) {
    if (value === null || value === undefined) continue;
    let normalized: unknown = value;
    if (PATCH_KEYS.has(key)) {
      if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          normalized = parsed;
        }
      }
      if (INTEGER_PATCH_KEYS.has(key) && typeof normalized === 'number' && Number.isFinite(normalized)) {
        normalized = Math.round(normalized);
      }
    }
    out[key] = normalized;
  }
  return out;
}

function normalizeSuggestion(parsed: unknown): unknown {
  if (!isPlainObject(parsed)) return parsed;
  const rawMissing = parsed.missing_information;
  const missing_information =
    rawMissing === null || rawMissing === undefined
      ? []
      : Array.isArray(rawMissing) && rawMissing.every((item): item is string => typeof item === 'string')
        ? rawMissing.slice(0, 20).map((item) => item.slice(0, 300))
        : rawMissing;
  return {
    suggested_patch: normalizePatch(parsed.suggested_patch),
    reason: typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 2000) : parsed.reason,
    missing_information,
  };
}

export async function suggestPlantSettings(apiKey: string, model: string, instruction: string, context: unknown) {
  let response: Response;
  try {
    response = await fetch(OPENROUTER_CHAT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: JSON.stringify(context) },
        ],
      }),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new OpenRouterError('timeout', 'OpenRouter request timed out', undefined, err);
    }
    throw new OpenRouterError('upstream', 'OpenRouter request failed', undefined, err);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    if (response.status === 429) {
      throw new OpenRouterError('rate_limited', `OpenRouter rate limited (429): ${detail}`, 429);
    }
    if (response.status === 401 || response.status === 403) {
      throw new OpenRouterError('auth', `OpenRouter auth failed (${response.status}): ${detail}`, response.status);
    }
    throw new OpenRouterError('upstream', `OpenRouter request failed (${response.status}): ${detail}`, response.status);
  }
  const result: unknown = await response.json();
  const envelope = result as { choices?: { message?: { content?: string } }[] };
  const text = envelope.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.trim() === '' || text.length > 10000) {
    throw new OpenRouterError('invalid_output', 'Invalid OpenRouter response');
  }
  try {
    return plantSuggestionSchema.parse(normalizeSuggestion(extractJson(text)));
  } catch (err) {
    throw new OpenRouterError('invalid_output', 'Could not parse OpenRouter suggestion', undefined, err);
  }
}

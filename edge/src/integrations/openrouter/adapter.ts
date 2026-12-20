import { plantSuggestionSchema } from '../../contracts/plant.js';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const cleaned = match?.[1] ?? trimmed;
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

function stripNullPatchFields(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return parsed;
  const record = parsed as Record<string, unknown>;
  const patch = record.suggested_patch;
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return parsed;
  const cleaned = Object.fromEntries(
    Object.entries(patch as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined),
  );
  return { ...record, suggested_patch: cleaned };
}

export async function suggestPlantSettings(apiKey: string, model: string, instruction: string, context: unknown) {
  const response = await fetch(OPENROUTER_CHAT_URL, {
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
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error(`OpenRouter request failed (${response.status}): ${detail}`);
  }
  const result: unknown = await response.json();
  const envelope = result as { choices?: { message?: { content?: string } }[] };
  const text = envelope.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.length > 10000) throw new Error('Invalid OpenRouter response');
  return plantSuggestionSchema.parse(stripNullPatchFields(extractJson(text)));
}

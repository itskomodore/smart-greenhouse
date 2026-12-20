import { plantSuggestionSchema } from '../../contracts/plant.js';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1] ?? trimmed;
}

export async function suggestPlantSettings(apiKey: string, model: string, instruction: string, context: unknown) {
  const response = await fetch(OPENROUTER_CHAT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: instruction },
        { role: 'user', content: JSON.stringify(context) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'plant_settings_suggestion',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              suggested_patch: {
                type: 'object',
                properties: Object.fromEntries(
                  ['low_threshold', 'high_threshold', 'max_run_s', 'daily_max_s', 'min_interval_s'].map((key) => [key, { type: 'number' }]),
                ),
                additionalProperties: false,
              },
              reason: { type: 'string' },
              missing_information: { type: 'array', items: { type: 'string' } },
            },
            required: ['suggested_patch', 'reason', 'missing_information'],
            additionalProperties: false,
          },
        },
      },
    }),
  });
  if (!response.ok) throw new Error('OpenRouter request failed');
  const result: unknown = await response.json();
  const envelope = result as { choices?: { message?: { content?: string } }[] };
  const text = envelope.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.length > 10000) throw new Error('Invalid OpenRouter response');
  return plantSuggestionSchema.parse(JSON.parse(stripCodeFence(text)));
}

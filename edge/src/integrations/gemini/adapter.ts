import { plantSuggestionSchema } from '../../contracts/plant.js';

export async function suggestPlantSettings(apiKey: string, model: string, instruction: string, context: unknown) {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(context) }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: {
        suggested_patch: { type: 'OBJECT', properties: Object.fromEntries(['low_threshold', 'high_threshold', 'max_run_s', 'daily_max_s', 'min_interval_s'].map((key) => [key, { type: 'NUMBER' }])) },
        reason: { type: 'STRING' }, missing_information: { type: 'ARRAY', items: { type: 'STRING' } },
      }, required: ['suggested_patch', 'reason', 'missing_information'] } },
    }),
  });
  if (!response.ok) throw new Error('Gemini request failed');
  const result: unknown = await response.json();
  const envelope = result as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = envelope.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string' || text.length > 10000) throw new Error('Invalid Gemini response');
  return plantSuggestionSchema.parse(JSON.parse(text));
}

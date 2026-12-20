import type { ValidationResult } from '../../../types.js';
import { sensorPayloadSchema } from '../../../contracts/coap.js';

/** Hard cap on the raw request body (docs/API.md: payload ≤ 256 B). */
export const MAX_PAYLOAD_BYTES = 256;

const utf8 = new TextDecoder('utf-8', { fatal: true });

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

/**
 * Validate a raw CoAP request body (bytes or text) against the sensor payload contract.
 * Never throws: every failure is reported as `{ ok: false, error }` with a short reason
 * that is safe to echo back to the sensor (no input reflection).
 */
export function validatePayload(input: Uint8Array | string): ValidationResult {
  const size = typeof input === 'string' ? Buffer.byteLength(input, 'utf8') : input.byteLength;
  if (size === 0) return fail('empty payload');
  if (size > MAX_PAYLOAD_BYTES) return fail(`payload too large (max ${MAX_PAYLOAD_BYTES} B)`);

  let text: string;
  if (typeof input === 'string') {
    text = input;
  } else {
    try {
      text = utf8.decode(input);
    } catch {
      return fail('payload is not valid UTF-8');
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('malformed JSON');
  }
  return validateObject(parsed);
}

/** Validate an already-parsed JSON value. Unknown keys are ignored. */
export function validateObject(obj: unknown): ValidationResult {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return fail('payload must be a JSON object');
  }
  const checked = sensorPayloadSchema.safeParse(obj);
  if (checked.success) return { ok: true, value: checked.data };

  // Only schema field names and our own fixed messages are safe to echo.
  const issue = checked.error.issues[0];
  if (issue?.code === 'custom') return fail(issue.message);
  return fail('invalid sensor field ' + (issue?.path[0] ?? 'payload'));
}

import { describe, expect, it } from 'vitest';
import { actuatorPutRequestSchema, sensorPayloadSchema } from '../../src/contracts/coap.js';
import { sseEventSchema } from '../../src/contracts/runtime-telemetry.js';
import { userResponseSchema } from '../../src/contracts/runtime-http.js';

describe('runtime wire contracts', () => {
  it('rejects malformed sensor and actuator payloads', () => {
    expect(sensorPayloadSchema.safeParse({ t: null, rh: 50, light: 1, soil: 2 }).success).toBe(false);
    expect(actuatorPutRequestSchema.safeParse({ cmd: 'on', id: 'x', exp: 'x', max_s: 0 }).success).toBe(false);
    expect(actuatorPutRequestSchema.safeParse({ cmd: 'off', id: 'x', exp: 'x' }).success).toBe(true);
  });

  it('rejects invalid SSE data and incomplete user responses', () => {
    expect(sseEventSchema.safeParse({ type: 'pump', data: { state: 'broken' } }).success).toBe(false);
    expect(userResponseSchema.safeParse({ user: { id: 'x' } }).success).toBe(false);
  });
});

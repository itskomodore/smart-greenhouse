import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../src/modules/sensors/validation/sensor-payload.validation.js';
import { parsePutReply } from '../../src/integrations/actuator/adapter.js';

function example(name: string): string {
  return readFileSync(new URL(`../../../contracts/examples/${name}`, import.meta.url), 'utf8');
}

describe('firmware wire examples', () => {
  it('accepts the documented sensor report', () => {
    expect(validatePayload(example('sensor-valid.json'))).toMatchObject({
      ok: true,
      value: { t: 23.41, rh: 55.2, light: 812, soil: 1530, id: 'node-a' },
    });
  });

  it('keeps working probes when the SHT41 fails', () => {
    expect(validatePayload(example('sensor-read-failure.json'))).toEqual({
      ok: true, value: { t: null, rh: null, light: 812, soil: 1530 },
    });
  });

  it('accepts a matching actuator acknowledgement', () => {
    expect(parsePutReply('2.04', example('actuator-on-response.json'), '123e4567-e89b-42d3-a456-426614174000'))
      .toEqual({ command_id: '123e4567-e89b-42d3-a456-426614174000', pump: 'on', remaining_s: 60 });
  });
});

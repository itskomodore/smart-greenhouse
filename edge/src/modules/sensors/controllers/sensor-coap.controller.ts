import { randomUUID } from 'node:crypto';
import type { IncomingMessage, OutgoingMessage } from 'coap';
import type { Reading } from '../../../types.js';
import { reply } from '../../../infrastructure/coap/response.js';
import { normalizeSourceAddress } from '../../../infrastructure/coap/transport.js';
import { normalize, CalibrationError } from '../services/normalization.js';
import { validatePayload } from '../validation/sensor-payload.validation.js';
import type { CoapIngestDeps } from '../routes/sensor-coap.routes.js';

const CONTENT_TEXT = 'text/plain';
const CONTENT_JSON = 'application/json';
export function createSensorCoapController(deps: CoapIngestDeps, now: () => Date) {
  const { repo, getSettings, bus, log } = deps;
  async function handleSensor(req: IncomingMessage, res: OutgoingMessage): Promise<void> {
    const method = String(req.method);
    if (method !== 'POST' && method !== 'PUT') {
      return reply(res, '4.05', CONTENT_TEXT, 'method not allowed');
    }

    const cf = req.headers['Content-Format'];
    if (cf !== undefined && cf !== null && !isJsonFormat(cf)) {
      return reply(res, '4.15', CONTENT_TEXT, 'unsupported content format');
    }

    const source = normalizeSourceAddress(req.rsinfo.address);
    const v = validatePayload(req.payload);
    if (!v.ok) {
      log.warn({ source, reason: v.error }, 'coap: rejected sensor payload');
      return reply(res, '4.00', CONTENT_TEXT, v.error);
    }

    let reading: Omit<Reading, 'id'>;
    try {
      reading = normalize(v.value, await getSettings(), { source, now: now() });
    } catch (err) {
      if (err instanceof CalibrationError) {
        log.error({ err: err.message }, 'coap: calibration invalid, reading dropped');
        return reply(res, '5.00', CONTENT_TEXT, 'calibration invalid');
      }
      throw err;
    }

    try {
      await repo.insertReading(reading, {
        message_id: randomUUID(),
        measured_at: reading.ts,
        raw_payload: v.value,
      });
    } catch (err) {
      log.error({ err: errMessage(err), node_id: reading.node_id }, 'coap: store failed');
      return reply(res, '5.00', CONTENT_TEXT, 'storage unavailable');
    }

    try {
      bus.emit('reading', reading);
    } catch (err) {
      // A faulty subscriber must not turn a stored reading into an error reply.
      log.error({ err: errMessage(err) }, 'coap: bus listener threw');
    }

    log.debug({ node_id: reading.node_id, method }, 'coap: reading stored');
    return reply(res, method === 'PUT' ? '2.04' : '2.01', null, null);
  }

  return handleSensor;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isJsonFormat(cf: unknown): boolean {
  if (typeof cf === 'string') return cf.split(';')[0]?.trim().toLowerCase() === CONTENT_JSON;
  if (typeof cf === 'number') return cf === 50;
  return false;
}


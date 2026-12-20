import type { FastifyInstance,RouteHandlerMethod } from 'fastify';
import { errorMessage,tryWithin } from '../../../infrastructure/deadline.js';
import type { ApiBus,ApiRepo } from '../../../infrastructure/ports.js';
import { errorBody } from '../../../infrastructure/http/errors.js';
import { newestReading } from '../../sensors/services/reading-state.js';
import { dbUnavailable,validationError } from '../../../infrastructure/http/errors.js';
import { zodIssues } from '../../../infrastructure/http/errors.js';
import { CalibrateParamSchema, SettingsPatchSchema } from '../../../contracts/settings.validation.js';
import type { Logger } from '../../../infrastructure/logger.js';
import type { Reading,Settings } from '../../../types.js';
import type { createAuth } from '../../accounts/controllers/account.controller.js';
import { calibrationPatch, calibrationReadingError, validateSettingsUpdate } from '../services/settings.service.js';

type Auth = ReturnType<typeof createAuth>;
interface SettingsRouteDeps {
  app: FastifyInstance; requireViewer: ReturnType<Auth['protect']>; requireAdmin: ReturnType<Auth['protect']>;
  repo: ApiRepo; tracker: { settings: Settings | null; lastReading: Reading | null };
  bus: ApiBus; dbReadMs: number; now: () => number; log: Logger;
}

export function createSettingsRoutesController(deps: SettingsRouteDeps) {
  const { repo, tracker, bus, dbReadMs, now, log } = deps;
  const getSettings: RouteHandlerMethod = async (_req, reply) => {
    const r = await tryWithin(repo.getSettings(), dbReadMs);
    if (!r.ok) {
      log.error({ err: errorMessage(r.error) }, 'settings read failed');
      return reply.code(503).send(dbUnavailable('settings'));
    }
    tracker.settings = r.value;
    return r.value;
  };

  const updateSettings: RouteHandlerMethod = async (req, reply) => {
    const parsed = SettingsPatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(validationError(zodIssues(parsed.error)));
    const patch = parsed.data;

    const current = await tryWithin(repo.getSettings(), dbReadMs);
    if (!current.ok) return reply.code(503).send(dbUnavailable('settings'));
    const issues = validateSettingsUpdate(current.value, patch);
    if (issues.length > 0) return reply.code(400).send(validationError(issues));

    try {
      const saved = await repo.putSettings(patch);
      tracker.settings = saved;
      bus.emit('settings', saved);
      log.info({ keys: Object.keys(patch) }, 'settings updated');
      return reply.code(200).send(saved);
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'settings write failed');
      return reply.code(503).send(dbUnavailable('settings'));
    }
  };

  const calibrate: RouteHandlerMethod = async (req, reply) => {
      const which = CalibrateParamSchema.safeParse((req.params as { which: string }).which);
      if (!which.success) {
        return reply.code(400).send(validationError([{ path: 'which', message: 'must be "dry" or "wet"' }]));
      }

      const dbLatest = await tryWithin(repo.latestReading(), dbReadMs);
      const latest = newestReading(dbLatest.ok ? dbLatest.value : null, tracker.lastReading);
      const readingError = calibrationReadingError(latest, now());
      if (readingError || latest === null || latest.soil_raw === null) {
        return reply
          .code(409)
          .send(errorBody('no_recent_reading', readingError ?? 'latest report has no soil measurement'));
      }

      const current = await tryWithin(repo.getSettings(), dbReadMs);
      if (!current.ok) return reply.code(503).send(dbUnavailable('settings'));
      const patch = calibrationPatch(current.value, latest.soil_raw, which.data);
      if (patch === null) {
        return reply
          .code(409)
          .send(errorBody('dry_equals_wet', 'captured value would make soil_dry_raw equal soil_wet_raw'));
      }

      try {
        const saved = await repo.putSettings(patch);
        tracker.settings = saved;
        bus.emit('settings', saved);
        log.info({ which: which.data, captured_raw: latest.soil_raw }, 'soil calibration captured');
        return reply.code(200).send({
          soil_dry_raw: saved.soil_dry_raw,
          soil_wet_raw: saved.soil_wet_raw,
          captured_raw: latest.soil_raw,
        });
      } catch (err) {
        log.error({ err: errorMessage(err) }, 'calibration write failed');
        return reply.code(503).send(dbUnavailable('settings'));
      }
    };

  return { getSettings, updateSettings, calibrate };
}

import type { FastifyInstance,RouteHandlerMethod } from 'fastify';
import { awaitCommandFinal,isTerminal } from '../services/await-command.js';
import { errorMessage,isDeadlineError,tryWithin } from '../../../infrastructure/deadline.js';
import type { ApiBus,ApiController,ApiRepo,ManualRequest } from '../../../infrastructure/ports.js';
import { errorBody } from '../../../infrastructure/http/errors.js';
import type { TokenBucket } from '../../../infrastructure/http/rate-limit.js';
import { validationError } from '../../../infrastructure/http/errors.js';
import { zodIssues } from '../../../infrastructure/http/errors.js';
import { PumpBodySchema, PumpQuerySchema, clampDurationS } from '../../../contracts/irrigation.validation.js';
import type { Logger } from '../../../infrastructure/logger.js';
import type { Settings } from '../../../types.js';
import type { createAuth } from '../../accounts/controllers/account.controller.js';

type Auth = ReturnType<typeof createAuth>;
interface PumpRouteDeps {
  app: FastifyInstance; auth: Auth; requireOperator: ReturnType<Auth['protect']>;
  repo: ApiRepo; controller: ApiController; bus: ApiBus; startLimiter: TokenBucket;
  settingsOrLastKnown: (timeoutMs: number) => Promise<Settings>;
  pumpSettingsMs: number; pumpDeadlineMs: number; log: Logger;
}

export function createPumpRouteController(deps: PumpRouteDeps) {
  const { auth, repo, controller, bus, startLimiter,
    settingsOrLastKnown, pumpSettingsMs, pumpDeadlineMs, log } = deps;
  const requestPump: RouteHandlerMethod = async (req, reply) => {
    const parsed = PumpBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(validationError(zodIssues(parsed.error)));
    const body = parsed.data;
    const query = PumpQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send(validationError(zodIssues(query.error)));
    const waitMs = query.data.wait_ms === undefined ? 0 : Number(query.data.wait_ms);

    if (body.cmd === 'on') {
      // Refuse new starts up front while the DB is down (off stays allowed, never limited).
      if (!repo.dbUp()) {
        return reply
          .code(503)
          .send(errorBody('db_unavailable', 'database unavailable; new starts are refused'));
      }
      const token = startLimiter.take();
      if (!token.ok) {
        return reply
          .code(429)
          .header('Retry-After', String(token.retryAfterS))
          .send(errorBody('rate_limited', 'too many start requests; retry later'));
      }
    }

    let request: ManualRequest;
    if (body.cmd === 'off') {
      request = body.id === undefined ? { cmd: 'off' } : { cmd: 'off', id: body.id };
    } else {
      const s = await settingsOrLastKnown(pumpSettingsMs);
      const duration_s = clampDurationS(body.duration_s, s.max_run_s);
      request = body.id === undefined ? { cmd: 'on', duration_s } : { cmd: 'on', duration_s, id: body.id };
    }

    const user_id = auth.session(req).user.id;
    log.info({ user_id, cmd: request.cmd, command_id: request.id }, 'manual pump requested');
    const attempt = await tryWithin(controller.requestManual(request), pumpDeadlineMs);
    if (!attempt.ok) {
      if (isDeadlineError(attempt.error)) {
        log.warn({ cmd: request.cmd }, 'pump request exceeded its deadline');
        return reply
          .code(503)
          .send(errorBody('controller_busy', 'pump request is still being processed; retry with the same id'));
      }
      log.error({ err: errorMessage(attempt.error) }, 'pump request failed in controller');
      return reply.code(503).send(errorBody('controller_unavailable', 'controller is not accepting pump requests'));
    }

    const res = attempt.value;
    if (!res.ok) {
      const status = res.code === 'invalid_duration' ? 400 : 409;
      return reply.code(status).send(errorBody(res.code, res.message));
    }
    log.info({ user_id, cmd: request.cmd, command_id: res.command.id, duplicate: res.duplicate }, 'pump command accepted');

    // Optional wait: observe only. The controller, retries and safety limits are not affected, and a
    // client disconnect (reply.raw close) just ends this observation.
    let command = res.command;
    if (waitMs > 0 && !isTerminal(command)) {
      const ac = new AbortController();
      const onClose = (): void => ac.abort();
      reply.raw.once('close', onClose);
      try {
        command = await awaitCommandFinal({ bus, repo }, command, waitMs, ac.signal);
      } finally {
        reply.raw.off('close', onClose);
      }
    }
    if (waitMs > 0 && isTerminal(command)) {
      return reply.code(200).send({ command, duplicate: res.duplicate, pump: controller.pumpState });
    }
    return reply.code(202).send({ command, duplicate: res.duplicate });
  };

  return { requestPump };
}

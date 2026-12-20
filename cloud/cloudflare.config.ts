import { bindings, defineConfig, defineWorker, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: defineWorker({
    name: 'smart-greenhouse-cloud',
    entrypoint,
    compatibilityDate: '2026-12-20',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
      headSamplingRate: 1,
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      DB: bindings.d1({
        name: 'smart-greenhouse-cloud',
        // Optionally set id after creating the database with `cf d1 create`:
        id: '160aff79-df5a-4bc2-9fbd-d6779c2a9ffe',
      }),
      ASSETS: bindings.assets(),
    },
    triggers: [
      triggers.scheduled({ schedule: '*/5 * * * *' }),
    ],
  }),
});

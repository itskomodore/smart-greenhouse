import { plantConfigOf, type PlantChange, type PlantProfile } from '../../../contracts/plant.js';
import { SettingsPatchSchema } from '../../../contracts/settings.validation.js';
import { SETTINGS_DEFAULTS, type Settings } from '../../../types.js';
import type { Logger } from '../../../infrastructure/logger.js';
import type { ApiBus, ApiRepo } from '../../../infrastructure/ports.js';
import { suggestPlantSettings } from '../../../integrations/openrouter/adapter.js';
import { validateSettingsUpdate } from '../../settings/services/settings.service.js';
import type { PlantRepository } from '../repositories/plant.repository.js';
import { PLANT_SUGGESTION_PROMPT } from './plant-suggestion.prompt.js';
import { summarizeTelemetry } from './telemetry-summary.js';

export class PlantConflict extends Error {}
export class PlantInvalid extends Error {}

export interface PlantServiceDeps {
  store: PlantRepository;
  repo: ApiRepo;
  bus: ApiBus;
  apiKey: string | undefined;
  model: string;
  advice?: () => unknown;
  forecast?: () => unknown;
  onSettings?: (settings: Settings) => void;
  log?: Logger;
  now?: () => number;
}

export function createPlantService(deps: PlantServiceDeps) {
  const { store, repo, bus } = deps;
  function profile() { return { profile: store.state().profile }; }
  function options() {
    const state = store.state();
    return { current: plantConfigOf(state.settings), default: plantConfigOf(SETTINGS_DEFAULTS), settings_version: state.version };
  }
  function checkVersion(version: string) {
    const state = store.state();
    if (state.version !== version) throw new PlantConflict('settings or plant profile changed');
    return state;
  }
  async function suggest(profile: PlantProfile, version: string) {
    const state = checkVersion(version);
    const nowMs = (deps.now ?? Date.now)();
    const nowIso = new Date(nowMs).toISOString();
    const fromIso = new Date(nowMs - 7 * 86_400_000).toISOString();
    const [reading, events, readings, alarms] = await Promise.all([
      repo.latestReading(),
      repo.recentEvents(50),
      repo.readings({ from: fromIso, to: nowIso, limit: 5000 }),
      repo.activeAlarms(),
    ]);
    const telemetry_summary = summarizeTelemetry(readings, events, nowMs, 7);
    const active_alarms = alarms.map(({ code, severity, since }) => ({ code, severity, since }));
    const result = await suggestPlantSettings(deps.apiKey!, deps.model, PLANT_SUGGESTION_PROMPT, {
      profile,
      settings: plantConfigOf(state.settings),
      latest_reading: reading,
      events: events.slice(0, 10),
      telemetry_summary,
      active_alarms,
      weather_advice: deps.advice?.() ?? null,
      forecast: deps.forecast?.() ?? null,
      captured_at: nowIso,
    });
    if (validateSettingsUpdate(state.settings, result.suggested_patch).length) throw new PlantInvalid('invalid suggested settings');
    return { ...result, telemetry_summary, settings_version: state.version };
  }
  function change(input: PlantChange) {
    const result = store.apply(input.profile, (current) => {
      if (current.version !== input.settings_version) throw new PlantConflict('settings or plant profile changed');
      const patch = input.config_choice === 'current' ? {} : input.config_choice === 'default' ? plantConfigOf(SETTINGS_DEFAULTS) : input.custom_config;
      if (!SettingsPatchSchema.safeParse(patch).success || validateSettingsUpdate(current.settings, patch).length) throw new PlantInvalid('invalid settings');
      return patch;
    });
    deps.onSettings?.(result.settings);
    bus.emit('settings', result.settings);
    return { profile: result.profile };
  }
  return { profile, options, checkVersion, suggest, change };
}

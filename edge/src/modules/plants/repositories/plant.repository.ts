import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sqliteTransaction } from '../../../infrastructure/database/sqlite.js';
import { plantProfileSchema, type PlantProfile } from '../../../contracts/plant.js';
import { SETTINGS_DEFAULTS, type Settings } from '../../../types.js';

export function createPlantRepository(db: DatabaseSync, defaults: Settings = SETTINGS_DEFAULTS) {
  function state() {
    const profileRow = db.prepare('SELECT profile FROM plant_profile WHERE id = 1').get() as { profile: string } | undefined;
    const profile: PlantProfile | null = profileRow ? plantProfileSchema.parse(JSON.parse(profileRow.profile)) : null;
    const settings = { ...defaults } as Settings;
    for (const row of db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]) {
      if (Object.hasOwn(defaults, row.key)) Object.assign(settings, { [row.key]: JSON.parse(row.value) });
    }
    const version = createHash('sha256').update(JSON.stringify({ settings, profile })).digest('hex');
    return { settings, profile, version };
  }
  function apply(profile: PlantProfile, resolvePatch: (current: ReturnType<typeof state>) => Partial<Settings>) {
    return sqliteTransaction(db, () => {
      const current = state();
      const patch = resolvePatch(current);
      const stmt = db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
      for (const [key, value] of Object.entries(patch)) stmt.run(key, JSON.stringify(value));
      db.prepare('INSERT INTO plant_profile (id, profile) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET profile = excluded.profile').run(JSON.stringify(profile));
      return { settings: { ...current.settings, ...patch }, profile };
    });
  }
  return { state, apply };
}
export type PlantRepository = ReturnType<typeof createPlantRepository>;

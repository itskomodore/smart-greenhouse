import type { Reading, Settings } from '../../../types.js';

const CALIBRATION_MAX_AGE_MS = 60_000;

/** Rules that span fields. Checked on the MERGED settings (current + patch). */
function settingsInvariantIssues(s: Settings): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  if (!(s.low_threshold < s.high_threshold)) {
    issues.push({ path: 'low_threshold', message: 'low_threshold must be < high_threshold' });
  }
  if (s.daily_max_s < s.max_run_s) {
    issues.push({ path: 'daily_max_s', message: 'daily_max_s must be >= max_run_s' });
  }
  if (s.soil_dry_raw === s.soil_wet_raw) {
    issues.push({ path: 'soil_dry_raw', message: 'soil_dry_raw must differ from soil_wet_raw' });
  }
  return issues;
}

/** Validate the merged settings so partial updates cannot violate the thresholds. */
export function validateSettingsUpdate(current: Settings, patch: Partial<Settings>) {
  return settingsInvariantIssues({ ...current, ...patch });
}

/** A calibration point must be recent and must not be timestamped in the future. */
export function calibrationReadingError(reading: Reading | null, now: number): string | null {
  if (reading === null) return 'no sensor reading available to calibrate from';
  const ageMs = now - Date.parse(reading.ts);
  if (ageMs < 0 || ageMs >= CALIBRATION_MAX_AGE_MS) {
    return `latest reading is ${Math.round(ageMs / 1000)} s old; calibration needs < 60 s`;
  }
  return null;
}

/** Calculate the requested calibration point, refusing a degenerate scale. */
export function calibrationPatch(current: Settings, raw: number, which: 'dry' | 'wet'): Partial<Settings> | null {
  const patch = which === 'dry' ? { soil_dry_raw: raw } : { soil_wet_raw: raw };
  const merged = { ...current, ...patch };
  return merged.soil_dry_raw === merged.soil_wet_raw ? null : patch;
}

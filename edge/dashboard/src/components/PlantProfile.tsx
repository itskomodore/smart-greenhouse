import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import type { PlantConfig, PlantProfile as Profile } from '../../../src/contracts/plant.js';

const fields: { key: keyof PlantConfig; label: string }[] = [
  { key: 'low_threshold', label: 'Start threshold (%)' }, { key: 'high_threshold', label: 'Stop threshold (%)' },
  { key: 'max_run_s', label: 'Maximum run (s)' }, { key: 'daily_max_s', label: 'Daily limit (s)' },
  { key: 'min_interval_s', label: 'Minimum interval (s)' },
];
const empty: Profile = { name: '', growth_stage: '', soil_type: '', notes: '' };
type Choice = 'current' | 'default' | 'custom';
export function PlantProfile({ canWrite }: { canWrite: boolean }) {
  const [profile, setProfile] = useState<Profile>(empty);
  const [saved, setSaved] = useState<Profile | null>(null);
  const [options, setOptions] = useState<Awaited<ReturnType<typeof api.plantOptions>> | null>(null);
  const [custom, setCustom] = useState<PlantConfig | null>(null);
  const [choice, setChoice] = useState<Choice>('current');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [suggestion, setSuggestion] = useState('');
  useEffect(() => { void api.plantProfile().then(({ profile: value }) => { setSaved(value); if (value) setProfile(value); }).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load plant')); }, []);
  async function showOptions() {
    setBusy(true); setError('');
    try { const data = await api.plantOptions(); setOptions(data); setCustom({ ...data.current }); setChoice('current'); setSuggestion(''); setOpen(true); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load configuration'); }
    finally { setBusy(false); }
  }
  async function suggest() {
    if (!options) return;
    setBusy(true); setError('');
    try { const result = await api.plantSuggestion(profile, options.settings_version); setCustom((previous) => previous ? { ...previous, ...result.suggested_patch } : previous); setSuggestion([result.reason, ...result.missing_information].join(' · ')); }
    catch (err) { setError(err instanceof Error ? err.message : 'Suggestion failed'); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!options || !custom) return;
    setBusy(true); setError('');
    try {
      const base = { profile, settings_version: options.settings_version };
      const result = await api.changePlant(choice === 'custom' ? { ...base, config_choice: 'custom', custom_config: custom } : { ...base, config_choice: choice });
      setSaved(result.profile); setOpen(false);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); }
    finally { setBusy(false); }
  }
  const selected = choice === 'current' ? options?.current : choice === 'default' ? options?.default : custom;
  return <section className="card"><h2>Plant profile</h2>
    {saved ? <dl>
      <dt>Plant name</dt><dd>{saved.name}</dd>
      <dt>Growth stage</dt><dd>{saved.growth_stage || 'Not provided'}</dd>
      <dt>Soil type</dt><dd>{saved.soil_type || 'Not provided'}</dd>
      <dt>Notes</dt><dd>{saved.notes || 'Not provided'}</dd>
    </dl> : <p>No plant profile yet. Current settings remain active.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {canWrite && <form onSubmit={(event) => { event.preventDefault(); void showOptions(); }}>
      {([['name', 'Plant name'], ['growth_stage', 'Growth stage'], ['soil_type', 'Soil type'], ['notes', 'Notes']] as const).map(([key, label]) => <label key={key}>{label}<input required={key === 'name'} maxLength={key === 'notes' ? 500 : key === 'soil_type' ? 150 : 100} value={profile[key]} onChange={(event) => setProfile({ ...profile, [key]: event.target.value })} /></label>)}
      <button className="btn" type="submit" disabled={busy}>Change plant</button>
    </form>}
    {open && options && selected && <div role="dialog" aria-modal="true" aria-label="Select plant configuration" className="plant-dialog-backdrop"><div className="card plant-dialog"><h3>Select plant configuration</h3>
      <nav className="tabs">{(['current', 'default', 'custom'] as const).map((value) => <button className="tab" type="button" key={value} aria-pressed={choice === value} onClick={() => setChoice(value)}>{value}</button>)}</nav>
      {fields.map(({ key, label }) => <label key={key}>{label}<input type="number" step={key.includes('threshold') ? 'any' : 1} value={selected[key]} readOnly={choice !== 'custom'} onChange={(event) => { const value = event.target.valueAsNumber; setCustom((prev) => prev ? { ...prev, [key]: value } : prev); }} /></label>)}
      {choice === 'custom' && <><button className="btn" type="button" disabled={busy} onClick={() => void suggest()}>Suggest with Gemini</button>{suggestion && <p>{suggestion}</p>}</>}
      {error && <p className="error" role="alert">{error}</p>}
      <div><button className="btn" disabled={busy} onClick={() => void save()}>Confirm</button> <button className="btn ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>
    </div></div>}
  </section>;
}

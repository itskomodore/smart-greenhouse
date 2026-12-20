import { afterEach, describe, expect, it } from 'vitest';
import { closeAllRigs, Rig, sensorBody } from '../harness/rig.js';

afterEach(closeAllRigs);

describe('S13 partial sensor reports', () => {
  it('blocks starts on ADC failure even after dry soil, then recovers with a good probe reading', async () => {
    const rig = await Rig.start();
    await rig.runFor(2000);
    await rig.reading(20);
    const air = sensorBody(20, { light: null, soil: null });
    expect((await rig.post(air, 'application/json')).code).toBe('2.01');
    expect(rig.readingsSeen.at(-1)).toMatchObject({ t: 22.5, rh: 55.2, soil_pct: null, light_pct: null });
    expect(rig.ctl.latestAccepted).toBeNull();
    await rig.runFor(5000);
    expect(rig.activeAlarmCodes()).toContain('sensor_stale');
    expect(rig.pumpOnSends()).toBe(0);

    // The missing sample must not let the next implausible jump bypass the filter.
    await rig.reading(95);
    expect(rig.ctl.latestAccepted).toBeNull();
    expect((await rig.post(sensorBody(20, { t: null, rh: null }), 'application/json')).code).toBe('2.01');
    expect(rig.ctl.latestAccepted?.soil_pct).toBeCloseTo(20);
    await rig.runFor(2000);
    expect(rig.activeAlarmCodes()).not.toContain('sensor_stale');
    expect(rig.pumpOnSends()).toBe(1);
  });

  it.each([[3000, 0, 1], [1200, 100, 0]])('soil ADC %i means %i%%', async (soil, pct, starts) => {
    const rig = await Rig.start();
    await rig.runFor(2000);
    expect((await rig.post(sensorBody(0, { soil }), 'application/json')).code).toBe('2.01');
    expect(rig.ctl.latestAccepted?.soil_pct).toBe(pct);
    await rig.runFor(2000);
    expect(rig.pumpOnSends()).toBe(starts);
  });
});

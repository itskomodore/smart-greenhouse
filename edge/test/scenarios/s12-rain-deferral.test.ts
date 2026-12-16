import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock, T0 } from '../support/actuator/test-support.js';
import { RainAdvisor } from '../../src/modules/weather/services/weather-advice.service.js';
import { closeAllRigs, Rig } from '../harness/rig.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

afterEach(closeAllRigs);

async function setup(mode: 'observe' | 'enabled' = 'enabled') {
  const advice = new RainAdvisor(mode);
  const clock = new FakeClock(T0 - 32 * MINUTE);
  const rig = await Rig.start({ clock, rainAdvisor: advice });
  await rig.step(0); // Establish known OFF before considering automatic starts.
  await rig.reading(32);
  await rig.step(0); // Arm a future dry episode.
  for (const minutes of [16, 8, 8]) {
    await clock.advance(minutes * MINUTE);
    await rig.reading(29);
  }
  advice.setForecast({
    fetchedAtMs: T0,
    hours: [{ startMs: T0, endMs: T0 + HOUR, rainMm: 1, probabilityPct: 70 }],
  });
  await rig.step(0);
  return { rig, advice, clock };
}

describe('S12 rain-aware irrigation over CoAP', () => {
  it('defers an eligible automatic start and resumes when rain disappears', async () => {
    const { rig, advice } = await setup();
    expect(rig.lastDecision?.decision.action).toBe('start');
    expect(rig.pumpOnSends()).toBe(0);
    expect(advice.read(T0)).toMatchObject({ recommendation: 'defer', defer_until: new Date(T0 + HOUR).toISOString() });

    advice.setForecast({
      fetchedAtMs: T0 + 1,
      hours: [{ startMs: T0, endMs: T0 + HOUR, rainMm: 0, probabilityPct: 20 }],
    });
    await rig.step(1);
    expect(rig.pumpOnSends()).toBe(1);
    expect(advice.read(T0 + 1).recommendation).toBe('threshold');
  });

  it('uses threshold commands in observe mode and still shows the proposed deferral', async () => {
    const { rig, advice } = await setup('observe');
    expect(rig.pumpOnSends()).toBe(1);
    await rig.step();
    expect(advice.read(rig.clock.now())).toMatchObject({ mode: 'observe', recommendation: 'defer' });
  });

  it('honors manual start and stop while rain advice would defer an automatic start', async () => {
    const { rig } = await setup();
    expect((await rig.ctl.requestManual({ cmd: 'on', duration_s: 10 })).ok).toBe(true);
    await rig.step();
    expect(rig.pumpOnSends()).toBe(1);
    expect((await rig.ctl.requestManual({ cmd: 'off' })).ok).toBe(true);
    await rig.flush();
    expect(rig.actuator.actual).toBe('off');
  });

  it('keeps database outage and stale reading guards after rain deferral ends', async () => {
    const { rig, advice } = await setup();
    await rig.reading(25);
    rig.mem.faults = 'throw';
    await rig.step();
    expect(advice.read(rig.clock.now()).recommendation).toBe('threshold');
    expect(rig.pumpOnSends()).toBe(0);

    rig.mem.faults = 'ok';
    await rig.step(16 * MINUTE);
    expect(rig.pumpOnSends()).toBe(0);
    expect(rig.activeAlarmCodes()).toContain('sensor_stale');
  });

  it('evaluates from scratch after restart without issuing another deferral in dry soil', async () => {
    const { rig, clock } = await setup();
    expect(rig.pumpOnSends()).toBe(0);
    await rig.crash();

    const advice = new RainAdvisor('enabled');
    advice.setForecast({
      fetchedAtMs: T0,
      hours: [{ startMs: T0, endMs: T0 + HOUR, rainMm: 2, probabilityPct: 80 }],
    });
    const restarted = await Rig.start({ clock, mem: rig.mem, actuator: rig.actuator, rainAdvisor: advice });
    await restarted.step(0);
    await restarted.reading(29);
    await restarted.step(0);
    expect(restarted.pumpOnSends()).toBe(1);
    expect(advice.read(T0).reason).toBe('Rain deferral unavailable for this dry episode');
  });
});

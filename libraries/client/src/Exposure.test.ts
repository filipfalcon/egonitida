import { describe, expect, it } from '@effect/vitest';
import * as Exposure from '#src/Exposure.ts';

/** A frame of `size` × `size` pixels, each as bright as `brightness` says at its middle, across and up from 0 to 1. */
const frameOf = (size: number, brightness: (across: number, up: number) => number) =>
  Array.from({ length: size * size }, (_, index) => {
    const across = ((index % size) + 0.5) / size;
    const up = (Math.floor(index / size) + 0.5) / size;
    return { brightness: brightness(across, up), across, up };
  });

describe('Exposure.meter', () => {
  it('reads a frame as the brightness it averages in stops, so a frame half one brightness and half four times it reads twice the first', () => {
    const halves = frameOf(32, (across) => (across < 0.5 ? 0.04 : 0.16));
    const flat = halves.map((pixel) => ({ ...pixel, weight: 1 }));

    expect(Exposure.averageOf(Exposure.sumsOf(flat))).toBeCloseTo(0.08, 6);
  });

  it('weighs the middle of the frame most, as a camera metering about its middle does', () => {
    const bright = frameOf(32, (across, up) =>
      Math.hypot(across - 0.5, up - 0.5) < 0.2 ? 1 : 0.01,
    );
    const weighed = bright.map((pixel) => ({
      ...pixel,
      weight: Exposure.weightAt(pixel.across, pixel.up),
    }));
    const flat = bright.map((pixel) => ({ ...pixel, weight: 1 }));

    expect(Exposure.weightAt(0.5, 0.5)).toBeGreaterThan(Exposure.weightAt(0, 0) * 5);
    expect(Exposure.averageOf(Exposure.sumsOf(weighed))).toBeGreaterThan(
      Exposure.averageOf(Exposure.sumsOf(flat)) * 2,
    );
  });
});

describe('Exposure.targetOf', () => {
  it('exposes what it reads as middle grey, as a light meter is calibrated: a grey card as it is, one half as bright a stop more', () => {
    const told = Exposure.metered();

    expect(Exposure.targetOf(0.18, told)).toBeCloseTo(0, 6);
    expect(Exposure.targetOf(0.09, told)).toBeCloseTo(1, 6);
  });

  it('opens up as many stops as it is compensated, and never beyond its range', () => {
    expect(Exposure.targetOf(0.18, Exposure.metered({ compensation: 1 }))).toBeCloseTo(1, 6);
    expect(Exposure.targetOf(1e-9, Exposure.metered())).toBeCloseTo(Exposure.metered().most, 6);
    expect(Exposure.targetOf(1e9, Exposure.metered())).toBeCloseTo(Exposure.metered().least, 6);
  });
});

describe('Exposure.adapted', () => {
  it('comes nearer what it aims for as the eye adapts, the gap shrinking by e every adaptation, however the time is cut', () => {
    const told = Exposure.metered({ adaptation: 0.5 });
    const once = Exposure.adapted(0, 2, 0.5, told);
    const twice = Exposure.adapted(Exposure.adapted(0, 2, 0.25, told), 2, 0.25, told);

    expect(once).toBeCloseTo(2 * (1 - Math.exp(-1)), 6);
    expect(twice).toBeCloseTo(once, 6);
    expect(Exposure.adapted(0, 2, 0, told)).toBeCloseTo(0, 6);
    expect(Exposure.adapted(0, 2, 0.1, Exposure.metered({ adaptation: 0 }))).toBeCloseTo(2, 6);
  });
});

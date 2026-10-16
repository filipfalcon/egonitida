import { describe, expect, it } from '@effect/vitest';
import * as Look from '#src/Look.ts';

/** How full a colour is: how far its greatest part is from its least, as a share of its greatest. */
const saturationOf = ([red, green, blue]: Look.Colour) =>
  (Math.max(red, green, blue) - Math.min(red, green, blue)) / Math.max(red, green, blue);

describe('Look.agx', () => {
  it('leaves grey grey but for a look that warms it', () => {
    for (const look of [Look.none, Look.punchy]) {
      for (const grey of [0.02, 0.18, 1]) {
        const [red, green, blue] = Look.agx([grey, grey, grey], 1, look);

        expect(Math.abs(red - green)).toBeLessThan(0.01);
        expect(Math.abs(green - blue)).toBeLessThan(0.01);
      }
    }
  });

  it('draws punchier than none: the darks deeper, and what is bright that many times brighter than what is dark, as more contrast does', () => {
    const shown = (grey: number, look: Look.Look) => Look.agx([grey, grey, grey], 1, look)[1];

    expect(shown(0.03, Look.punchy)).toBeLessThan(shown(0.03, Look.none));
    expect(shown(1.5, Look.punchy) / shown(0.03, Look.punchy)).toBeGreaterThan(
      (shown(1.5, Look.none) / shown(0.03, Look.none)) * 1.3,
    );
  });

  it('draws colours fuller, keeping which of them is greatest and least', () => {
    const skin: Look.Colour = [0.3, 0.2, 0.12];
    const plain = Look.agx(skin, 1, Look.none);
    const punchy = Look.agx(skin, 1, Look.punchy);

    expect(saturationOf(punchy)).toBeGreaterThan(saturationOf(plain));
    expect(punchy[0]).toBeGreaterThan(punchy[1]);
    expect(punchy[1]).toBeGreaterThan(punchy[2]);
  });

  it('never leaves what a screen shows, however bright or dark the light', () => {
    for (const look of [Look.none, Look.punchy, Look.golden]) {
      for (const light of [0, 1e-6, 0.5, 40, 1e6]) {
        for (const part of Look.agx([light, light * 0.5, light * 0.1], 1, look)) {
          expect(part).toBeGreaterThanOrEqual(0);
          expect(part).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('exposes the light before it maps it, as Three’s exposure does', () => {
    expect(Look.agx([0.09, 0.09, 0.09], 2, Look.none)[1]).toBeCloseTo(
      Look.agx([0.18, 0.18, 0.18], 1, Look.none)[1],
      6,
    );
  });
});

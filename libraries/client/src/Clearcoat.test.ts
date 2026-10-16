import { describe, expect, it } from '@effect/vitest';
import * as Clearcoat from '#src/Clearcoat.ts';

/** The way `degrees` from straight up a surface, toward +x. */
const at = (degrees: number): Clearcoat.Way => {
  const angle = (degrees * Math.PI) / 180;
  return [Math.sin(angle), 0, Math.cos(angle)];
};

/** How much of the light falling evenly from everywhere on a matte surface of `colour` under `coat` it sends toward `seen`, red. */
const sentBack = (colour: number, coat: Clearcoat.Coat, seen: Clearcoat.Way) => {
  const steps = 256;
  let sum = 0;
  for (let up = 0; up < steps; up++) {
    for (let around = 0; around < steps * 2; around++) {
      const rise = ((up + 0.5) / steps) * (Math.PI / 2);
      const turn = ((around + 0.5) / (steps * 2)) * 2 * Math.PI;
      const lit: Clearcoat.Way = [
        Math.sin(rise) * Math.cos(turn),
        Math.sin(rise) * Math.sin(turn),
        Math.cos(rise),
      ];
      const matte = (colour / Math.PI) * lit[2];
      const [red] = Clearcoat.layered([matte, matte, matte], coat, seen, lit);
      sum += red * Math.sin(rise) * (Math.PI / 2 / steps) * ((2 * Math.PI) / (steps * 2));
    }
  }
  return sum;
};

describe('Clearcoat', () => {
  it('shines where its smooth coat mirrors the light, over a rough surface that only spreads it', () => {
    const coat = { strength: 1, roughness: 0.1 };
    const matte = 0.5 / Math.PI;
    const [mirrored] = Clearcoat.layered([matte, matte, matte], coat, at(30), at(-30));
    const [aside] = Clearcoat.layered([matte, matte, matte], coat, at(30), at(10));

    expect(mirrored).toBeGreaterThan(aside * 10);
  });

  it('dims what is under it by as much as its coat reflects where it is seen, as Three dims it', () => {
    const coat = { strength: 0.5, roughness: 0.3 };
    const under = [0.2, 0.2, 0.2] as const;
    const [red] = Clearcoat.layered(under, { ...coat, strength: 0 }, at(60), at(-20));

    expect(red).toBeCloseTo(0.2, 6);
    expect(Clearcoat.dimming(coat, at(0))).toBeCloseTo(1 - 0.5 * 0.04, 6);
    expect(Clearcoat.dimming(coat, at(90))).toBeCloseTo(0.5, 6);
  });

  it('sends back about all the light a white surface under it takes, and a black one what its coat reflects', () => {
    const coat = { strength: 1, roughness: 0.2 };

    expect(sentBack(1, coat, at(0))).toBeCloseTo(1, 1);
    expect(sentBack(0, coat, at(0))).toBeGreaterThan(0.03);
    expect(sentBack(0, coat, at(0))).toBeLessThan(0.06);
  });

  it('is chosen by a path as often as its coat reflects where it is seen, so what is under it carries as it would bare', () => {
    const coat = { strength: 0.8, roughness: 0.1 };

    expect(Clearcoat.chance(coat, at(0))).toBeCloseTo(0.8 * 0.04, 6);
    expect(Clearcoat.chance(coat, at(0)) + Clearcoat.dimming(coat, at(0))).toBeCloseTo(1, 6);
    expect(Clearcoat.chance({ strength: 0, roughness: 0.1 }, at(80))).toEqual(0);
  });
});

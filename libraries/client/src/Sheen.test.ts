import { describe, expect, it } from '@effect/vitest';
import * as Sheen from '#src/Sheen.ts';

/** The way `degrees` from straight up a surface, toward +x. */
const at = (degrees: number): Sheen.Way => {
  const angle = (degrees * Math.PI) / 180;
  return [Math.sin(angle), 0, Math.cos(angle)];
};

const table = Sheen.albedos();

/** How much of the light falling evenly from everywhere on a white matte surface under a white sheen as rough as `roughness` it sends toward `seen`, red. */
const sentBack = (roughness: number, seen: Sheen.Way) => {
  const steps = 128;
  let sum = 0;
  for (let up = 0; up < steps; up++) {
    for (let around = 0; around < steps * 2; around++) {
      const rise = ((up + 0.5) / steps) * (Math.PI / 2);
      const turn = ((around + 0.5) / (steps * 2)) * 2 * Math.PI;
      const lit: Sheen.Way = [
        Math.sin(rise) * Math.cos(turn),
        Math.sin(rise) * Math.sin(turn),
        Math.cos(rise),
      ];
      const matte = (1 / Math.PI) * lit[2];
      const [red] = Sheen.layered(
        [matte, matte, matte],
        { colour: [1, 1, 1], roughness },
        seen,
        lit,
        table,
      );
      sum += red * Math.sin(rise) * (Math.PI / 2 / steps) * ((2 * Math.PI) / (steps * 2));
    }
  }
  return sum;
};

describe('Sheen', () => {
  it('glints most where a surface is seen and lit at a glance, as velvet does at its edges', () => {
    const sheen = { colour: [1, 1, 1] as const, roughness: 0.5 };
    const [glancing] = Sheen.scattered(sheen, at(80), at(-80));
    const [square] = Sheen.scattered(sheen, at(0), at(0));

    expect(glancing / Math.cos((80 * Math.PI) / 180)).toBeGreaterThan(square * 2);
  });

  it('dims what is under it by as much as it sends back, so a white surface under it sends back about all the light it takes', () => {
    for (const roughness of [0.3, 0.6, 1]) {
      for (const degrees of [0, 45, 75]) {
        const sent = sentBack(roughness, at(degrees));
        expect(sent).toBeGreaterThan(0.85);
        expect(sent).toBeLessThan(1.1);
      }
    }
  });

  it('leaves what is under it as it is where it has no colour', () => {
    const under = [0.2, 0.3, 0.4] as const;

    expect(
      Sheen.layered(under, { colour: [0, 0, 0], roughness: 0.5 }, at(30), at(-20), table),
    ).toEqual(under);
  });
});

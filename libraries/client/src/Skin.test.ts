import { describe, expect, it } from '@effect/vitest';
import * as Skin from '#src/Skin.ts';

/** The light skin scatters out of a ring `bend` per millimetre round, lit along it from `cosine`, added up all round it, red, green, and blue. */
const allRound = (bend: number) => {
  const steps = 720;
  const sum = [0, 0, 0];
  for (let step = 0; step < steps; step++) {
    const angle = ((step + 0.5) / steps) * 2 * Math.PI - Math.PI;
    const lit = Skin.scattered(Math.cos(angle), bend);
    for (let part = 0; part < 3; part++) {
      sum[part] = (sum[part] ?? 0) + (lit[part] ?? 0) * ((2 * Math.PI) / steps);
    }
  }
  return sum;
};

describe('Skin.profileAt', () => {
  it('scatters all the light it takes in, each colour, out about where it came in', () => {
    // Added up over the plane about where it came in: as much as came in.
    const steps = 4000;
    const reach = 40;
    const sum = [0, 0, 0];
    for (let step = 0; step < steps; step++) {
      const away = ((step + 0.5) / steps) * reach;
      const profile = Skin.profileAt(away);
      for (let part = 0; part < 3; part++) {
        sum[part] = (sum[part] ?? 0) + (profile[part] ?? 0) * 2 * Math.PI * away * (reach / steps);
      }
    }

    for (const part of sum) {
      expect(part).toBeCloseTo(1, 2);
    }
  });

  it('carries red light farther under the skin than green, and green farther than blue', () => {
    const [red, green, blue] = Skin.profileAt(2);

    expect(red).toBeGreaterThan(green * 10);
    expect(green).toBeGreaterThan(blue);
  });
});

describe('Skin.scattered', () => {
  it('lights a flat surface as a matte one is lit, by the cosine to the light', () => {
    for (const cosine of [-0.5, 0, 0.3, 0.8, 1]) {
      const lit = Skin.scattered(cosine, 0);
      for (const part of lit) {
        expect(part).toBeCloseTo(Math.max(cosine, 0), 3);
      }
    }
  });

  it('carries red light past where the light grazes a curved surface, as it reddens the edge of a shadow', () => {
    // A nose, a centimetre round: where the light grazes it, and a little past.
    const [red, green, blue] = Skin.scattered(0, 0.1);
    const [pastRed, pastGreen] = Skin.scattered(-0.1, 0.1);

    expect(red).toBeGreaterThan(blue * 3);
    expect(green).toBeGreaterThan(blue);
    expect(pastRed).toBeGreaterThan(0.01);
    expect(pastRed).toBeGreaterThan(pastGreen * 5);
  });

  it('loses no light, only moves it about a curved surface', () => {
    for (const part of allRound(0.2)) {
      expect(part).toBeCloseTo(2, 1);
    }
  });
});

describe('Skin.table', () => {
  it('holds what scattered works out, read between its rows', () => {
    const table = Skin.table();

    for (const [cosine, bend] of [
      [0.2, 0.05],
      [-0.05, 0.3],
      [0.9, 0.01],
    ] as const) {
      const read = Skin.read(table, cosine, bend);
      const worked = Skin.scattered(cosine, bend);
      for (let part = 0; part < 3; part++) {
        expect(read[part]).toBeCloseTo(worked[part] ?? 0, 2);
      }
    }
  });
});

describe('Skin.transmitted', () => {
  it('lets all the light through skin of no thickness, and less through more, red farthest', () => {
    for (const part of Skin.transmitted(0)) {
      expect(part).toBeCloseTo(1, 6);
    }
    const [red, green, blue] = Skin.transmitted(1);
    expect(red).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(blue);
    const [thickRed] = Skin.transmitted(4);
    expect(thickRed).toBeLessThan(red);
  });

  it('lets red through the rim of an ear, two millimetres thick, and next to nothing through a hand', () => {
    const [red, , blue] = Skin.transmitted(2);
    const [palm] = Skin.transmitted(25);

    expect(red).toBeGreaterThan(0.05);
    expect(red).toBeGreaterThan(blue * 10);
    expect(palm).toBeLessThan(1e-6);
  });
});

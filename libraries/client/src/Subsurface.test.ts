import { describe, expect, it } from '@effect/vitest';
import * as Subsurface from '#src/Subsurface.ts';

/** A stream of numbers from 0 to 1 that is the same for the same seed. */
const numbers = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

/** Light walked through skin as deep as it goes, below the plane z = 0, as `colour` and `radius` make it, from `paths` paths entering at the origin: what of each colour comes back out, and how far from where it went in, on average, by what it carries. */
const slab = (colour: Subsurface.Colour, radius: Subsurface.Colour, paths: number) => {
  const random = numbers(17);
  const medium = Subsurface.mediumOf(colour, radius);
  const back = [0, 0, 0];
  const away = [0, 0, 0];
  for (let path = 0; path < paths; path++) {
    // In as a matte surface lets light in: as likely as its cosine, downward.
    const turn = random() * 2 * Math.PI;
    const rise = random();
    const out = Math.sqrt(1 - rise);
    let way: Subsurface.Colour = [out * Math.cos(turn), out * Math.sin(turn), -Math.sqrt(rise)];
    let at: Subsurface.Colour = [0, 0, 0];
    let carried: Subsurface.Colour = [1, 1, 1];
    for (let step = 0; step < Subsurface.STEPS; step++) {
      const along = Subsurface.distanceOf(medium, carried, random(), random());
      // Where it would leave through the surface above, if it goes up.
      const leaving = way[2] > 0 ? -at[2] / way[2] : Infinity;
      if (leaving <= along) {
        carried = Subsurface.leaving(medium, carried, leaving);
        const spread = Math.hypot(at[0] + way[0] * leaving, at[1] + way[1] * leaving);
        for (let part = 0; part < 3; part++) {
          back[part] = (back[part] ?? 0) + (carried[part] ?? 0);
          away[part] = (away[part] ?? 0) + (carried[part] ?? 0) * spread;
        }
        break;
      }
      at = [at[0] + way[0] * along, at[1] + way[1] * along, at[2] + way[2] * along];
      carried = Subsurface.scatteredAt(medium, carried, along);
      way = Subsurface.anyWay(random(), random());
    }
  }
  return {
    back: back.map((part) => part / paths),
    away: away.map((part, index) => part / Math.max(back[index] ?? 0, 1e-12)),
  };
};

describe('Subsurface', () => {
  it('gives back as much of each colour as the colour of the skin says, from deep inside it', () => {
    for (const colour of [
      [0.8, 0.5, 0.35],
      [0.3, 0.15, 0.1],
    ] as const) {
      const { back } = slab(colour, [3.67, 1.37, 0.68], 20000);

      for (let part = 0; part < 3; part++) {
        expect(back[part]).toBeCloseTo(colour[part] ?? 0, 1);
      }
    }
  });

  it('carries red light farther under it than green, and green farther than blue', () => {
    const {
      away: [red = 0, green = 0, blue = 0],
    } = slab([0.8, 0.5, 0.35], [3.67, 1.37, 0.68], 20000);

    expect(red).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(blue);
  });

  it('scatters every way alike', () => {
    const random = numbers(5);
    const sum = [0, 0, 0];
    const paths = 20000;
    for (let path = 0; path < paths; path++) {
      const way = Subsurface.anyWay(random(), random());
      expect(Math.hypot(...way)).toBeCloseTo(1, 6);
      for (let part = 0; part < 3; part++) {
        sum[part] = (sum[part] ?? 0) + (way[part] ?? 0);
      }
    }

    for (const part of sum) {
      expect(Math.abs(part / paths)).toBeLessThan(0.02);
    }
  });
});

describe('Subsurface.choosingOf', () => {
  it('lets each colour choose a step as often as the walk still carries it, every colour alike where it carries none', () => {
    expect(Subsurface.choosingOf([2, 1, 1])).toEqual([0.5, 0.25, 0.25]);
    expect(Subsurface.choosingOf([0, 0, 0])).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it('keeps what a walk carries of each colour near what it carries on average, rather than now and then hundreds of times more', () => {
    const random = numbers(17);
    const medium = Subsurface.mediumOf([0.5, 0.5, 0.5], [3.67, 1.37, 0.68]);
    const red: Array<number> = [];
    for (let path = 0; path < 20000; path++) {
      const turn = random() * 2 * Math.PI;
      const rise = random();
      const out = Math.sqrt(1 - rise);
      let way: Subsurface.Colour = [out * Math.cos(turn), out * Math.sin(turn), -Math.sqrt(rise)];
      let at: Subsurface.Colour = [0, 0, 0];
      let carried: Subsurface.Colour = [1, 1, 1];
      let got = 0;
      for (let step = 0; step < Subsurface.STEPS; step++) {
        const along = Subsurface.distanceOf(medium, carried, random(), random());
        const out = way[2] > 0 ? -at[2] / way[2] : Infinity;
        if (out <= along) {
          [got] = Subsurface.leaving(medium, carried, out);
          break;
        }
        at = [at[0] + way[0] * along, at[1] + way[1] * along, at[2] + way[2] * along];
        carried = Subsurface.scatteredAt(medium, carried, along);
        way = Subsurface.anyWay(random(), random());
      }
      red.push(got);
    }
    const mean = red.reduce((sum, value) => sum + value, 0) / red.length;
    const spread = Math.sqrt(red.reduce((sum, value) => sum + (value - mean) ** 2, 0) / red.length);

    expect(mean).toBeCloseTo(0.5, 1);
    expect(spread / mean).toBeLessThan(2);
    expect(Math.max(...red)).toBeLessThan(mean * 30);
  });
});

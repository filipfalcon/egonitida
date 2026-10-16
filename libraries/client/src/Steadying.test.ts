import { describe, expect, it } from '@effect/vitest';
import { Option } from 'effect';
import * as Steadying from '#src/Steadying.ts';

/** A stream of numbers from 0 to 1 that is the same for the same seed. */
const numbers = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

/** A pixel of a wall three metres away, lit `lit` every frame, its light as noisy as `noise` from the seed `seed`, followed for `frames` frames; and how far each frame's light strayed from `lit`, as a root mean square. */
const followed = (lit: number, noise: number, frames: number, seed = 7) => {
  const random = numbers(seed);
  let held: Option.Option<Steadying.Held> = Option.none();
  let traced = 0;
  for (let frame = 0; frame < frames; frame++) {
    const light = lit * (1 + (random() * 2 - 1) * noise);
    traced += (light - lit) ** 2;
    held = Option.some(
      Steadying.steadied(held, { light: [light, light, light], reaching: 1, depth: 3 }, 3),
    );
  }
  return { held, traced: Math.sqrt(traced / frames) };
};

describe('Steadying.steadied', () => {
  it('adds a still pixel’s noisy light up over the frames, its noise falling as they gather', () => {
    const errors = Array.from({ length: 200 }, (_, seed) => {
      const { held } = followed(0.5, 0.8, 64, seed);
      return Option.match(held, { onNone: () => 1, onSome: ({ light }) => light[0] - 0.5 });
    });
    const steadied = Math.sqrt(errors.reduce((sum, error) => sum + error ** 2, 0) / errors.length);
    const { traced } = followed(0.5, 0.8, 64);

    expect(steadied).toBeLessThan(traced / 3);
  });

  it('holds no more frames than it may, so a light that changes still shows', () => {
    const { held } = followed(0.5, 0, Steadying.MOST * 3);
    const changed = Steadying.steadied(held, { light: [1, 1, 1], reaching: 1, depth: 3 }, 3);

    expect(Option.map(held, ({ frames }) => frames)).toEqual(Option.some(Steadying.MOST));
    expect(changed.light[0]).toBeCloseTo(0.5 + 0.5 / Steadying.MOST, 6);
  });

  it('lets go of what the frames before held where something else lay, such as the wall behind a leg that moved', () => {
    const { held } = followed(0.5, 0, 10);
    const leg = Steadying.steadied(held, { light: [0.1, 0.1, 0.1], reaching: 0.4, depth: 2 }, 2.5);

    expect(leg.frames).toBe(1);
    expect(leg.light[0]).toBeCloseTo(0.1, 6);
    expect(leg.reaching).toBeCloseTo(0.4, 6);
  });

  it('keeps following a surface that only moves a little, as far as a share of how far it lies', () => {
    const { held } = followed(0.5, 0, 10);
    const near = Steadying.steadied(
      held,
      { light: [0.5, 0.5, 0.5], reaching: 1, depth: 3 },
      3 * (1 + Steadying.FOLLOWED / 2),
    );

    expect(near.frames).toBe(11);
  });

  it('knows how far its brightness strays, from what it has seen of it', () => {
    const random = numbers(3);
    let held: Option.Option<Steadying.Held> = Option.none();
    for (let frame = 0; frame < 400; frame++) {
      const light = random() < 0.5 ? 0 : 1;
      held = Option.some(
        Steadying.steadied(held, { light: [light, light, light], reaching: 1, depth: 3 }, 3),
      );
    }

    // A light that is nothing or one, as often, strays by a quarter, squared.
    expect(Option.map(held, Steadying.varianceOf).pipe(Option.getOrElse(() => 0))).toBeCloseTo(
      0.25,
      1,
    );
  });

  it('strays as far as it may while it holds too few frames to tell', () => {
    const fresh = Steadying.steadied(
      Option.none(),
      { light: [0.5, 0.5, 0.5], reaching: 1, depth: 3 },
      3,
    );

    expect(Steadying.varianceOf(fresh)).toBeGreaterThan(1);
  });
});

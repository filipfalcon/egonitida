import { Option } from 'effect';

/**
 * The light traced through the scene each frame steadied over the frames, as SVGF steadies it (Schied and others, 2017): each pixel's light added to what the frames before held where the same surface was then, so a ray or two a frame gather into many; let go of where something else lay there, such as the wall behind a leg that moved; and how far its brightness strays kept beside it, so it is smoothed only as far as it is noisy. Here as the graphics device works it out, so what it finds can be told against it.
 */

/** The most frames a pixel's light holds: each frame's weighs at least as much as one of them, so a light that changes shows within about as many frames. */
export const MOST = 32;

/** How far apart the surface a pixel held and the one it shows now may lie, as a share of how far it lies, and still be the same. */
export const FOLLOWED = 0.05;

/** The frames a pixel holds before how far its brightness strays is told by what it has seen of it, rather than taken to be as far as it may. */
export const TELLING = 4;

/** How far a brightness strays, squared, where too few frames tell it: far enough that it is smoothed as far as it can be. */
export const UNTOLD = 4;

/** How many times the steadied light is blurred each frame, each twice as far apart. */
export const ITERATIONS = 4;

/** What a pixel's light was in a frame, as traced: the light reaching it, how much of the sky does, and how far the surface lies from the camera. */
export interface Traced {
  readonly light: readonly [number, number, number];
  readonly reaching: number;
  readonly depth: number;
}

/** What a pixel holds of the frames so far: their light and how much of the sky reaches, as they add up; how many frames; how far its surface lay in the last; and its brightness and brightness squared as they add up, which tell how far it strays. */
export interface Held {
  readonly light: readonly [number, number, number];
  readonly reaching: number;
  readonly frames: number;
  readonly depth: number;
  readonly brightness: number;
  readonly squared: number;
}

/** How bright `light` is, as the eye weighs its colours. */
export const brightnessOf = (light: readonly [number, number, number]) =>
  0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2];

/** Whether a surface that lies `expected` away from where the camera was a frame ago is the one that lay `held` away there. */
export const same = (held: number, expected: number) =>
  Math.abs(held - expected) <= Math.abs(expected) * FOLLOWED;

/** What a pixel holds after a frame traced `traced`, whose surface lay `expected` away from where the camera was a frame before: added to what `held` held, if it held the same surface, and weighed as one of its frames; else what was traced alone. */
export const steadied = (held: Option.Option<Held>, traced: Traced, expected: number): Held => {
  const kept = Option.filter(held, (before) => same(before.depth, expected));
  const frames = Option.match(kept, {
    onNone: () => 1,
    onSome: (before) => Math.min(before.frames + 1, MOST),
  });
  const share = 1 / frames;
  const bright = brightnessOf(traced.light);
  const mix = (before: number, now: number) => before + (now - before) * share;
  return Option.match(kept, {
    onNone: () => ({
      light: traced.light,
      reaching: traced.reaching,
      frames,
      depth: traced.depth,
      brightness: bright,
      squared: bright * bright,
    }),
    onSome: (before) => ({
      light: [
        mix(before.light[0], traced.light[0]),
        mix(before.light[1], traced.light[1]),
        mix(before.light[2], traced.light[2]),
      ],
      reaching: mix(before.reaching, traced.reaching),
      frames,
      depth: traced.depth,
      brightness: mix(before.brightness, bright),
      squared: mix(before.squared, bright * bright),
    }),
  });
};

/** How far the brightness of what `held` holds strays, squared: as its frames tell it, or as far as it may while they are too few. */
export const varianceOf = (held: Held) =>
  held.frames < TELLING ? UNTOLD : Math.max(held.squared - held.brightness * held.brightness, 0);

/**
 * Exposure as a camera meters it, or an eye adapts: how bright the frame is, its brightness averaged in stops, the middle of the frame weighing most; how many stops it must open or close for that to show as middle grey, as a reflected-light meter is calibrated (ISO 2720), and as many more as it is compensated; and how it comes there over time, never at once, as an eye or a camera's exposure follows the light. The graphics device adds up the frame; what it adds up comes to an exposure here.
 */

/** How a viewport meters its exposure: what brightness it shows as middle grey; how many stops more it opens, as a camera's exposure compensation; in how many seconds the gap to what it aims for shrinks by e; and the fewest and most stops it opens, from Three.js's exposure of one. */
export interface Metered {
  readonly key: number;
  readonly compensation: number;
  readonly adaptation: number;
  readonly least: number;
  readonly most: number;
}

/** Metering as told, the rest as a camera meters by default: middle grey as an 18 % grey card, no compensation, adapting within about a second, and from eight stops closed to eight open. */
export const metered = (told: Partial<Metered> = {}): Metered => ({
  key: Math.max(told.key ?? 0.18, 1e-6),
  compensation: told.compensation ?? 0,
  adaptation: Math.max(told.adaptation ?? 0.7, 0),
  least: told.least ?? -8,
  most: told.most ?? 8,
});

/** The least brightness a pixel is read at, so a black one stops nothing up. */
export const FLOOR = 1e-4;

/** How far from the middle of the frame its weight falls to a share 1/e of the middle's, as a share of the frame. */
export const SPREAD = 0.25;

/** How much the edges of the frame weigh, beside the middle's one. */
export const EDGE = 0.05;

/** How much the pixel `across` and `up` the frame, each from 0 to 1, weighs in its metering: most in the middle, falling away toward the edges, which still weigh a little, as a camera metering about its middle weighs them. */
export const weightAt = (across: number, up: number) =>
  EDGE + Math.exp(-((across - 0.5) ** 2 + (up - 0.5) ** 2) / (SPREAD * SPREAD));

/** How bright a linear colour is, as the eye weighs its colours (Rec. 709). */
export const brightnessOf = (red: number, green: number, blue: number) =>
  0.2126 * red + 0.7152 * green + 0.0722 * blue;

/** What a frame adds up to for its metering: each pixel's weight times its brightness in stops, and its weights. */
export interface Sums {
  readonly stops: number;
  readonly weights: number;
}

/** What `pixels`, each as bright as it is and weighing as it does, add up to, as the graphics device adds them up. */
export const sumsOf = (
  pixels: ReadonlyArray<{ readonly brightness: number; readonly weight: number }>,
): Sums =>
  pixels.reduce(
    (sums, { brightness, weight }) => ({
      stops: sums.stops + weight * Math.log2(Math.max(brightness, FLOOR)),
      weights: sums.weights + weight,
    }),
    { stops: 0, weights: 0 },
  );

/** How bright a frame that adds up to `sums` is, its brightness averaged in stops. */
export const averageOf = (sums: Sums) =>
  sums.weights > 0 ? 2 ** (sums.stops / sums.weights) : FLOOR;

/** How many stops a frame as bright as `average` must be opened, or closed where fewer than none, to show as middle grey, and as many more as it is compensated, within its range. */
export const targetOf = (average: number, told: Metered) =>
  Math.min(
    Math.max(Math.log2(told.key / Math.max(average, FLOOR)) + told.compensation, told.least),
    told.most,
  );

/** The stops an exposure at `previous` comes to `seconds` later, aiming for `target`: the gap shrinking by e every `adaptation`, so it comes there alike however the time is cut into frames. */
export const adapted = (previous: number, target: number, seconds: number, told: Metered) =>
  told.adaptation > 0
    ? target + (previous - target) * Math.exp(-Math.max(seconds, 0) / told.adaptation)
    : target;

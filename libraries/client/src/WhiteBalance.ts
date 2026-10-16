/**
 * White balance as a photographer sets it on a grey card held where the subject stands: the light falling there read for its colour, the nearest a black body glows at, as a camera's temperature names it, and as far off that as a camera's tint takes out, no farther; and that light shown as white, as Bradford's chromatic adaptation turns a light's white to another's, the one Adobe's raw developers use, coming there over time, as an eye adapts to a light. The graphics device reads the light; what it reads comes to a balance here.
 */

/** A linear colour, red, green, and blue, as sRGB holds it. */
export type Colour = readonly [number, number, number];

/** A 3 × 3 matrix, row by row, turning a linear sRGB colour into another. */
export type Matrix = ReadonlyArray<number>;

/** How a viewport balances its white: how far about the middle of the frame its grey card reaches, as a share of the frame; in how many seconds the gap to what it aims for shrinks by e; the warmest and coolest light it balances for, in kelvin; and how far off the colours a black body glows it takes a light's tint out, in the CIE's 1960 chromaticity, as a camera's tint does. */
export interface Metered {
  readonly spot: number;
  readonly adaptation: number;
  readonly least: number;
  readonly most: number;
  readonly tint: number;
}

/** Balancing as told, the rest as a camera's grey card is used: about the middle twentieth of the frame, adapting within about a second, for lights from a candle's 2,000 K to a clear north sky's 15,000 K, and taking out a tint as far as a camera's does. */
export const metered = (told: Partial<Metered> = {}): Metered => ({
  spot: Math.min(Math.max(told.spot ?? 0.05, 0.005), 0.5),
  adaptation: Math.max(told.adaptation ?? 1, 0),
  least: Math.max(told.least ?? 2000, 1000),
  most: Math.min(told.most ?? 15000, 15000),
  tint: Math.max(told.tint ?? 0.02, 0),
});

/** A light balanced for: the temperature of the black body glowing nearest its colour, and how far off it that colour lies, as far as the tint takes out, in the CIE's 1960 chromaticity. */
export interface Balance {
  readonly kelvin: number;
  readonly off: readonly [number, number];
}

/** No balance at all: white as the screen's white, D65, nearly a black body at 6,500 K. */
export const none: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// From linear sRGB to the CIE's XYZ and back, and to and from the cones as Bradford has them.
const SRGB_TO_XYZ = [
  0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041,
] as const;
const BRADFORD = [
  0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296,
] as const;
/** The screen's white, D65, in XYZ. */
const D65 = [0.95047, 1, 1.08883] as const;

const times = (matrix: Matrix, colour: Colour): Colour => [
  (matrix[0] ?? 0) * colour[0] + (matrix[1] ?? 0) * colour[1] + (matrix[2] ?? 0) * colour[2],
  (matrix[3] ?? 0) * colour[0] + (matrix[4] ?? 0) * colour[1] + (matrix[5] ?? 0) * colour[2],
  (matrix[6] ?? 0) * colour[0] + (matrix[7] ?? 0) * colour[1] + (matrix[8] ?? 0) * colour[2],
];

const product = (left: Matrix, right: Matrix): Matrix =>
  Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    return [0, 1, 2].reduce(
      (sum, inner) => sum + (left[row * 3 + inner] ?? 0) * (right[inner * 3 + column] ?? 0),
      0,
    );
  });

const inverse = (m: Matrix): Matrix => {
  const at = (row: number, column: number) => m[row * 3 + column] ?? 0;
  const cofactor = (row: number, column: number) => {
    const [r0 = 0, r1 = 0] = [0, 1, 2].filter((r) => r !== row);
    const [c0 = 0, c1 = 0] = [0, 1, 2].filter((c) => c !== column);
    return (
      ((row + column) % 2 === 0 ? 1 : -1) * (at(r0, c0) * at(r1, c1) - at(r0, c1) * at(r1, c0))
    );
  };
  const determinant =
    at(0, 0) * cofactor(0, 0) + at(0, 1) * cofactor(0, 1) + at(0, 2) * cofactor(0, 2);
  return Array.from(
    { length: 9 },
    (_, index) => cofactor(index % 3, Math.floor(index / 3)) / determinant,
  );
};

const XYZ_TO_SRGB = inverse(SRGB_TO_XYZ);
const FROM_BRADFORD = inverse(BRADFORD);

/** How bright a linear colour is, as the eye weighs its colours (Rec. 709). */
export const brightnessOf = (colour: Colour) =>
  0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2];

/** Where the colours a black body glows at `kelvin` lie in the CIE's 1960 chromaticity, as Krystek works them out (1985), from 1,000 to 15,000 K. */
const blackBodyAt = (kelvin: number): readonly [number, number] => {
  const t = kelvin;
  return [
    (0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) /
      (1 + 8.42420235e-4 * t + 7.08145163e-7 * t * t),
    (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) /
      (1 - 2.89741816e-5 * t + 1.61456053e-7 * t * t),
  ];
};

/** Where `xyz` lies in the CIE's 1960 chromaticity. */
const chromaticityOf = (xyz: Colour): readonly [number, number] => {
  const below = xyz[0] + 15 * xyz[1] + 3 * xyz[2];
  return below > 0 ? [(4 * xyz[0]) / below, (6 * xyz[1]) / below] : blackBodyAt(6500);
};

/** The XYZ of a light as bright as one lying at `place` in the CIE's 1960 chromaticity. */
const xyzAt = ([u, v]: readonly [number, number]): Colour => {
  const below = 2 * u - 8 * v + 4;
  const x = (3 * u) / below;
  const y = (2 * v) / below;
  return [x / y, 1, (1 - x - y) / y];
};

/** The colour of the light a black body glows at `kelvin`, as bright as white, in linear sRGB. */
export const lightOf = (kelvin: number): Colour => times(XYZ_TO_SRGB, xyzAt(blackBodyAt(kelvin)));

/** How many steps the temperatures within a range are sought in, evenly in mireds, as a camera's are. */
const SOUGHT = 2000;

/** The balance for the light `light`, a linear colour, as `told`: the temperature, within its range, whose black body glows nearest its colour, and how far off it its colour lies, no farther than the tint takes out. */
export const balanceOf = (light: Colour, told: Metered): Balance => {
  const place = chromaticityOf(times(SRGB_TO_XYZ, light));
  const nearest = { kelvin: told.most, distance: Number.POSITIVE_INFINITY };
  for (let step = 0; step <= SOUGHT; step++) {
    const mireds = 1e6 / told.most + ((1e6 / told.least - 1e6 / told.most) * step) / SOUGHT;
    const kelvin = 1e6 / mireds;
    const [u, v] = blackBodyAt(kelvin);
    const distance = Math.hypot(place[0] - u, place[1] - v);
    if (distance < nearest.distance) {
      nearest.kelvin = kelvin;
      nearest.distance = distance;
    }
  }
  const [u, v] = blackBodyAt(nearest.kelvin);
  const off: readonly [number, number] = [place[0] - u, place[1] - v];
  const length = Math.hypot(...off);
  const kept = length > told.tint ? told.tint / length : 1;
  return { kelvin: nearest.kelvin, off: [off[0] * kept, off[1] * kept] };
};

/** What turns the light `balance` was balanced for into the screen's white, and every colour with it, in linear sRGB, as Bradford's chromatic adaptation turns the cones' response to one white into their response to another: so a grey under that light shows grey, as bright as it was. */
export const matrixOf = (balance: Balance): Matrix => {
  const [u, v] = blackBodyAt(balance.kelvin);
  const white = xyzAt([u + balance.off[0], v + balance.off[1]]);
  const from = times(BRADFORD, white);
  const to = times(BRADFORD, D65);
  const scaled = [to[0] / from[0], 0, 0, 0, to[1] / from[1], 0, 0, 0, to[2] / from[2]];
  return product(
    XYZ_TO_SRGB,
    product(FROM_BRADFORD, product(scaled, product(BRADFORD, SRGB_TO_XYZ))),
  );
};

/** The balance at `previous` comes to `seconds` later, aiming for `target`: the gap in mireds and in tint shrinking by e every `adaptation`, so it comes there alike however the time is cut into frames. */
export const adapted = (
  previous: Balance,
  target: Balance,
  seconds: number,
  told: Metered,
): Balance => {
  const kept = told.adaptation > 0 ? Math.exp(-Math.max(seconds, 0) / told.adaptation) : 0;
  const toward = (from: number, to: number) => to + (from - to) * kept;
  return {
    kelvin: 1e6 / toward(1e6 / previous.kelvin, 1e6 / target.kelvin),
    off: [toward(previous.off[0], target.off[0]), toward(previous.off[1], target.off[1])],
  };
};

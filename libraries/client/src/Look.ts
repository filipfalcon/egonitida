import { clamp, dot, float, log2, mat3, max, pow, vec3 } from 'three/tsl';
import type * as Three from 'three/webgpu';

/**
 * A look over AgX, as Blender's looks are: AgX maps a scene's light to the screen's as Sobotka draws it (2022), as Three.js's `AgXToneMapping` does, softly, keeping every colour's hue as it brightens to white; a look grades it within, where its light is laid out in stops, after its curve and before the screen's colours are made, by an ASC CDL, a slope, an offset, and a power for each colour, and a saturation, as the reference AgX shaders grade theirs. Here as the graphics device works it out, so what it finds can be told against it.
 */

/** A colour, red, green, and blue. */
export type Colour = readonly [number, number, number];

/** A grade within AgX, as an ASC CDL: each colour times `slope`, plus `offset`, to the power of `power`, and then drawn `saturation` times as far from its grey. */
export interface Look {
  readonly slope: Colour;
  readonly offset: Colour;
  readonly power: Colour;
  readonly saturation: number;
}

/** No grade: AgX as Three.js draws it. */
export const none: Look = { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 };

/** More contrast and fuller colours, as Blender's Punchy look draws them. */
export const punchy: Look = { ...none, power: [1.35, 1.35, 1.35], saturation: 1.4 };

/** Warm, as a golden hour's light, a little paler, as Blender's Golden look draws it. */
export const golden: Look = {
  ...none,
  slope: [1, 0.9, 0.5],
  power: [0.8, 0.8, 0.8],
  saturation: 0.8,
};

// AgX as Three.js has it: its matrices by columns, and the stops it lays its light out between.
const TO_REC2020 = [0.6274, 0.0691, 0.0164, 0.3293, 0.9195, 0.088, 0.0433, 0.0113, 0.8956] as const;
const FROM_REC2020 = [
  1.6605, -0.1246, -0.0182, -0.5876, 1.1329, -0.1006, -0.0728, -0.0083, 1.1187,
] as const;
const INSET = [
  0.856627153315983, 0.137318972929847, 0.11189821299995, 0.0951212405381588, 0.761241990602591,
  0.0767994186031903, 0.0482516061458583, 0.101439036467562, 0.811302368396859,
] as const;
const OUTSET = [
  1.1271005818144368, -0.1413297634984383, -0.14132976349843826, -0.11060664309660323,
  1.157823702216272, -0.11060664309660294, -0.016493938717834573, -0.016493938717834257,
  1.2519364065950405,
] as const;
const LEAST = -12.47393;
const MOST = 4.026069;

/** `colour` turned by `columns`, a matrix by its columns. */
const turned = (columns: ReadonlyArray<number>, colour: Colour): Colour => [
  (columns[0] ?? 0) * colour[0] + (columns[3] ?? 0) * colour[1] + (columns[6] ?? 0) * colour[2],
  (columns[1] ?? 0) * colour[0] + (columns[4] ?? 0) * colour[1] + (columns[7] ?? 0) * colour[2],
  (columns[2] ?? 0) * colour[0] + (columns[5] ?? 0) * colour[1] + (columns[8] ?? 0) * colour[2],
];

/** AgX's curve, as Three.js fits it. */
const curve = (x: number) => {
  const x2 = x * x;
  const x4 = x2 * x2;
  return (
    15.5 * x4 * x2 -
    40.14 * x4 * x +
    31.96 * x4 -
    6.868 * x2 * x +
    0.4298 * x2 +
    0.1191 * x -
    0.00232
  );
};

const map = (colour: Colour, each: (part: number, index: number) => number): Colour => [
  each(colour[0], 0),
  each(colour[1], 1),
  each(colour[2], 2),
];

/** What `look` makes of `laid`, a colour as AgX lays it out after its curve: graded by its CDL, and drawn as far from its grey as its saturation says, its grey as the eye weighs its colours before it is graded. */
const graded = (laid: Colour, look: Look): Colour => {
  const grey = 0.2126 * laid[0] + 0.7152 * laid[1] + 0.0722 * laid[2];
  const cdl = map(
    laid,
    (part, index) =>
      Math.max(part * (look.slope[index] ?? 1) + (look.offset[index] ?? 0), 0) **
      (look.power[index] ?? 1),
  );
  return map(cdl, (part) => grey + look.saturation * (part - grey));
};

/** The screen's linear colour AgX makes of the scene's light `colour`, in linear sRGB, exposed `exposure` times, graded by `look` within. */
export const agx = (colour: Colour, exposure: number, look: Look): Colour => {
  const inset = turned(
    INSET,
    turned(
      TO_REC2020,
      map(colour, (part) => part * exposure),
    ),
  );
  const laid = map(inset, (part) =>
    curve(Math.min(Math.max((Math.log2(Math.max(part, 1e-10)) - LEAST) / (MOST - LEAST), 0), 1)),
  );
  const outset = turned(OUTSET, graded(laid, look));
  const shown = turned(
    FROM_REC2020,
    map(outset, (part) => Math.max(part, 0) ** 2.2),
  );
  return map(shown, (part) => Math.min(Math.max(part, 0), 1));
};

const matrixOf = (columns: ReadonlyArray<number>) =>
  mat3(
    vec3(columns[0] ?? 0, columns[1] ?? 0, columns[2] ?? 0),
    vec3(columns[3] ?? 0, columns[4] ?? 0, columns[5] ?? 0),
    vec3(columns[6] ?? 0, columns[7] ?? 0, columns[8] ?? 0),
  );

/** `agx` as the graphics device works it out: the screen's linear colour AgX makes of `colour`, exposed `exposure` times, graded by `look` within. */
export const agxNode = (
  colour: Three.Node<'vec3'>,
  exposure: Three.Node<'float'>,
  look: Look,
): Three.Node<'vec3'> => {
  const inset = matrixOf(INSET)
    .mul(matrixOf(TO_REC2020).mul(colour.mul(exposure)))
    .toVar();
  const x = clamp(
    log2(max(inset, 1e-10))
      .sub(LEAST)
      .div(MOST - LEAST),
    0,
    1,
  ).toVar();
  const x2 = x.mul(x).toVar();
  const x4 = x2.mul(x2).toVar();
  const laid = x4
    .mul(x2)
    .mul(15.5)
    .sub(x4.mul(x).mul(40.14))
    .add(x4.mul(31.96))
    .sub(x2.mul(x).mul(6.868))
    .add(x2.mul(0.4298))
    .add(x.mul(0.1191))
    .sub(0.00232)
    .toVar();
  const grey = dot(laid, vec3(0.2126, 0.7152, 0.0722));
  const cdl = pow(
    max(laid.mul(vec3(...look.slope)).add(vec3(...look.offset)), 0),
    vec3(...look.power),
  );
  const graded = cdl.sub(grey).mul(float(look.saturation)).add(grey);
  const outset = matrixOf(OUTSET).mul(graded);
  return clamp(matrixOf(FROM_REC2020).mul(pow(max(outset, 0), vec3(2.2))), 0, 1);
};

/**
 * The sheen of cloth, as Three.js's physical material models it: fibres standing up from a surface catch light most where it is seen and lit at a glance, as Estevez and Kulla's distribution (Charlie, 2017) spreads it, as rough as the sheen is, their shadowing as Neubelt and Pettineo approximate it; laid over what is under it, which it dims by as much as it sends back. Worked out in the surface's own frame, z the way it faces. Here as a path tracer on the graphics device works it out, so what it finds can be told against it.
 */

/** An amount of light, red, green, and blue. */
export type Colour = readonly [number, number, number];

/** A way, of length one, in a surface's frame: z the way it faces. */
export type Way = readonly [number, number, number];

/** A sheen: its colour, as Three's sheen colour times its sheen, and how rough it is, from nothing to a whole. */
export interface Layer {
  readonly colour: Colour;
  readonly roughness: number;
}

/** How many fibres face the way at `cosine` from the way the surface faces, as Charlie spreads them. */
const fibres = (roughness: number, cosine: number) => {
  const alpha = Math.max(roughness, LEAST_ROUGH) ** 2;
  const inverse = 1 / alpha;
  const sineSquared = Math.max(1 - cosine * cosine, 0.0078125);
  return ((2 + inverse) * sineSquared ** (inverse / 2)) / (2 * Math.PI);
};

/** How much of the sheen its fibres leave unshadowed, seen at `seen` and lit at `lit`, as Neubelt has it. */
const unshadowed = (seen: number, lit: number) =>
  Math.min(Math.max(1 / (4 * (lit + seen - lit * seen)), 0), 1);

/** How many roughnesses, from `LEAST_ROUGH` to a whole, and how many cosines, from nothing to one, the table of how much a sheen sends back holds. */
export const ROUGHNESSES = 16;
export const COSINES = 32;

/** The least rough a sheen is taken to be: smoother, its fibres all stand straight up, and none catch light. */
export const LEAST_ROUGH = 0.07;

/** The roughness of the table's `row`th row. */
const roughnessOf = (row: number) => LEAST_ROUGH + ((1 - LEAST_ROUGH) * row) / (ROUGHNESSES - 1);

/** How many steps up and around the light falling on a sheen from everywhere is added up in. */
const ALBEDO_STEPS = 32;

/**
 * How much of the light falling on a sheen from everywhere it sends back, for every roughness and cosine it is seen at, worked out as `scattered` sends it, rows of roughness, each `COSINES` long: what the sheen is dimmed under by. Three fits it for its own sheen's shadowing instead, which sends back less at a glance than Neubelt's does, so what is under a smooth sheen would send back more than reaches it.
 */
export const albedos = (): Float32Array => {
  const table = new Float32Array(ROUGHNESSES * COSINES);
  for (let row = 0; row < ROUGHNESSES; row++) {
    const layer: Layer = { colour: [1, 1, 1], roughness: roughnessOf(row) };
    for (let column = 0; column < COSINES; column++) {
      const cosine = Math.max(column / (COSINES - 1), 1e-3);
      const seen: Way = [Math.sqrt(1 - cosine * cosine), 0, cosine];
      let sum = 0;
      for (let up = 0; up < ALBEDO_STEPS; up++) {
        // Even steps of the cosine, which are even steps of the sphere's area above the surface.
        const rise = (up + 0.5) / ALBEDO_STEPS;
        const round = Math.sqrt(1 - rise * rise);
        for (let around = 0; around < ALBEDO_STEPS * 2; around++) {
          const turn = ((around + 0.5) / (ALBEDO_STEPS * 2)) * 2 * Math.PI;
          const lit: Way = [round * Math.cos(turn), round * Math.sin(turn), rise];
          const [red] = scattered(layer, seen, lit);
          sum += red * (1 / ALBEDO_STEPS) * ((2 * Math.PI) / (ALBEDO_STEPS * 2));
        }
      }
      table[row * COSINES + column] = Math.min(sum, 1);
    }
  }
  return table;
};

/** How much a sheen as rough as `roughness` sends back, seen at `cosine`, read from `table` between its nearest rows and columns. */
export const albedoOf = (table: Float32Array, roughness: number, cosine: number) => {
  const row =
    Math.min(Math.max((roughness - LEAST_ROUGH) / (1 - LEAST_ROUGH), 0), 1) * (ROUGHNESSES - 1);
  const column = Math.min(Math.max(cosine, 0), 1) * (COSINES - 1);
  const low = Math.floor(row);
  const left = Math.floor(column);
  const high = Math.min(low + 1, ROUGHNESSES - 1);
  const right = Math.min(left + 1, COSINES - 1);
  const up = row - low;
  const across = column - left;
  const at = (r: number, c: number) => table[r * COSINES + c] ?? 0;
  return (
    (at(low, left) * (1 - across) + at(low, right) * across) * (1 - up) +
    (at(high, left) * (1 - across) + at(high, right) * across) * up
  );
};

/** How much of the light reaching the sheen `layer` from `lit` it sends toward `seen`, times the cosine it was lit at. Nothing from or toward a way below it. */
export const scattered = (layer: Layer, seen: Way, lit: Way): Colour => {
  if (seen[2] <= 0 || lit[2] <= 0) {
    return [0, 0, 0];
  }
  const sum = [seen[0] + lit[0], seen[1] + lit[1], seen[2] + lit[2]];
  const long = Math.hypot(sum[0] ?? 0, sum[1] ?? 0, sum[2] ?? 0) || 1;
  const cosHalf = Math.max((sum[2] ?? 0) / long, 0);
  const weight =
    fibres(layer.roughness, cosHalf) * unshadowed(seen[2], lit[2]) * Math.max(lit[2], 0);
  return [layer.colour[0] * weight, layer.colour[1] * weight, layer.colour[2] * weight];
};

/** What a surface under the sheen `layer` sends toward `seen` of the light from `lit`, `under`, as it comes to with the sheen over it: dimmed by as much as the sheen sends back, seen or lit, whichever more, as `table` holds it, and the sheen's own added. */
export const layered = (
  under: Colour,
  layer: Layer,
  seen: Way,
  lit: Way,
  table: Float32Array,
): Colour => {
  const strongest = Math.max(layer.colour[0], layer.colour[1], layer.colour[2]);
  if (strongest <= 0) {
    return under;
  }
  const dimmed =
    1 -
    strongest *
      Math.max(albedoOf(table, layer.roughness, seen[2]), albedoOf(table, layer.roughness, lit[2]));
  const own = scattered(layer, seen, lit);
  return [under[0] * dimmed + own[0], under[1] * dimmed + own[1], under[2] * dimmed + own[2]];
};

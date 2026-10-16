/**
 * Light under skin, as it scatters: taken in at one place and given out about it, red farther than green and green farther than blue, as d'Eon and Luebke's sum of Gaussians has it (2007); and a surface of skin lit by it, as Penner pre-integrates it (2011), over a ring as curved as the surface, so a curved surface's light carries past where the light grazes it, reddening the edge of its shadow, and a flat one is lit as a matte one is. Here as the graphics device reads it from a picture, so what it finds can be told against it.
 */

/** The Gaussians skin's light scatters as: how far each spreads, as its variance in square millimetres, and how much of each colour, red, green, and blue, it carries. */
export const PROFILE = [
  { variance: 0.0064, weights: [0.233, 0.455, 0.649] },
  { variance: 0.0484, weights: [0.1, 0.336, 0.344] },
  { variance: 0.187, weights: [0.118, 0.198, 0] },
  { variance: 0.567, weights: [0.113, 0.007, 0.007] },
  { variance: 1.99, weights: [0.358, 0.004, 0] },
  { variance: 7.41, weights: [0.078, 0, 0] },
] as const;

/** How far light goes under skin before it meets something, red, green, and blue, in millimetres, as Jensen and others measured it (2001). */
export const RADIUS = [3.67, 1.37, 0.68] as const;

/** How far the widest Gaussian spreads, in millimetres: as far as its standard deviation. */
const WIDEST = Math.sqrt(7.41);

/** How much light skin gives out `away` millimetres from where it took it in, red, green, and blue, per square millimetre. */
export const profileAt = (away: number): readonly [number, number, number] => {
  const light = [0, 0, 0];
  for (const { variance, weights } of PROFILE) {
    const spread = Math.exp(-(away * away) / (2 * variance)) / (2 * Math.PI * variance);
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (weights[part] ?? 0) * spread;
    }
  }
  return [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
};

/** How much light skin gives out `away` millimetres across from a line it took it in along, red, green, and blue, per millimetre: the profile added up along the line, as a surface curved one way, round a ring, scatters it. */
export const lineAt = (away: number): readonly [number, number, number] => {
  const light = [0, 0, 0];
  for (const { variance, weights } of PROFILE) {
    const spread = Math.exp(-(away * away) / (2 * variance)) / Math.sqrt(2 * Math.PI * variance);
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (weights[part] ?? 0) * spread;
    }
  }
  return [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
};

/** How much of the light falling on the far side of skin `thickness` millimetres thick comes through it, red, green, and blue, as Jimenez and others work it out from the same Gaussians (2010): each as far as its variance spreads it, all of it through skin of no thickness. */
export const transmitted = (thickness: number): readonly [number, number, number] => {
  const light = [0, 0, 0];
  for (const { variance, weights } of PROFILE) {
    const through = Math.exp(-(thickness * thickness) / variance);
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (weights[part] ?? 0) * through;
    }
  }
  return [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
};

/** How many steps the light about a ring is added up in. */
const STEPS = 256;

/** How a surface of skin is lit, red, green, and blue, by a light at `cosine` to the way it faces, where it is curved `bend` per millimetre, one over how round it is: the cosine, as a matte surface is lit, carried about the ring as far as the light under it scatters. */
export const scattered = (cosine: number, bend: number): readonly [number, number, number] => {
  const facing = Math.min(Math.max(cosine, -1), 1);
  if (bend <= 1e-6) {
    const lit = Math.max(facing, 0);
    return [lit, lit, lit];
  }
  const round = 1 / bend;
  const angle = Math.acos(facing);
  // As far about the ring as the light scatters to, at most all round it.
  const reach = Math.min(Math.PI, (4 * WIDEST) / round);
  const lit = [0, 0, 0];
  const weighed = [0, 0, 0];
  for (let step = 0; step < STEPS; step++) {
    const turn = ((step + 0.5) / STEPS) * 2 * reach - reach;
    const profile = lineAt(2 * round * Math.abs(Math.sin(turn / 2)));
    const light = Math.max(Math.cos(angle + turn), 0);
    for (let part = 0; part < 3; part++) {
      lit[part] = (lit[part] ?? 0) + light * (profile[part] ?? 0);
      weighed[part] = (weighed[part] ?? 0) + (profile[part] ?? 0);
    }
  }
  const share = (part: number) => (lit[part] ?? 0) / Math.max(weighed[part] ?? 0, 1e-12);
  return [share(0), share(1), share(2)];
};

/** How many cosines to the light, from -1 to 1, and how many bends the table holds. */
export const COSINES = 128;
export const BENDS = 32;

/** The most a surface bends that the table holds, per millimetre: a surface two millimetres round. */
export const MOST_BEND = 0.5;

/** Where in the table's bends the bend `bend` lies, from 0 to 1: closer together where a surface is flatter, where most of a body is. */
export const bendAt = (bend: number) => Math.sqrt(Math.min(Math.max(bend / MOST_BEND, 0), 1));

/** How skin is lit for every cosine and bend, as `scattered` works it out, four numbers each, red, green, blue, and one: a picture `COSINES` rows of cosines from -1 up, `BENDS` columns of bends from none across. */
export const table = (): Float32Array => {
  const values = new Float32Array(COSINES * BENDS * 4);
  for (let row = 0; row < COSINES; row++) {
    const cosine = (row / (COSINES - 1)) * 2 - 1;
    for (let column = 0; column < BENDS; column++) {
      const bend = MOST_BEND * (column / (BENDS - 1)) ** 2;
      values.set([...scattered(cosine, bend), 1], (row * BENDS + column) * 4);
    }
  }
  return values;
};

/** How skin is lit at `cosine` and `bend`, read from `values` between its nearest rows and columns, as the graphics device reads the picture. */
export const read = (
  values: Float32Array,
  cosine: number,
  bend: number,
): readonly [number, number, number] => {
  const row = Math.min(Math.max((cosine + 1) / 2, 0), 1) * (COSINES - 1);
  const column = bendAt(bend) * (BENDS - 1);
  const low = Math.floor(row);
  const left = Math.floor(column);
  const high = Math.min(low + 1, COSINES - 1);
  const right = Math.min(left + 1, BENDS - 1);
  const up = row - low;
  const across = column - left;
  const at = (r: number, c: number, part: number) => values[(r * BENDS + c) * 4 + part] ?? 0;
  const part = (index: number) =>
    (at(low, left, index) * (1 - across) + at(low, right, index) * across) * (1 - up) +
    (at(high, left, index) * (1 - across) + at(high, right, index) * across) * up;
  return [part(0), part(1), part(2)];
};

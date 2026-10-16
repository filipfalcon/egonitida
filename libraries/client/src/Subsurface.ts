/**
 * Light walked under a surface, as Chiang, Kutz, and Burley walk it (2016) and Cycles' random walk does: in through the surface, then on in straight steps as long as the medium's thickness makes likely, scattered every way alike after each, until it leaves through the surface again, each colour carried as much as it would be had its own thickness chosen the steps, as one colour chosen each step, as likely as the walk still carries it, does choose them. How thick the medium is, each colour, is one over how far it carries light; how much it scatters rather than takes in, each colour, is what gives back the colour of the surface from deep inside it. Here as the graphics device works it out, so what it finds can be told against it.
 */

/** Three numbers, red, green, and blue; or a point or a way. */
export type Colour = readonly [number, number, number];

/** How near a step's start a surface may be and still be met: inside the medium a walk starts on no surface, so any surface ahead, however near, is where it leaves. */
export const NEAREST = 1e-7;

/** The most steps a walk takes before it is given up, as Cycles gives it up. */
export const STEPS = 64;

/** A medium under a surface: how many times per unit light meets something in it, each colour, and how much of what it meets it scatters rather than takes in. */
export interface Medium {
  readonly extinction: Colour;
  readonly albedo: Colour;
}

/** How much of what light meets a medium scatters rather than takes in, so that from deep in it, scattered over and over, it gives back as much as `colour`, as Chiang and others fit it. */
export const albedoOf = (colour: number) => {
  const given = Math.min(Math.max(colour, 0), 0.999);
  return (
    1 -
    (4.09712 + 4.20863 * given - Math.sqrt(9.59217 + 41.6808 * given + 17.7126 * given * given)) **
      2
  );
};

/** The medium under a surface of `colour` that carries each colour as far as `radius` on average before it meets something. */
export const mediumOf = (colour: Colour, radius: Colour): Medium => ({
  extinction: [
    1 / Math.max(radius[0], 1e-9),
    1 / Math.max(radius[1], 1e-9),
    1 / Math.max(radius[2], 1e-9),
  ],
  albedo: [albedoOf(colour[0]), albedoOf(colour[1]), albedoOf(colour[2])],
});

/** How likely each colour is to choose a step's length, as Cycles chooses it: as much as the walk still carries of it, alike where it carries none, so no colour carries far more than the steps it chose make likely. */
export const choosingOf = (carried: Colour): Colour => {
  const sum = carried[0] + carried[1] + carried[2];
  return sum > 0 ? [carried[0] / sum, carried[1] / sum, carried[2] / sum] : [1 / 3, 1 / 3, 1 / 3];
};

/** How far the next step goes, as one colour's thickness makes likely, the colour chosen by `choose`, as likely as `choosingOf` makes it for what the walk carries, `carried`, and the length by `length`, both from 0 to 1. */
export const distanceOf = (medium: Medium, carried: Colour, choose: number, length: number) => {
  const [red, green] = choosingOf(carried);
  const colour = choose < red ? 0 : choose < red + green ? 1 : 2;
  return -Math.log(1 - length) / (medium.extinction[colour] ?? 1);
};

/** What `carried` comes to after a step `along` long that met something and scattered: as much as the medium scatters each colour there, over how likely the step was, each colour choosing it as `choosingOf` makes it. */
export const scatteredAt = (medium: Medium, carried: Colour, along: number): Colour => {
  const choosing = choosingOf(carried);
  const through = medium.extinction.map((thick) => Math.exp(-thick * along));
  const likely = medium.extinction.reduce(
    (sum, thick, part) => sum + (choosing[part] ?? 0) * thick * (through[part] ?? 0),
    0,
  );
  const weight = (part: number) =>
    ((medium.albedo[part] ?? 0) * (medium.extinction[part] ?? 0) * (through[part] ?? 0)) /
    Math.max(likely, 1e-30);
  return [carried[0] * weight(0), carried[1] * weight(1), carried[2] * weight(2)];
};

/** What `carried` comes to after leaving through the surface `along` on: as much as gets that far, each colour, over how likely a step was to go as far, each colour choosing it as `choosingOf` makes it. */
export const leaving = (medium: Medium, carried: Colour, along: number): Colour => {
  const choosing = choosingOf(carried);
  const through = medium.extinction.map((thick) => Math.exp(-thick * along));
  const likely = through.reduce((sum, part, index) => sum + (choosing[index] ?? 0) * part, 0);
  const weight = (part: number) => (through[part] ?? 0) / Math.max(likely, 1e-30);
  return [carried[0] * weight(0), carried[1] * weight(1), carried[2] * weight(2)];
};

/** A way, of length one, any way alike, from two numbers from 0 to 1. */
export const anyWay = (first: number, second: number): Colour => {
  const up = 1 - 2 * first;
  const round = Math.sqrt(Math.max(1 - up * up, 0));
  const turn = 2 * Math.PI * second;
  return [round * Math.cos(turn), round * Math.sin(turn), up];
};

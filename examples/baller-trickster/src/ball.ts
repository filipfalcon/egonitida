import * as Three from 'three/webgpu';

/**
 * The ball's panels, made as the page starts: a classic football, a truncated icosahedron blown round, its twelve pentagons dark and its twenty hexagons white, stitched along seams that dip into it; painted over a sphere as Three's sphere lays its picture, its colour and how its surface faces, as a game draws it and a photograph traces it.
 */

/** How many texels the ball's pictures have down them, unless told otherwise; twice as many across. */
export const HEIGHT = 512;

/** The colour of its white panels and its dark ones, linear, and how far a seam darkens them at its deepest. */
const WHITE = 0.75;
const DARK = 0.02;
const SEAMED = 0.35;

/** How wide a seam is, as how near two panels' faces are to being met first, for a ray from the ball's middle. */
const SEAM = 0.004;

/** How deep a seam dips, as how far it tilts the surface. */
const DIP = 0.6;

const golden = (1 + Math.sqrt(5)) / 2;

/** How far a truncated icosahedron's pentagons and hexagons lie from its middle, as shares of its edge: a ray from the middle meets first the face whose plane, so far, it meets nearest. */
const PENTAGON = 2.327;
const HEXAGON = 2.267;

const unit = (x: number, y: number, z: number): readonly [number, number, number] => {
  const long = Math.hypot(x, y, z);
  return [x / long, y / long, z / long];
};

/** Every arrangement of `a`, `b`, `c` turned about, each sign of each. */
const cyclic = (a: number, b: number, c: number) =>
  [
    [a, b, c],
    [c, a, b],
    [b, c, a],
  ].flatMap(([x = 0, y = 0, z = 0]) =>
    [-1, 1].flatMap((sx) =>
      [-1, 1].flatMap((sy) => [-1, 1].map((sz) => unit(x * sx, y * sy, z * sz))),
    ),
  );

/** Each face's way out from the middle, and how far its plane lies: the pentagons where an icosahedron's corners are, the hexagons where the middles of its faces are, a dodecahedron's corners; each once. */
const faces = (() => {
  const once = (ways: ReadonlyArray<readonly [number, number, number]>) =>
    ways.filter(
      (way, index) =>
        ways.findIndex(
          (other) => Math.hypot(way[0] - other[0], way[1] - other[1], way[2] - other[2]) < 1e-6,
        ) === index,
    );
  return [
    ...once(cyclic(0, 1, golden)).map((way) => ({ way, far: PENTAGON, pentagon: true })),
    ...once([...cyclic(1, 1, 1), ...cyclic(0, golden, 1 / golden)]).map((way) => ({
      way,
      far: HEXAGON,
      pentagon: false,
    })),
  ];
})();

/** Where Three's sphere lays its picture the way `way` from its middle, of length one: across and up, from 0 to 1, up toward its top, as the picture's rows run up from its first. */
export const placeOf = (way: readonly [number, number, number]): readonly [number, number] => {
  const turn = Math.atan2(way[2], -way[0]);
  const across = (turn < 0 ? turn + 2 * Math.PI : turn) / (2 * Math.PI);
  const down = Math.acos(Math.min(Math.max(way[1], -1), 1)) / Math.PI;
  return [across, 1 - down];
};

/** The way from the ball's middle that Three's sphere lays at `across` and `up` of its picture. */
const wayAt = (across: number, up: number): readonly [number, number, number] => {
  const turn = across * 2 * Math.PI;
  const tilt = (1 - up) * Math.PI;
  return [-Math.cos(turn) * Math.sin(tilt), Math.cos(tilt), Math.sin(turn) * Math.sin(tilt)];
};

/** The ball's pictures: how many texels across and down, its colour, four bytes a texel, in sRGB, and how its surface faces, four bytes a texel, as a normal map holds it. */
export interface Panels {
  readonly width: number;
  readonly height: number;
  readonly colour: Uint8Array;
  readonly relief: Uint8Array;
}

/** A linear colour as an sRGB byte. */
const toByte = (linear: number) => {
  const clamped = Math.min(Math.max(linear, 0), 1);
  const encoded = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
};

/** The ball's panels, `height` texels down its pictures. */
export const panels = (height: number = HEIGHT): Panels => {
  const width = height * 2;
  const colour = new Uint8Array(width * height * 4);
  const relief = new Uint8Array(width * height * 4);
  const raised = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const way = wayAt((column + 0.5) / width, (row + 0.5) / height);
      let best = -Infinity;
      let next = -Infinity;
      let pentagon = false;
      for (const face of faces) {
        const near =
          (way[0] * face.way[0] + way[1] * face.way[1] + way[2] * face.way[2]) / face.far;
        if (near > best) {
          next = best;
          best = near;
          pentagon = face.pentagon;
        } else if (near > next) {
          next = near;
        }
      }
      // Flat across a panel, dipping into a seam where two panels meet.
      const across = Math.min((best - next) / SEAM, 1);
      const flat = across * across * (3 - 2 * across);
      raised[row * width + column] = flat;
      const shade = (pentagon ? DARK : WHITE) * (SEAMED + (1 - SEAMED) * flat);
      const at = (row * width + column) * 4;
      colour[at] = toByte(shade);
      colour[at + 1] = toByte(shade);
      colour[at + 2] = toByte(shade);
      colour[at + 3] = 255;
    }
  }
  const raisedAt = (row: number, column: number) =>
    raised[Math.min(Math.max(row, 0), height - 1) * width + (((column % width) + width) % width)] ??
    1;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const slopeAcross = (raisedAt(row, column + 1) - raisedAt(row, column - 1)) * DIP;
      // Up its picture, as its rows run, as a normal map's green tilts.
      const slopeUp = (raisedAt(row + 1, column) - raisedAt(row - 1, column)) * DIP;
      const long = Math.hypot(slopeAcross, slopeUp, 1);
      const at = (row * width + column) * 4;
      relief[at] = Math.round(((-slopeAcross / long) * 0.5 + 0.5) * 255);
      relief[at + 1] = Math.round(((-slopeUp / long) * 0.5 + 0.5) * 255);
      relief[at + 2] = Math.round(((1 / long) * 0.5 + 0.5) * 255);
      relief[at + 3] = 255;
    }
  }
  return { width, height, colour, relief };
};

/** `panels`' pictures, as Three's sphere lays them: its colour, read as sRGB, and how its surface faces, as Three's normal map reads it. */
export const picturesOf = (painted: Panels) => {
  const pictureOf = (bytes: Uint8Array, colourSpace: Three.ColorSpace) => {
    const picture = new Three.DataTexture(bytes, painted.width, painted.height, Three.RGBAFormat);
    picture.colorSpace = colourSpace;
    picture.wrapS = Three.RepeatWrapping;
    picture.magFilter = Three.LinearFilter;
    picture.minFilter = Three.LinearMipmapLinearFilter;
    picture.generateMipmaps = true;
    picture.anisotropy = 8;
    picture.needsUpdate = true;
    return picture;
  };
  return {
    map: pictureOf(painted.colour, Three.SRGBColorSpace),
    normalMap: pictureOf(painted.relief, Three.NoColorSpace),
  };
};

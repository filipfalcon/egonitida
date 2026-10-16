import { normalViewGeometry } from 'three/tsl';
import * as Three from 'three/webgpu';

/**
 * The pitch's turf, made as the page starts: a tile of grass ten metres across, mown in two stripes, its blades each a shade of their own, clumped, and in patches, and tilted as they stand; laid over the pitch again and again with no seam, painting its colour and how its surface faces, as a game draws it and a photograph traces it.
 */

/** How many metres a tile of turf covers, each way: two stripes, as a pitch is mown. */
export const TILE = 10;

/** How many texels a tile of turf has, each way, unless told otherwise. */
export const SIZE = 1024;

/** The colour of grass, linear, before its stripes, shades, and clumps. */
export const GRASS = [0.04, 0.15, 0.032] as const;

/** How much lighter and darker the stripes are mown, each its blades leaning toward or away from the eye. */
const STRIPES = 0.12;

/** How much a blade, a clump, and a patch shade the grass, each. */
const BLADE = 0.18;
const CLUMP = 0.14;
const PATCH = 0.08;

/** How far the blades tilt the surface. */
const TILT = 0.35;

/** A tile of turf: how many texels it has each way, its colour, four bytes a texel, in sRGB, and how its surface faces, four bytes a texel, as a normal map holds it. */
export interface Turf {
  readonly size: number;
  readonly colour: Uint8Array;
  readonly relief: Uint8Array;
}

/** A number from 0 to 1 for the whole numbers `x`, `y`, and `seed`, unrelated to any other's. */
const hashed = (x: number, y: number, seed: number) => {
  let state =
    (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) >>> 0;
  state = Math.imul(state ^ (state >>> 13), 1274126177) >>> 0;
  return ((state ^ (state >>> 16)) >>> 0) / 4294967296;
};

/** Noise from -1 to 1 across a tile, `cells` cells each way, smooth between them and meeting itself across the tile's edges. */
const noise = (cells: number, seed: number) => (u: number, v: number) => {
  const x = u * cells;
  const y = v * cells;
  const left = Math.floor(x);
  const low = Math.floor(y);
  const across = x - left;
  const up = y - low;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const at = (cx: number, cy: number) =>
    hashed(((cx % cells) + cells) % cells, ((cy % cells) + cells) % cells, seed) * 2 - 1;
  const bottom = at(left, low) + (at(left + 1, low) - at(left, low)) * smooth(across);
  const top = at(left, low + 1) + (at(left + 1, low + 1) - at(left, low + 1)) * smooth(across);
  return bottom + (top - bottom) * smooth(up);
};

/** A linear colour as an sRGB byte. */
const toByte = (linear: number) => {
  const clamped = Math.min(Math.max(linear, 0), 1);
  const encoded = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
};

/** A tile of turf, `size` texels each way. */
export const turf = (size: number = SIZE): Turf => {
  const clumps = noise(Math.max(size / 16, 1), 2);
  const patches = noise(8, 3);
  const tints = noise(16, 4);
  const colour = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      // Two stripes across the tile, their edges soft over a few centimetres.
      const across = Math.sin(u * 2 * Math.PI);
      const stripe = Math.max(Math.min(across * 12, 1), -1) * STRIPES;
      const blade = hashed(x, y, 1) * 2 - 1;
      const clump = clumps(u, v);
      const shade =
        (1 + stripe) * (1 + blade * BLADE) * (1 + clump * CLUMP) * (1 + patches(u, v) * PATCH);
      // Some blades yellower, some bluer.
      const tint = tints(u, v) * 0.25 + blade * 0.1;
      const at = (y * size + x) * 4;
      colour[at] = toByte(GRASS[0] * shade * (1 + tint));
      colour[at + 1] = toByte(GRASS[1] * shade);
      colour[at + 2] = toByte(GRASS[2] * shade * (1 - tint));
      colour[at + 3] = 255;
      height[y * size + x] = blade * 0.6 + clump;
    }
  }
  const relief = new Uint8Array(size * size * 4);
  const heightAt = (x: number, y: number) =>
    height[(((y % size) + size) % size) * size + (((x % size) + size) % size)] ?? 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const slopeX = (heightAt(x + 1, y) - heightAt(x - 1, y)) * TILT;
      const slopeY = (heightAt(x, y + 1) - heightAt(x, y - 1)) * TILT;
      const long = Math.hypot(slopeX, slopeY, 1);
      const at = (y * size + x) * 4;
      relief[at] = Math.round(((-slopeX / long) * 0.5 + 0.5) * 255);
      relief[at + 1] = Math.round(((-slopeY / long) * 0.5 + 0.5) * 255);
      relief[at + 2] = Math.round(((1 / long) * 0.5 + 0.5) * 255);
      relief[at + 3] = 255;
    }
  }
  return { size, colour, relief };
};

/** `turf`'s pictures, repeated `times` over a surface each way: its colour, read as sRGB, and how its surface faces, as Three's normal map reads it. */
export const picturesOf = (turf: Turf, times: number) => {
  const pictureOf = (bytes: Uint8Array, colourSpace: Three.ColorSpace) => {
    const picture = new Three.DataTexture(bytes, turf.size, turf.size, Three.RGBAFormat);
    picture.colorSpace = colourSpace;
    picture.wrapS = Three.RepeatWrapping;
    picture.wrapT = Three.RepeatWrapping;
    picture.repeat.set(times, times);
    picture.magFilter = Three.LinearFilter;
    picture.minFilter = Three.LinearMipmapLinearFilter;
    picture.generateMipmaps = true;
    picture.anisotropy = 8;
    picture.needsUpdate = true;
    return picture;
  };
  return {
    map: pictureOf(turf.colour, Three.SRGBColorSpace),
    normalMap: pictureOf(turf.relief, Three.NoColorSpace),
  };
};

/** How long and how wide the pitch is, between the outer edges of its lines' middles, in metres, as the Laws of the Game would have an international one. */
export const LENGTH = 105;
export const WIDTH = 68;

/** How wide its lines are painted. */
export const LINE = 0.12;

/** How far round the centre circle is, and the arc at each penalty area, from their middles. */
export const CIRCLE = 9.15;

/** How deep into the pitch and how wide each penalty area and each goal area reach, how far the penalty mark is from the goal line, how round the marks are, and how round each corner arc. */
const PENALTY_DEPTH = 16.5;
const PENALTY_WIDTH = 40.32;
const GOAL_AREA_DEPTH = 5.5;
const GOAL_AREA_WIDTH = 18.32;
const PENALTY_MARK = 11;
const MARK = 0.11;
const CORNER = 1;

/** Whether a point of the pitch, `x` along it and `z` across it from its middle, lies on one of its lines, as `markings` paints them: so what grows there is painted too. */
export const paintedAt = (x: number, z: number): boolean => {
  const half = LINE / 2;
  const halfLength = LENGTH / 2;
  const halfWidth = WIDTH / 2;
  /** On the line from `a` to `b`, as wide as a line, reaching half a line past each end. */
  const onLine = (a: readonly [number, number], b: readonly [number, number]) => {
    const along = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(along[0] ?? 0, along[1] ?? 0) || 1;
    const t = ((x - a[0]) * (along[0] ?? 0) + (z - a[1]) * (along[1] ?? 0)) / long;
    const off = Math.abs(((x - a[0]) * (along[1] ?? 0) - (z - a[1]) * (along[0] ?? 0)) / long);
    return t >= -half && t <= long + half && off <= half;
  };
  /** On the arc about `centre`, `radius` round, between the angles `from` and `to`. */
  const onArc = (centre: readonly [number, number], radius: number, from: number, to: number) => {
    const away = Math.hypot(x - centre[0], z - centre[1]);
    const angle = Math.atan2(z - centre[1], x - centre[0]);
    const within = [angle, angle + 2 * Math.PI, angle - 2 * Math.PI].some(
      (turn) => turn >= from && turn <= to,
    );
    return Math.abs(away - radius) <= half && within;
  };
  const onMark = (centre: readonly [number, number]) =>
    Math.hypot(x - centre[0], z - centre[1]) <= MARK;
  if (
    onLine([-halfLength, -halfWidth], [halfLength, -halfWidth]) ||
    onLine([-halfLength, halfWidth], [halfLength, halfWidth]) ||
    onLine([-halfLength, -halfWidth], [-halfLength, halfWidth]) ||
    onLine([halfLength, -halfWidth], [halfLength, halfWidth]) ||
    onLine([0, -halfWidth], [0, halfWidth]) ||
    onArc([0, 0], CIRCLE, -Math.PI, Math.PI) ||
    onMark([0, 0])
  ) {
    return true;
  }
  return [-1, 1].some((end) => {
    const goalLine = end * halfLength;
    const box = (depth: number, width: number) => {
      const inside = goalLine - end * depth;
      return (
        onLine([goalLine, -width / 2], [inside, -width / 2]) ||
        onLine([goalLine, width / 2], [inside, width / 2]) ||
        onLine([inside, -width / 2], [inside, width / 2])
      );
    };
    const spot = goalLine - end * PENALTY_MARK;
    const reach = Math.acos((PENALTY_DEPTH - PENALTY_MARK) / CIRCLE);
    const toward = end > 0 ? Math.PI : 0;
    return (
      box(PENALTY_DEPTH, PENALTY_WIDTH) ||
      box(GOAL_AREA_DEPTH, GOAL_AREA_WIDTH) ||
      onMark([spot, 0]) ||
      onArc([spot, 0], CIRCLE, toward - reach, toward + reach) ||
      [-1, 1].some((side) => {
        const inward = Math.atan2(-side, -end);
        return onArc(
          [goalLine, side * halfWidth],
          CORNER,
          inward - Math.PI / 4,
          inward + Math.PI / 4,
        );
      })
    );
  });
};

/** How high above the turf its lines are painted, so the turf never shows through them. */
const PAINT = 0.003;

/** What the pitch's lines are named, as one mesh. */
export const LINES = 'PitchLines';

/** The colour of the lines' paint, linear, and how rough it is. */
const PAINTED = 0.8;

/** How many straight pieces a whole circle is drawn in. */
const ROUND = 128;

/** The pitch's lines, as one mesh lying on the turf about its middle, the halfway line across x = 0: touch lines, goal lines, the halfway line, the centre circle and mark, each penalty area, goal area, mark, and arc, and each corner arc. */
export const markings = (): Three.Group => {
  const positions: Array<number> = [];
  /** A quad of paint from `a` to `b`, along it and as wide as a line, `a` and `b` on the turf as x and z. */
  const quad = (a: readonly [number, number], b: readonly [number, number], width = LINE) => {
    const along = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(along[0] ?? 0, along[1] ?? 0) || 1;
    const side = [(-(along[1] ?? 0) / long) * (width / 2), ((along[0] ?? 0) / long) * (width / 2)];
    const corner = (point: readonly [number, number], sign: number) => [
      point[0] + (side[0] ?? 0) * sign,
      PAINT,
      point[1] + (side[1] ?? 0) * sign,
    ];
    const [p0, p1, p2, p3] = [corner(a, -1), corner(b, -1), corner(b, 1), corner(a, 1)];
    // Facing up, wound as Three faces a triangle toward its front.
    positions.push(...p0, ...p3, ...p1, ...p1, ...p3, ...p2);
  };
  /** A line from `a` to `b`, reaching half a line past each end, so corners meet square. */
  const line = (a: readonly [number, number], b: readonly [number, number]) => {
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const out = [((b[0] - a[0]) / long) * (LINE / 2), ((b[1] - a[1]) / long) * (LINE / 2)];
    quad(
      [a[0] - (out[0] ?? 0), a[1] - (out[1] ?? 0)],
      [b[0] + (out[0] ?? 0), b[1] + (out[1] ?? 0)],
    );
  };
  /** An arc about `centre`, `radius` round, from the angle `from` to `to`, in radians from +x toward +z. */
  const arc = (centre: readonly [number, number], radius: number, from: number, to: number) => {
    const pieces = Math.max(Math.ceil((Math.abs(to - from) / (2 * Math.PI)) * ROUND), 4);
    for (let piece = 0; piece < pieces; piece++) {
      const start = from + ((to - from) * piece) / pieces;
      const end = from + ((to - from) * (piece + 1)) / pieces;
      quad(
        [centre[0] + radius * Math.cos(start), centre[1] + radius * Math.sin(start)],
        [centre[0] + radius * Math.cos(end), centre[1] + radius * Math.sin(end)],
      );
    }
  };
  /** A mark: a disc `MARK` round about `centre`, as a ring of paint as wide as it is round. */
  const mark = (centre: readonly [number, number]) => {
    for (let piece = 0; piece < 32; piece++) {
      const start = (piece / 32) * 2 * Math.PI;
      const end = ((piece + 1) / 32) * 2 * Math.PI;
      positions.push(
        centre[0],
        PAINT,
        centre[1],
        centre[0] + MARK * Math.cos(end),
        PAINT,
        centre[1] + MARK * Math.sin(end),
        centre[0] + MARK * Math.cos(start),
        PAINT,
        centre[1] + MARK * Math.sin(start),
      );
    }
  };
  const halfLength = LENGTH / 2;
  const halfWidth = WIDTH / 2;
  // The pitch's edges, and the halfway line.
  line([-halfLength, -halfWidth], [halfLength, -halfWidth]);
  line([-halfLength, halfWidth], [halfLength, halfWidth]);
  line([-halfLength, -halfWidth], [-halfLength, halfWidth]);
  line([halfLength, -halfWidth], [halfLength, halfWidth]);
  line([0, -halfWidth], [0, halfWidth]);
  arc([0, 0], CIRCLE, 0, 2 * Math.PI);
  mark([0, 0]);
  for (const end of [-1, 1]) {
    const goalLine = end * halfLength;
    // Each penalty area, goal area, and mark, and the arc beyond the penalty area.
    const box = (depth: number, width: number) => {
      const inside = goalLine - end * depth;
      line([goalLine, -width / 2], [inside, -width / 2]);
      line([goalLine, width / 2], [inside, width / 2]);
      line([inside, -width / 2], [inside, width / 2]);
    };
    box(PENALTY_DEPTH, PENALTY_WIDTH);
    box(GOAL_AREA_DEPTH, GOAL_AREA_WIDTH);
    const spot = goalLine - end * PENALTY_MARK;
    mark([spot, 0]);
    const reach = Math.acos((PENALTY_DEPTH - PENALTY_MARK) / CIRCLE);
    const toward = end > 0 ? Math.PI : 0;
    arc([spot, 0], CIRCLE, toward - reach, toward + reach);
    // The corner arcs, a quarter each, into the pitch.
    for (const side of [-1, 1]) {
      const inward = Math.atan2(-side, -end);
      arc([goalLine, side * halfWidth], CORNER, inward - Math.PI / 4, inward + Math.PI / 4);
    }
  }
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute(positions, 3));
  geometry.setAttribute(
    'normal',
    new Three.Float32BufferAttribute(
      Array.from({ length: positions.length / 3 }, () => [0, 1, 0]).flat(),
      3,
    ),
  );
  const lines = new Three.Mesh(
    geometry,
    new Three.MeshStandardNodeMaterial({
      color: new Three.Color().setRGB(PAINTED, PAINTED, PAINTED),
      roughness: 0.9,
    }),
  );
  lines.name = LINES;
  lines.receiveShadow = true;
  return new Three.Group().add(lines);
};

/** How wide apart within, and how high beneath its bar, each goal stands, and how thick its posts and bar are. */
export const GOAL_WIDTH = 7.32;
export const GOAL_HEIGHT = 2.44;
export const POST = 0.12;

/** A goal on each goal line, its two posts and its bar, painted white. */
export const goals = (): Three.Group => {
  const painted = new Three.MeshStandardNodeMaterial({
    color: new Three.Color().setRGB(PAINTED, PAINTED, PAINTED),
    roughness: 0.4,
  });
  const group = new Three.Group();
  for (const end of [-1, 1]) {
    const x = (end * LENGTH) / 2;
    for (const side of [-1, 1]) {
      const post = new Three.Mesh(
        new Three.CylinderGeometry(POST / 2, POST / 2, GOAL_HEIGHT + POST, 24),
        painted,
      );
      post.position.set(x, (GOAL_HEIGHT + POST) / 2, side * (GOAL_WIDTH / 2 + POST / 2));
      group.add(post);
    }
    const bar = new Three.Mesh(
      new Three.CylinderGeometry(POST / 2, POST / 2, GOAL_WIDTH + 2 * POST, 24),
      painted,
    );
    bar.rotation.x = Math.PI / 2;
    bar.position.set(x, GOAL_HEIGHT + POST / 2, 0);
    group.add(bar);
  }
  group.traverse((part) => {
    part.castShadow = true;
    part.receiveShadow = true;
  });
  return group;
};

/** How many metres the pitch's turf reaches each way, to the horizon. */
export const PITCH = 2000;

/** How many metres across the square of grass blades about the middle is, and how tall its tallest blade. */
export const BLADES = 6;
export const TALLEST = 0.03;

/** How much of the square, from its middle out, keeps its blades their full height, before they shorten to nothing at its edge. */
const FULL = 0.6;

/** How wide a blade is at its root, and how far below the turf it starts, so no gap shows beneath it. */
const ROOT = 0.004;
const SUNK = 0.002;

/** Blades as they are grown: where each corner stands, which way it faces, and where the pitch lays its picture beneath it. */
interface Grown {
  readonly positions: Array<number>;
  readonly normals: Array<number>;
  readonly places: Array<number>;
}

/** No blades grown yet. */
const grownOf = (): Grown => ({ positions: [], normals: [], places: [] });

/** What the blades growing on the turf, and those growing on its lines, are named. */
export const GREEN_BLADES = 'GreenBlades';
export const PAINTED_BLADES = 'PaintedBlades';

/**
 * Grass blades in a square `BLADES` across about the middle, where she plays, `perSquareMetre` of them in every square metre: each a thin leaf from its root to its tip, leaning as it grows, shortening toward the square's edge to nothing; those growing on the turf painted by `map`, the turf's picture, where the pitch lays it beneath each blade, so a blade is the colour of the turf it grows from, its stripes and all; those growing on a line painted as the line is, white.
 */
export const blades = (map: Three.Texture, perSquareMetre = 2500): Three.Group => {
  const count = Math.round(BLADES * BLADES * perSquareMetre);
  const green = grownOf();
  const painted = grownOf();
  for (let blade = 0; blade < count; blade++) {
    const x = (hashed(blade, 0, 11) - 0.5) * BLADES;
    const z = (hashed(blade, 1, 11) - 0.5) * BLADES;
    const out = Math.max(Math.abs(x), Math.abs(z)) / (BLADES / 2);
    const fading = Math.min(Math.max((1 - out) / (1 - FULL), 0), 1);
    const height =
      TALLEST * (0.55 + 0.45 * hashed(blade, 2, 11)) * fading * fading * (3 - 2 * fading);
    const facing = hashed(blade, 3, 11) * 2 * Math.PI;
    const lean = height * (0.25 + 0.4 * hashed(blade, 4, 11));
    const leaning = hashed(blade, 5, 11) * 2 * Math.PI;
    const across = [Math.cos(facing) * (ROOT / 2), Math.sin(facing) * (ROOT / 2)];
    const tip = [x + Math.cos(leaning) * lean, height, z + Math.sin(leaning) * lean];
    const into = paintedAt(x, z) ? painted : green;
    into.positions.push(
      x - (across[0] ?? 0),
      -SUNK,
      z - (across[1] ?? 0),
      x + (across[0] ?? 0),
      -SUNK,
      z + (across[1] ?? 0),
      tip[0] ?? x,
      tip[1] ?? 0,
      tip[2] ?? z,
    );
    // Lit mostly as the turf is, facing up, a little as the leaf faces, so a lawn of them shades as grass does.
    const side = [-(across[1] ?? 0), across[0] ?? 0];
    const sideLong = Math.hypot(side[0] ?? 0, side[1] ?? 0) || 1;
    for (let corner = 0; corner < 3; corner++) {
      into.normals.push(((side[0] ?? 0) / sideLong) * 0.4, 0.92, ((side[1] ?? 0) / sideLong) * 0.4);
      // Where the pitch lays its picture beneath the blade's root.
      into.places.push((x + PITCH / 2) / PITCH, (PITCH / 2 - z) / PITCH);
    }
  }
  const meshOf = (grown: Grown, material: Three.Material, name: string) => {
    const geometry = new Three.BufferGeometry();
    geometry.setAttribute('position', new Three.Float32BufferAttribute(grown.positions, 3));
    geometry.setAttribute('normal', new Three.Float32BufferAttribute(grown.normals, 3));
    geometry.setAttribute('uv', new Three.Float32BufferAttribute(grown.places, 2));
    const mesh = new Three.Mesh(geometry, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    return mesh;
  };
  // Seen from either side, a blade is lit as the turf it stands in, by the way its corners face: Three would turn that way round on its far side, leaving half the blades dark.
  const bladeOf = (material: Three.MeshStandardNodeMaterial) => {
    material.side = Three.DoubleSide;
    material.normalNode = normalViewGeometry;
    return material;
  };
  return new Three.Group().add(
    meshOf(green, bladeOf(new Three.MeshStandardNodeMaterial({ map, roughness: 1 })), GREEN_BLADES),
    meshOf(
      painted,
      bladeOf(
        new Three.MeshStandardNodeMaterial({
          color: new Three.Color().setRGB(PAINTED, PAINTED, PAINTED),
          roughness: 0.9,
        }),
      ),
      PAINTED_BLADES,
    ),
  );
};

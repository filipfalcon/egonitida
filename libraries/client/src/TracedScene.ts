import { Option } from 'effect';
import * as Three from 'three/webgpu';
import * as Bvh from '#src/Bvh.ts';
import * as Hairing from '#src/Hairing.ts';
import type * as Clearcoat from '#src/Clearcoat.ts';
import type * as Sheen from '#src/Sheen.ts';
import * as SkinShading from '#src/SkinShading.ts';

/**
 * A scene as rays are traced through it, in two levels, as ray-tracing hardware holds one: each shape's triangles in a hierarchy of its own, built once and kept while the shape stays as it is, and a hierarchy over the placed shapes, built anew each frame from where they stand now, so what moves costs only the small one. Everything lies flat in arrays of four numbers at a time, as a shader reads them, each hierarchy threaded for a walk with no stack, and `trace` walks them here just as the shader does, so what the shader finds can be told against it.
 */

/** How many numbers each triangle, or each link of a strand, takes: a triangle's three corners, four numbers each, the fourth nothing; a link's start, four numbers, the fourth a whole, which tells it from a triangle; its end, four numbers, the fourth how far about the line between them it reaches; and four more of nothing. */
export const TRIANGLE = 12;

/** How many numbers each placed shape takes: the three rows of what turns the scene into its own space, its colour and its hierarchy's root, the light it gives off and whether it casts a shadow, 1 or 0; what it is made of, a surface 0, hair 1, matte 2, skin 3, or clear 4, how rough it is, how metal a surface is or how rough hair is about itself, and how it bends light, or for skin how far red and green go under it; and, for hair, how much light it takes in, red, green, and blue, and how far its cuticle tilts, or, for a surface or something matte, whether a picture paints it, 1 or 0, and which of the scene's pictures; and, for a surface, whether a finish paints how rough it is, 1, how metal, 2, both, 3, or neither, 0, and which of the scene's finishes; and, for a surface or something matte, whether a relief tilts it, 1 or 0, which of the scene's finishes it is, and how far it tilts it across and down its picture; and whether a picture paints the light it gives off, 1 or 0, which of the scene's pictures, how far blue goes under skin, and a number of nothing; and the sheen over it, as `Sheen` has it, its colour, nothing where it has none, and how rough it is; and the clear coat over it, as `Clearcoat` has it, how much, none where it has none, and how rough; whether its sheen is tinted as it is painted, 1 or 0; and how its picture cuts it away, as `Cut` has it: the least its picture's alpha must be for it to be there where it is masked, minus its opacity where it is blended, and nothing where it is never cut. */
export const PLACED = 44;

/** What a placed shape is made of, as light meets it: a surface, as rough and as metal as it is, from nothing to a whole, shining as Three's standard material does; matte, with no shine at all, as Lambert has it; clear, as a cornea or a pane is, shining as a surface not metal does, as rough as it is, and letting the rest through, as much as its colour, which for what is see-through is how see-through it is, its bending of light as `ior` says; skin, shining as a surface not metal does and letting in the rest, which goes on under it as far as `radius` says, red, green, and blue, as `Subsurface` walks it; or hair, taking light in as `absorption` says for every strand's width it goes through, as rough along it and about it as it is, its cuticle tilted as far as `tilt` says, in radians, bending light as `ior` says. */
export type Material =
  | { readonly _tag: 'Surface'; readonly roughness: number; readonly metalness: number }
  | { readonly _tag: 'Matte' }
  | { readonly _tag: 'Clear'; readonly roughness: number; readonly ior: number }
  | {
      readonly _tag: 'Skin';
      readonly roughness: number;
      readonly radius: readonly [number, number, number];
    }
  | {
      readonly _tag: 'Hair';
      readonly absorption: readonly [number, number, number];
      readonly roughness: number;
      readonly radialRoughness: number;
      readonly tilt: number;
      readonly ior: number;
    };

/** Matte, with no shine, as what says nothing of how rough it is is taken to be. */
export const matte: Material = { _tag: 'Matte' };

/** A shape rays meet, in its own space, with its hierarchy: of triangles, such as a body's skin, or of strands, such as its hair. */
export type Shape = Triangles | Strands;

/** How many numbers what each triangle's corners say takes, beside it: which way each corner faces, three numbers each, where each lies in its picture, two numbers each, and whether they say it, a whole, or nothing. */
export const CORNERS = 16;

/** What a triangle's corners say: which way each faces, three numbers a corner, and where each lies in the shape's picture, two numbers a corner. */
export interface Corners {
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
}

/** A shape of triangles: three corners of three numbers each a triangle, and what their corners say, if anything. */
export interface Triangles {
  readonly _tag: 'Triangles';
  readonly positions: Float32Array;
  readonly corners: Option.Option<Corners>;
  readonly hierarchy: Bvh.Hierarchy;
}

/** A shape of strands, as round as they are wide, as each link of them lies: where it starts, where it ends, and how far about that line it reaches, seven numbers a link. */
export interface Strands {
  readonly _tag: 'Strands';
  readonly segments: Float32Array;
  readonly hierarchy: Bvh.Hierarchy;
}

/** How many triangles, or links of strands, `shape` holds. */
export const countOf = (shape: Shape): number =>
  shape._tag === 'Triangles' ? shape.positions.length / 9 : shape.segments.length / 7;

/** A shape's triangles, three corners of three numbers each a triangle, in its own space, and what their corners say, if anything, with their hierarchy built over them. */
export const shapeOf = (positions: Float32Array, corners?: Corners): Triangles => ({
  _tag: 'Triangles',
  positions,
  corners: Option.fromNullishOr(corners),
  hierarchy: Bvh.build(Bvh.trianglesBoxes(positions), positions.length / 9),
});

/** Moves a shape's triangles to `positions`, what their corners say now `corners`, if anything, its hierarchy refitted rather than built anew: for a shape whose triangles moved but stay together, such as a body bent by its bones. */
export const moved = (shape: Triangles, positions: Float32Array, corners?: Corners): Triangles => {
  const hierarchy = { nodes: shape.hierarchy.nodes.slice(), order: shape.hierarchy.order };
  Bvh.refit(hierarchy, Bvh.trianglesBoxes(positions));
  return { _tag: 'Triangles', positions, corners: Option.fromNullishOr(corners), hierarchy };
};

/** Strands through `points`, three numbers a point, `points` of them each, as wide at each point as `widths` says, in their own space, each link from a point to the next as wide as the two ends are on average, with their hierarchy built over them. */
export const strandsOf = (
  points: Float32Array,
  widths: Float32Array,
  perStrand: number,
): Strands => {
  const count = points.length / 3;
  const links: Array<number> = [];
  for (let point = 0; point < count; point += 1) {
    if (point % perStrand === perStrand - 1) {
      continue;
    }
    links.push(
      points[point * 3] ?? 0,
      points[point * 3 + 1] ?? 0,
      points[point * 3 + 2] ?? 0,
      points[point * 3 + 3] ?? 0,
      points[point * 3 + 4] ?? 0,
      points[point * 3 + 5] ?? 0,
      ((widths[point] ?? 0) + (widths[point + 1] ?? 0)) / 4,
    );
  }
  const segments = new Float32Array(links);
  return {
    _tag: 'Strands',
    segments,
    hierarchy: Bvh.build(Bvh.segmentsBoxes(segments), segments.length / 7),
  };
};

/** A shape placed in the scene: which shape, where, by its matrix from its own space into the scene's, its colour and the light it gives off, in linear colours, whether it casts a shadow, what it is made of, `matte` unless said, which of the scene's pictures paints its colour, if any, as its corners say where they lie in it, and which of its finishes paints how rough and how metal it is, if any, which of its pictures paints the light it gives off, times that light, if any, and, for a shape posed elsewhere than it is laid, such as on the graphics device, a box in its own space that holds it however it is posed now. */
export interface Placed {
  readonly shape: number;
  readonly matrix: Three.Matrix4;
  readonly colour: readonly [number, number, number];
  readonly emissive: readonly [number, number, number];
  readonly casts: boolean;
  readonly material?: Material;
  readonly picture?: number;
  readonly finish?: Finish;
  readonly relief?: Relief;
  readonly glow?: number;
  readonly sheen?: Sheen.Layer;
  /** Whether its sheen is tinted as it is painted, its colour then a share of the surface's own where a ray meets it. */
  readonly sheenPainted?: boolean;
  readonly coat?: Clearcoat.Coat;
  /** How its picture cuts it away, as alpha does, if it does. */
  readonly cut?: Cut;
  readonly bounds?: Bvh.Box;
}

/** How a picture cuts a surface away, as Three's alpha does: masked, there only where its picture's alpha is at least `cutoff`, as an alpha test cuts a hair card; or blended, there as often as its picture's alpha times its `opacity`, as eyelashes drawn over a face are, which a ray takes as a chance, as hashed alpha does. */
export type Cut =
  | { readonly _tag: 'Masked'; readonly cutoff: number }
  | { readonly _tag: 'Blended'; readonly opacity: number };

/** What a trace is told of a scene's pictures, so it passes through what they cut away: how opaque the picture painting the placed shape `placed` is at `uv`, a whole where none paints it, and a chance, a number from nothing to a whole, fresh each time it is asked, for what is blended. */
export interface Cutting {
  readonly alphaAt: (placed: number, uv: readonly [number, number]) => number;
  readonly chance: () => number;
}

/** What `cut`, as `flatten` lays it flat at its last number, makes of a surface whose picture is `alpha` opaque where a ray meets it, `chance` a fresh chance: whether the ray meets it there. */
export const stands = (cut: number, alpha: number, chance: () => number): boolean =>
  cut > 0 ? alpha >= cut : cut < 0 ? chance() < alpha * -cut : true;

/** Which of a scene's finishes tilts a surface as a relief, as a normal map does, and how far, across its picture and down it, as Three's `normalScale` says. */
export interface Relief {
  readonly picture: number;
  readonly scale: readonly [number, number];
}

/** Which of a scene's finishes paints a surface, and what of it: how rough it is, times the finish's green, and how metal, times its blue, as Three's standard material reads them. */
export interface Finish {
  readonly picture: number;
  readonly roughness: boolean;
  readonly metalness: boolean;
}

/** The scene laid flat: every shape's hierarchy one after another, their triangles in the order their leaves name them and what their corners say beside them, the placed shapes in the order the top hierarchy's leaves name them, and that hierarchy; the pictures that paint their colours, and the finishes that paint how rough and how metal they are, which are not colours. */
export interface Flat {
  readonly shapeNodes: Float32Array;
  readonly triangles: Float32Array;
  readonly corners: Float32Array;
  readonly placed: Float32Array;
  readonly placedNodes: Float32Array;
  readonly placedCount: number;
  readonly pictures: ReadonlyArray<Three.Texture>;
  readonly finishes: ReadonlyArray<Three.Texture>;
  readonly posed: ReadonlyArray<PosedOnDevice>;
}

/** A mesh laid at rest, for the graphics device to pose as its bones and morphs bend it: which mesh, where its triangles start among all of them, where its hierarchy's nodes start and how many it has, and which of its triangles each of its laid triangles is, in the order they lie. */
export interface PosedOnDevice {
  readonly mesh: Three.Mesh;
  readonly firstTriangle: number;
  readonly firstNode: number;
  readonly nodes: number;
  readonly order: Uint32Array;
}

/** Lays `shapes` flat, their nodes naming where their children and triangles lie among all of them. */
export const flattenShapes = (
  shapes: ReadonlyArray<Shape>,
): {
  readonly shapeNodes: Float32Array;
  readonly triangles: Float32Array;
  readonly corners: Float32Array;
  readonly roots: ReadonlyArray<number>;
  readonly firstTriangles: ReadonlyArray<number>;
} => {
  const threads = shapes.map(({ hierarchy }) => Bvh.threaded(hierarchy));
  const nodeCount = threads.reduce((sum, thread) => sum + thread.length, 0);
  const triangleCount = shapes.reduce((sum, shape) => sum + countOf(shape), 0);
  const shapeNodes = new Float32Array(nodeCount);
  const triangles = new Float32Array(triangleCount * TRIANGLE);
  const corners = new Float32Array(triangleCount * CORNERS);
  const roots: Array<number> = [];
  const firstTriangles: Array<number> = [];
  let nodeAt = 0;
  let triangleAt = 0;
  shapes.forEach((shape, index) => {
    const { hierarchy } = shape;
    const thread = threads[index] ?? new Float32Array(0);
    const firstNode = nodeAt / Bvh.THREADED;
    roots.push(firstNode);
    firstTriangles.push(triangleAt);
    shapeNodes.set(thread, nodeAt);
    for (let node = 0; node < thread.length / Bvh.THREADED; node += 1) {
      const at = nodeAt + node * Bvh.THREADED;
      const after = shapeNodes[at + 3] ?? -1;
      // The node after the last of a shape's stays -1: the walk through that shape ends there.
      shapeNodes[at + 3] = after === -1 ? -1 : after + firstNode;
      shapeNodes[at + 8] = (shapeNodes[at + 8] ?? 0) + triangleAt;
    }
    for (let at = 0; at < hierarchy.order.length; at += 1) {
      const item = hierarchy.order[at] ?? 0;
      const base = (triangleAt + at) * TRIANGLE;
      if (shape._tag === 'Strands') {
        for (let axis = 0; axis < 3; axis += 1) {
          triangles[base + axis] = shape.segments[item * 7 + axis] ?? 0;
          triangles[base + 4 + axis] = shape.segments[item * 7 + 3 + axis] ?? 0;
        }
        triangles[base + 3] = 1;
        triangles[base + 7] = shape.segments[item * 7 + 6] ?? 0;
        continue;
      }
      for (let corner = 0; corner < 3; corner += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          triangles[base + corner * 4 + axis] = shape.positions[item * 9 + corner * 3 + axis] ?? 0;
        }
      }
      if (Option.isSome(shape.corners)) {
        const { normals, uvs } = shape.corners.value;
        const said = (triangleAt + at) * CORNERS;
        for (let corner = 0; corner < 3; corner += 1) {
          for (let axis = 0; axis < 3; axis += 1) {
            corners[said + corner * 4 + axis] = normals[item * 9 + corner * 3 + axis] ?? 0;
          }
        }
        // The six numbers of where the corners lie in the picture, in the fourth of each corner's facing and the last group.
        corners[said + 3] = uvs[item * 6] ?? 0;
        corners[said + 7] = uvs[item * 6 + 1] ?? 0;
        corners[said + 11] = uvs[item * 6 + 2] ?? 0;
        corners[said + 12] = uvs[item * 6 + 3] ?? 0;
        corners[said + 13] = uvs[item * 6 + 4] ?? 0;
        corners[said + 14] = uvs[item * 6 + 5] ?? 0;
        corners[said + 15] = 1;
      }
    }
    nodeAt += thread.length;
    triangleAt += hierarchy.order.length;
  });
  return { shapeNodes, triangles, corners, roots, firstTriangles };
};

const corner = new Three.Vector3();
const inverse = new Three.Matrix4();

/** The box in the scene that holds `box`, a box in a shape's own space, placed by `matrix`. */
const placedBox = (box: Bvh.Box, matrix: Three.Matrix4) => {
  const least = [Infinity, Infinity, Infinity];
  const greatest = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < 8; index += 1) {
    corner
      .set(
        index & 1 ? box.max[0] : box.min[0],
        index & 2 ? box.max[1] : box.min[1],
        index & 4 ? box.max[2] : box.min[2],
      )
      .applyMatrix4(matrix);
    least[0] = Math.min(least[0] ?? 0, corner.x);
    least[1] = Math.min(least[1] ?? 0, corner.y);
    least[2] = Math.min(least[2] ?? 0, corner.z);
    greatest[0] = Math.max(greatest[0] ?? 0, corner.x);
    greatest[1] = Math.max(greatest[1] ?? 0, corner.y);
    greatest[2] = Math.max(greatest[2] ?? 0, corner.z);
  }
  return [...least, ...greatest];
};

/** The numbers of the relief tilting `one`, nothing where none does. */
const reliefOf = (one: Placed) =>
  one.relief === undefined ? [0, 0, 0, 0] : [1, one.relief.picture, ...one.relief.scale];

/** Lays the shapes placed as `placed` flat, over `shapes` laid flat already: the hierarchy over them built anew, from where they stand now. A shape with no triangles is left out, as no ray meets it. */
export const flattenPlaced = (
  shapes: ReadonlyArray<Shape>,
  roots: ReadonlyArray<number>,
  placed: ReadonlyArray<Placed>,
): {
  readonly placed: Float32Array;
  readonly placedNodes: Float32Array;
  readonly count: number;
} => {
  const kept = placed.filter(({ shape }) => {
    const one = shapes[shape];
    return one !== undefined && countOf(one) > 0;
  });
  const boxes = new Float32Array(
    kept.flatMap(({ shape, matrix, bounds }) => {
      const hierarchy = shapes[shape]?.hierarchy;
      return hierarchy === undefined
        ? [0, 0, 0, 0, 0, 0]
        : placedBox(bounds ?? Bvh.boxOf(hierarchy), matrix);
    }),
  );
  const hierarchy = Bvh.build(boxes, kept.length);
  const flat = new Float32Array(kept.length * PLACED);
  hierarchy.order.forEach((index, at) => {
    const one = kept[index];
    if (one === undefined) {
      return;
    }
    inverse.copy(one.matrix).invert();
    const e = inverse.elements;
    const base = at * PLACED;
    // The rows of the inverse, as a shader multiplies a point by them: Three keeps its matrices by columns.
    flat.set([e[0] ?? 0, e[4] ?? 0, e[8] ?? 0, e[12] ?? 0], base);
    flat.set([e[1] ?? 0, e[5] ?? 0, e[9] ?? 0, e[13] ?? 0], base + 4);
    flat.set([e[2] ?? 0, e[6] ?? 0, e[10] ?? 0, e[14] ?? 0], base + 8);
    flat.set([...one.colour, roots[one.shape] ?? 0], base + 12);
    flat.set([...one.emissive, one.casts ? 1 : 0], base + 16);
    flat.set(one.glow === undefined ? [0, 0, 0, 0] : [1, one.glow, 0, 0], base + 32);
    flat.set(
      one.sheen === undefined ? [0, 0, 0, 0] : [...one.sheen.colour, one.sheen.roughness],
      base + 36,
    );
    flat.set(
      [
        one.coat?.strength ?? 0,
        one.coat?.roughness ?? 0,
        one.sheenPainted === true ? 1 : 0,
        one.cut === undefined ? 0 : one.cut._tag === 'Masked' ? one.cut.cutoff : -one.cut.opacity,
      ],
      base + 40,
    );
    const material = one.material ?? matte;
    const painted = one.picture === undefined ? [0, 0] : [1, one.picture];
    if (material._tag === 'Surface') {
      const finish =
        one.finish === undefined
          ? [0, 0]
          : [(one.finish.roughness ? 1 : 0) + (one.finish.metalness ? 2 : 0), one.finish.picture];
      flat.set([0, material.roughness, material.metalness, 0, ...painted, ...finish], base + 20);
      flat.set(reliefOf(one), base + 28);
    } else if (material._tag === 'Matte') {
      flat.set([2, 1, 0, 0, ...painted, 0, 0], base + 20);
      flat.set(reliefOf(one), base + 28);
    } else if (material._tag === 'Clear') {
      flat.set([4, material.roughness, 0, material.ior, 0, 0, 0, 0], base + 20);
    } else if (material._tag === 'Skin') {
      const finish =
        one.finish === undefined ? [0, 0] : [one.finish.roughness ? 1 : 0, one.finish.picture];
      flat.set(
        [3, material.roughness, material.radius[0], material.radius[1], ...painted, ...finish],
        base + 20,
      );
      flat.set(reliefOf(one), base + 28);
      // How far blue goes under it, where what glows keeps two numbers of nothing.
      flat[base + 34] = material.radius[2];
    } else {
      flat.set(
        [
          1,
          material.roughness,
          material.radialRoughness,
          material.ior,
          ...material.absorption,
          material.tilt,
        ],
        base + 20,
      );
    }
  });
  return { placed: flat, placedNodes: Bvh.threaded(hierarchy), count: kept.length };
};

/** `shapes` placed as `placed`, painted by `pictures` and `finishes`, laid flat. */
export const flatten = (
  shapes: ReadonlyArray<Shape>,
  placed: ReadonlyArray<Placed>,
  pictures: ReadonlyArray<Three.Texture> = [],
  finishes: ReadonlyArray<Three.Texture> = [],
): Flat => {
  const { shapeNodes, triangles, corners, roots } = flattenShapes(shapes);
  const top = flattenPlaced(shapes, roots, placed);
  return {
    shapeNodes,
    triangles,
    corners,
    placed: top.placed,
    placedNodes: top.placedNodes,
    placedCount: top.count,
    pictures,
    finishes,
    posed: [],
  };
};

/** How near a ray's start a triangle must be passed to count, unless told otherwise: nearer, it is the surface the ray left. */
export const NEAREST = 1e-4;

/** Whether the ray from `origin` going `invert`'s inverse meets the box of node `node` of `nodes`, threaded, before `far`. */
const entered = (
  nodes: Float32Array,
  node: number,
  origin: readonly [number, number, number],
  invert: readonly [number, number, number],
  far: number,
) => {
  const at = node * Bvh.THREADED;
  let near = 0;
  let farthest = far;
  for (let axis = 0; axis < 3; axis += 1) {
    const from = origin[axis] ?? 0;
    const by = invert[axis] ?? 0;
    const low = ((nodes[at + axis] ?? 0) - from) * by;
    const high = ((nodes[at + 4 + axis] ?? 0) - from) * by;
    near = Math.max(near, Math.min(low, high));
    farthest = Math.min(farthest, Math.max(low, high));
  }
  return near <= farthest;
};

/** The inverse of `part`, a part of nothing taken as the least there is, so a box's sides a ray runs along are never crossed. */
const inverseOf = (part: number) =>
  1 / (Math.abs(part) < 1e-12 ? (part < 0 ? -1e-12 : 1e-12) : part);

/** The inverse of each part of `direction`. */
const inverted = (
  direction: readonly [number, number, number],
): readonly [number, number, number] => [
  inverseOf(direction[0]),
  inverseOf(direction[1]),
  inverseOf(direction[2]),
];

/** How far along the ray from `origin` going `direction`, as long as `direction` is, it meets the link of a strand starting at `at` of `triangles`, a capsule about the line from its start to its end, if it does: by Quílez's test, its round ends as spheres. */
const meetsLink = (
  triangles: Float32Array,
  at: number,
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
) => {
  const long = Math.hypot(direction[0], direction[1], direction[2]);
  if (long === 0) {
    return Infinity;
  }
  const way = [direction[0] / long, direction[1] / long, direction[2] / long];
  const a = [triangles[at] ?? 0, triangles[at + 1] ?? 0, triangles[at + 2] ?? 0];
  const b = [triangles[at + 4] ?? 0, triangles[at + 5] ?? 0, triangles[at + 6] ?? 0];
  const radius = triangles[at + 7] ?? 0;
  const dot = (u: ReadonlyArray<number>, v: ReadonlyArray<number>) =>
    (u[0] ?? 0) * (v[0] ?? 0) + (u[1] ?? 0) * (v[1] ?? 0) + (u[2] ?? 0) * (v[2] ?? 0);
  const ba = [0, 1, 2].map((axis) => (b[axis] ?? 0) - (a[axis] ?? 0));
  // Worked out from where the ray passes the link's middle, as the shader works it out, where a hair's width squared would be lost against the squares of metres it lies away.
  const passing = dot(
    [0, 1, 2].map((axis) => ((a[axis] ?? 0) + (b[axis] ?? 0)) / 2 - (origin[axis] ?? 0)),
    way,
  );
  const near = [0, 1, 2].map((axis) => (origin[axis] ?? 0) + (way[axis] ?? 0) * passing);
  const oa = [0, 1, 2].map((axis) => (near[axis] ?? 0) - (a[axis] ?? 0));
  const baba = dot(ba, ba);
  const bard = dot(ba, way);
  const baoa = dot(ba, oa);
  const rdoa = dot(way, oa);
  const oaoa = dot(oa, oa);
  const sideA = baba - bard * bard;
  const sideB = baba * rdoa - baoa * bard;
  const sideC = baba * oaoa - baoa * baoa - radius * radius * baba;
  const side = sideB * sideB - sideA * sideC;
  // Along its side, where the ray is not along the line itself; past either end, the nearer of its round ends.
  const alongSide = (() => {
    if (sideA <= 1e-12 || side < 0) {
      return Infinity;
    }
    const t = (-sideB - Math.sqrt(side)) / sideA;
    const along = baoa + t * bard;
    return along > 0 && along < baba ? t : Infinity;
  })();
  const roundEnd = (end: ReadonlyArray<number>) => {
    const from = [0, 1, 2].map((axis) => (near[axis] ?? 0) - (end[axis] ?? 0));
    const endB = dot(way, from);
    const round = endB * endB - (dot(from, from) - radius * radius);
    return round > 0 ? -endB - Math.sqrt(round) : Infinity;
  };
  const found = Math.min(alongSide, roundEnd(a), roundEnd(b)) + passing;
  const distance = found / long;
  return distance > 0 ? distance : Infinity;
};

/** How far along the ray from `origin` going `direction` it meets the triangle at `triangle` of `triangles`, if it does: by Möller and Trumbore's test. */
const meets = (
  triangles: Float32Array,
  triangle: number,
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
) => {
  const at = triangle * TRIANGLE;
  if ((triangles[at + 3] ?? 0) === 1) {
    return meetsLink(triangles, at, origin, direction);
  }
  const a = [triangles[at] ?? 0, triangles[at + 1] ?? 0, triangles[at + 2] ?? 0];
  const e1 = [0, 1, 2].map((axis) => (triangles[at + 4 + axis] ?? 0) - (a[axis] ?? 0));
  const e2 = [0, 1, 2].map((axis) => (triangles[at + 8 + axis] ?? 0) - (a[axis] ?? 0));
  const cross = (u: ReadonlyArray<number>, v: ReadonlyArray<number>) => [
    (u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0),
    (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0),
    (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0),
  ];
  const dot = (u: ReadonlyArray<number>, v: ReadonlyArray<number>) =>
    (u[0] ?? 0) * (v[0] ?? 0) + (u[1] ?? 0) * (v[1] ?? 0) + (u[2] ?? 0) * (v[2] ?? 0);
  const p = cross(direction, e2);
  const determinant = dot(e1, p);
  if (Math.abs(determinant) < 1e-12) {
    return Infinity;
  }
  const scale = 1 / determinant;
  const s = [origin[0] - (a[0] ?? 0), origin[1] - (a[1] ?? 0), origin[2] - (a[2] ?? 0)];
  const u = dot(s, p) * scale;
  if (u < 0 || u > 1) {
    return Infinity;
  }
  const q = cross(s, e1);
  const v = dot(direction, q) * scale;
  if (v < 0 || u + v > 1) {
    return Infinity;
  }
  const t = dot(e2, q) * scale;
  return t > 0 ? t : Infinity;
};

/** What a ray meets first: how far along it, which placed shape, by its place in the flat scene, which way its surface faces there, in the scene, of length one, turned back toward where the ray came from, where it lies in its picture, and, for a strand, which way it runs there, from its root toward its tip, of length one. */
export interface Hit {
  readonly distance: number;
  readonly placed: number;
  readonly normal: readonly [number, number, number];
  readonly uv: readonly [number, number];
  readonly along: Option.Option<readonly [number, number, number]>;
}

/** How much each corner of the triangle at `item` of `triangles` weighs at `point`, which lies in its plane: its barycentric weights, adding up to a whole. */
const weightsAt = (triangles: Float32Array, item: number, point: ReadonlyArray<number>) => {
  const at = item * TRIANGLE;
  const corner = (index: number) => [0, 1, 2].map((axis) => triangles[at + index * 4 + axis] ?? 0);
  const [a, b, c] = [corner(0), corner(1), corner(2)];
  const v0 = [0, 1, 2].map((axis) => (b[axis] ?? 0) - (a[axis] ?? 0));
  const v1 = [0, 1, 2].map((axis) => (c[axis] ?? 0) - (a[axis] ?? 0));
  const v2 = [0, 1, 2].map((axis) => (point[axis] ?? 0) - (a[axis] ?? 0));
  const dot = (u: ReadonlyArray<number>, v: ReadonlyArray<number>) =>
    (u[0] ?? 0) * (v[0] ?? 0) + (u[1] ?? 0) * (v[1] ?? 0) + (u[2] ?? 0) * (v[2] ?? 0);
  const d00 = dot(v0, v0);
  const d01 = dot(v0, v1);
  const d11 = dot(v1, v1);
  const d20 = dot(v2, v0);
  const d21 = dot(v2, v1);
  const below = d00 * d11 - d01 * d01;
  if (below === 0) {
    return [1, 0, 0];
  }
  const second = (d11 * d20 - d01 * d21) / below;
  const third = (d00 * d21 - d01 * d20) / below;
  return [1 - second - third, second, third];
};

/** Which way the triangle or link at `item` of `triangles` faces at `point`, in its shape's own space, not yet of length one: a triangle square to its sides, a link out from its line. */
const facingAt = (triangles: Float32Array, item: number, point: ReadonlyArray<number>) => {
  const at = item * TRIANGLE;
  const a = [triangles[at] ?? 0, triangles[at + 1] ?? 0, triangles[at + 2] ?? 0];
  const b = [triangles[at + 4] ?? 0, triangles[at + 5] ?? 0, triangles[at + 6] ?? 0];
  if ((triangles[at + 3] ?? 0) === 1) {
    const ba = [0, 1, 2].map((axis) => (b[axis] ?? 0) - (a[axis] ?? 0));
    const pa = [0, 1, 2].map((axis) => (point[axis] ?? 0) - (a[axis] ?? 0));
    const long = (ba[0] ?? 0) ** 2 + (ba[1] ?? 0) ** 2 + (ba[2] ?? 0) ** 2;
    const share =
      long === 0
        ? 0
        : Math.min(
            Math.max(
              ((pa[0] ?? 0) * (ba[0] ?? 0) +
                (pa[1] ?? 0) * (ba[1] ?? 0) +
                (pa[2] ?? 0) * (ba[2] ?? 0)) /
                long,
              0,
            ),
            1,
          );
    return [0, 1, 2].map((axis) => (pa[axis] ?? 0) - (ba[axis] ?? 0) * share);
  }
  const c = [triangles[at + 8] ?? 0, triangles[at + 9] ?? 0, triangles[at + 10] ?? 0];
  const e1 = [0, 1, 2].map((axis) => (b[axis] ?? 0) - (a[axis] ?? 0));
  const e2 = [0, 1, 2].map((axis) => (c[axis] ?? 0) - (a[axis] ?? 0));
  return [
    (e1[1] ?? 0) * (e2[2] ?? 0) - (e1[2] ?? 0) * (e2[1] ?? 0),
    (e1[2] ?? 0) * (e2[0] ?? 0) - (e1[0] ?? 0) * (e2[2] ?? 0),
    (e1[0] ?? 0) * (e2[1] ?? 0) - (e1[1] ?? 0) * (e2[0] ?? 0),
  ];
};

/** What a ray meets: anything placed; traced for a shadow, only what casts one; or anything but what is clear, which lets light through. */
export type Meets = 'Anything' | 'Casting' | 'Opaque';

/** Where the triangle at `item` of `flat` lies in its picture at `point`, in its shape's own space, weighed between what its corners say, if they say it. */
const uvAt = (
  flat: Flat,
  item: number,
  point: ReadonlyArray<number>,
): Option.Option<readonly [number, number]> => {
  const said = item * CORNERS;
  if ((flat.corners[said + 15] ?? 0) !== 1 || (flat.triangles[item * TRIANGLE + 3] ?? 0) === 1) {
    return Option.none();
  }
  const weights = weightsAt(flat.triangles, item, point);
  return Option.some([
    (weights[0] ?? 0) * (flat.corners[said + 3] ?? 0) +
      (weights[1] ?? 0) * (flat.corners[said + 11] ?? 0) +
      (weights[2] ?? 0) * (flat.corners[said + 13] ?? 0),
    (weights[0] ?? 0) * (flat.corners[said + 7] ?? 0) +
      (weights[1] ?? 0) * (flat.corners[said + 12] ?? 0) +
      (weights[2] ?? 0) * (flat.corners[said + 14] ?? 0),
  ]);
};

/**
 * What the ray from `origin` going `direction` meets first in `flat` before `far`, if anything, of what it is `seeking`, passing by whatever is nearer its start than `nearest`, the surface it left, as far along it as `direction` is long, and, told of the scene's pictures by `cutting`, whatever they cut away there: the top hierarchy walked to the shapes whose boxes the ray meets, the ray turned into each shape's own space, and the shape's hierarchy walked to the triangles in the boxes it meets, each walk threaded, with no stack. Boxes the ray meets only past what it already met are passed by.
 */
export const trace = (
  flat: Flat,
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  far: number,
  seeking: Meets = 'Anything',
  nearest: number = NEAREST,
  cutting?: Cutting,
): Option.Option<Hit> => {
  if (flat.placedCount === 0) {
    return Option.none();
  }
  const found = {
    distance: far,
    placed: -1,
    item: 0,
    localOrigin: [0, 0, 0],
    localDirection: [0, 0, 0],
  };
  const invert = inverted(direction);
  let node = 0;
  while (node !== -1) {
    const at = node * Bvh.THREADED;
    const after = flat.placedNodes[at + 3] ?? -1;
    if (!entered(flat.placedNodes, node, origin, invert, found.distance)) {
      node = after;
      continue;
    }
    const count = flat.placedNodes[at + 7] ?? 0;
    if (count === 0) {
      node += 1;
      continue;
    }
    const first = flat.placedNodes[at + 8] ?? 0;
    for (let placed = first; placed < first + count; placed += 1) {
      const base = placed * PLACED;
      if (
        (seeking === 'Casting' && (flat.placed[base + 19] ?? 0) === 0) ||
        (seeking === 'Opaque' && (flat.placed[base + 20] ?? 0) === 4)
      ) {
        continue;
      }
      const row = (offset: number, point: readonly [number, number, number], w: number) =>
        (flat.placed[base + offset] ?? 0) * point[0] +
        (flat.placed[base + offset + 1] ?? 0) * point[1] +
        (flat.placed[base + offset + 2] ?? 0) * point[2] +
        (flat.placed[base + offset + 3] ?? 0) * w;
      const localOrigin = [row(0, origin, 1), row(4, origin, 1), row(8, origin, 1)] as const;
      const localDirection = [
        row(0, direction, 0),
        row(4, direction, 0),
        row(8, direction, 0),
      ] as const;
      const localInvert = inverted(localDirection);
      const cut = cutting === undefined ? 0 : (flat.placed[base + 43] ?? 0);
      /** Whether what the ray meets of this shape `distance` along it, on the triangle at `triangle`, is there, as its picture cuts it. */
      const there = (triangle: number, distance: number) =>
        cut === 0 ||
        cutting === undefined ||
        Option.match(
          uvAt(
            flat,
            triangle,
            [0, 1, 2].map(
              (axis) => (localOrigin[axis] ?? 0) + (localDirection[axis] ?? 0) * distance,
            ),
          ),
          {
            onNone: () => true,
            onSome: (uv) => stands(cut, cutting.alphaAt(placed, uv), cutting.chance),
          },
        );
      let shapeNode = flat.placed[base + 15] ?? 0;
      while (shapeNode !== -1) {
        const shapeAt = shapeNode * Bvh.THREADED;
        const shapeAfter = flat.shapeNodes[shapeAt + 3] ?? -1;
        if (!entered(flat.shapeNodes, shapeNode, localOrigin, localInvert, found.distance)) {
          shapeNode = shapeAfter;
          continue;
        }
        const triangles = flat.shapeNodes[shapeAt + 7] ?? 0;
        if (triangles === 0) {
          shapeNode += 1;
          continue;
        }
        const firstTriangle = flat.shapeNodes[shapeAt + 8] ?? 0;
        for (let triangle = firstTriangle; triangle < firstTriangle + triangles; triangle += 1) {
          const distance = meets(flat.triangles, triangle, localOrigin, localDirection);
          if (distance > nearest && distance < found.distance && there(triangle, distance)) {
            found.distance = distance;
            found.placed = placed;
            found.item = triangle;
            found.localOrigin = [...localOrigin];
            found.localDirection = [...localDirection];
          }
        }
        shapeNode = shapeAfter;
      }
    }
    node = after;
  }
  if (found.placed === -1) {
    return Option.none();
  }
  const point = [0, 1, 2].map(
    (axis) => (found.localOrigin[axis] ?? 0) + (found.localDirection[axis] ?? 0) * found.distance,
  );
  const said = found.item * CORNERS;
  const smooth =
    (flat.corners[said + 15] ?? 0) === 1 && (flat.triangles[found.item * TRIANGLE + 3] ?? 0) !== 1;
  const weights = smooth ? weightsAt(flat.triangles, found.item, point) : [1, 0, 0];
  const local = smooth
    ? [0, 1, 2].map(
        (axis) =>
          (weights[0] ?? 0) * (flat.corners[said + axis] ?? 0) +
          (weights[1] ?? 0) * (flat.corners[said + 4 + axis] ?? 0) +
          (weights[2] ?? 0) * (flat.corners[said + 8 + axis] ?? 0),
      )
    : facingAt(flat.triangles, found.item, point);
  const uv = Option.getOrElse(uvAt(flat, found.item, point), () => [0, 0] as const);
  // Into the scene by the transpose of the rows that turn the scene into the shape's space, as a surface's facing is turned.
  const base = found.placed * PLACED;
  const turned = [0, 1, 2].map(
    (axis) =>
      (flat.placed[base + axis] ?? 0) * (local[0] ?? 0) +
      (flat.placed[base + 4 + axis] ?? 0) * (local[1] ?? 0) +
      (flat.placed[base + 8 + axis] ?? 0) * (local[2] ?? 0),
  );
  const long = Math.hypot(turned[0] ?? 0, turned[1] ?? 0, turned[2] ?? 0) || 1;
  const back =
    (turned[0] ?? 0) * direction[0] +
      (turned[1] ?? 0) * direction[1] +
      (turned[2] ?? 0) * direction[2] >
    0
      ? -1
      : 1;
  // A strand's way into the scene by what places it, the inverse of the rows, by their cross products.
  const link = found.item * TRIANGLE;
  const row = (index: number) => [0, 1, 2].map((axis) => flat.placed[base + index * 4 + axis] ?? 0);
  const [row0, row1, row2] = [row(0), row(1), row(2)];
  const runs = [0, 1, 2].map(
    (axis) => (flat.triangles[link + 4 + axis] ?? 0) - (flat.triangles[link + axis] ?? 0),
  );
  const placedWay = [
    [row1, row2],
    [row2, row0],
    [row0, row1],
  ]
    .map(([u = [], v = []], index) => {
      const crossed = [
        (u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0),
        (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0),
        (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0),
      ];
      return crossed.map((part) => part * (runs[index] ?? 0));
    })
    .reduce((sum, each) => sum.map((part, axis) => part + (each[axis] ?? 0)), [0, 0, 0]);
  // The inverse's determinant only scales, unless it turns the way about.
  const determinant =
    (row0[0] ?? 0) * ((row1[1] ?? 0) * (row2[2] ?? 0) - (row1[2] ?? 0) * (row2[1] ?? 0)) -
    (row0[1] ?? 0) * ((row1[0] ?? 0) * (row2[2] ?? 0) - (row1[2] ?? 0) * (row2[0] ?? 0)) +
    (row0[2] ?? 0) * ((row1[0] ?? 0) * (row2[1] ?? 0) - (row1[1] ?? 0) * (row2[0] ?? 0));
  const wayLong =
    Math.hypot(placedWay[0] ?? 0, placedWay[1] ?? 0, placedWay[2] ?? 0) *
    Math.sign(determinant || 1);
  const along: Option.Option<readonly [number, number, number]> =
    (flat.triangles[link + 3] ?? 0) === 1 && wayLong !== 0
      ? Option.some([
          (placedWay[0] ?? 0) / wayLong,
          (placedWay[1] ?? 0) / wayLong,
          (placedWay[2] ?? 0) / wayLong,
        ])
      : Option.none();
  return Option.some({
    distance: found.distance,
    placed: found.placed,
    along,
    normal: [
      ((turned[0] ?? 0) / long) * back,
      ((turned[1] ?? 0) / long) * back,
      ((turned[2] ?? 0) / long) * back,
    ],
    uv,
  });
};

/** Gathers a scene as Three.js draws it into a scene for rays, frame after frame: each shape built once and kept while its geometry stays as it is, posed anew each frame where its bones or morphs bend it. */
export interface Gathering {
  /** `scene` as `camera` sees drawn now, laid flat: every visible mesh it draws whole, not see-through, on a layer the camera sees, each instance of an instanced mesh on its own. */
  readonly gather: (scene: Three.Scene, camera: Three.Camera) => Flat;
}

const vertex = new Three.Vector3();
const instance = new Three.Matrix4();

const facing = new Three.Vector3();
const bent = new Three.Vector3();
const posedFacing = new Three.Vector4();

/** Which way `mesh` faces at its corner `at`, in its own space, into `target`: as its geometry says, or turned as its morphs and bones bend it now when `posed`, as Three turns it to draw it. */
const meshFacingAt = (
  mesh: Three.Mesh,
  at: number,
  normal: Three.BufferAttribute | Three.InterleavedBufferAttribute,
  posed: boolean,
  target: Three.Vector3,
) => {
  target.fromBufferAttribute(normal, at);
  if (!posed) {
    return target;
  }
  const morphs = mesh.geometry.morphAttributes['normal'];
  const influences = mesh.morphTargetInfluences;
  if (morphs !== undefined && influences !== undefined) {
    const relative = mesh.geometry.morphTargetsRelative;
    const sum = bent.set(0, 0, 0);
    morphs.forEach((morph, index) => {
      const influence = influences[index] ?? 0;
      if (influence !== 0) {
        const moved = facing.fromBufferAttribute(morph, at);
        sum.addScaledVector(relative ? moved : moved.sub(target), influence);
      }
    });
    target.add(sum);
  }
  if (mesh instanceof Three.SkinnedMesh) {
    // A way, not a point: turned by the bones, never moved.
    mesh.applyBoneTransform(at, posedFacing.set(target.x, target.y, target.z, 0));
    target.set(posedFacing.x, posedFacing.y, posedFacing.z);
  }
  return target.normalize();
};

/** The triangles `mesh` draws, three corners of three numbers each, in its own space, and what their corners say where its geometry says which way they face: as its geometry holds them, or posed as its bones and morphs bend them now when `posed`. */
const drawnOf = (
  mesh: Three.Mesh,
  posed: boolean,
): { readonly positions: Float32Array; readonly corners: Corners | undefined } => {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const normal: Three.BufferAttribute | Three.InterleavedBufferAttribute | undefined =
    geometry.attributes['normal'];
  const uv: Three.BufferAttribute | Three.InterleavedBufferAttribute | undefined =
    geometry.attributes['uv'];
  const index = geometry.getIndex();
  const available = index === null ? position.count : index.count;
  const start = Math.max(geometry.drawRange.start, 0);
  const end = Math.min(available, start + geometry.drawRange.count);
  const corners = Math.max(Math.floor((end - start) / 3) * 3, 0);
  const positions = new Float32Array(corners * 3);
  const normals = new Float32Array(normal === undefined ? 0 : corners * 3);
  const uvs = new Float32Array(normal === undefined ? 0 : corners * 2);
  for (let corner = 0; corner < corners; corner += 1) {
    const at = index === null ? start + corner : index.getX(start + corner);
    if (posed) {
      mesh.getVertexPosition(at, vertex);
    } else {
      vertex.fromBufferAttribute(position, at);
    }
    positions[corner * 3] = vertex.x;
    positions[corner * 3 + 1] = vertex.y;
    positions[corner * 3 + 2] = vertex.z;
    if (normal !== undefined) {
      meshFacingAt(mesh, at, normal, posed, vertex);
      normals[corner * 3] = vertex.x;
      normals[corner * 3 + 1] = vertex.y;
      normals[corner * 3 + 2] = vertex.z;
      uvs[corner * 2] = uv === undefined ? 0 : uv.getX(at);
      uvs[corner * 2 + 1] = uv === undefined ? 0 : uv.getY(at);
    }
  }
  return { positions, corners: normal === undefined ? undefined : { normals, uvs } };
};

/** The material `mesh` draws its first triangles with. */
const materialOf = (mesh: Three.Mesh): Three.Material | undefined =>
  Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;

/** A colour of `material`'s named `key`, in linear parts, if it has one, scaled by `scale`. */
const colourOf = (
  material: Three.Material,
  key: 'color' | 'emissive',
  scale: number,
): Option.Option<readonly [number, number, number]> => {
  const colour: unknown = Reflect.get(material, key);
  return colour instanceof Three.Color
    ? Option.some([colour.r * scale, colour.g * scale, colour.b * scale])
    : Option.none();
};

/** What `material` is made of as light meets it: a surface as rough and as metal as it says, not metal where it says not; matte where it says nothing of how rough it is. */
const surfaceOf = (material: Three.Material): Material => {
  if (material instanceof SkinShading.SkinMaterial) {
    return {
      _tag: 'Skin',
      roughness: material.roughness,
      radius: [material.radius.x, material.radius.y, material.radius.z],
    };
  }
  const roughness: unknown = Reflect.get(material, 'roughness');
  const metalness: unknown = Reflect.get(material, 'metalness');
  return typeof roughness === 'number'
    ? {
        _tag: 'Surface',
        roughness,
        metalness: typeof metalness === 'number' ? metalness : 0,
      }
    : matte;
};

/** How clear `material`, see-through, is, if it is all but invisible and unpainted, as a cornea or a pane is: as rough as it is, smooth if it says nothing, bending light as its index of refraction says, as glass does if it says nothing. */
const clearOf = (material: Three.Material): Option.Option<Material> => {
  const roughness: unknown = Reflect.get(material, 'roughness');
  const ior: unknown = Reflect.get(material, 'ior');
  return material.opacity <= CLEAR && Option.isNone(pictureOf(material, 'map'))
    ? Option.some({
        _tag: 'Clear',
        roughness: typeof roughness === 'number' ? roughness : 0,
        ior: typeof ior === 'number' ? ior : 1.5,
      })
    : Option.none();
};

/** How see-through a material must be, its opacity at most this, to be traced as clear rather than blended. */
const CLEAR = 0.05;

/** How `material`'s picture cuts it away, as Three's alpha does, its picture's alpha times its opacity: masked where it tests its alpha, there only where that is at least its cutoff, so where its picture's alpha is at least the cutoff over its opacity; and blended where it is see-through, or hashed. Unpainted, what is masked is wholly there, never cut, or wholly cut away, as its opacity is. */
const cutOf = (material: Three.Material): Option.Option<Cut> => {
  if (material.alphaTest > 0) {
    // No opacity at all takes its cutoff past every alpha.
    const cutoff = material.alphaTest / material.opacity;
    return Option.isSome(pictureOf(material, 'map')) || cutoff > 1
      ? Option.some({ _tag: 'Masked', cutoff })
      : Option.none();
  }
  return material.transparent || material.alphaHash
    ? Option.some({ _tag: 'Blended', opacity: material.opacity })
    : Option.none();
};

/** Whether `cut` cuts a surface wholly away, whatever its picture: masked past what any alpha reaches, or blended with no opacity at all. */
const isCutAway = (cut: Cut): boolean =>
  cut._tag === 'Masked' ? cut.cutoff > 1 : cut.opacity <= 0;

/** Whether the sheen of `material` is tinted as it is painted: its sheen's picture its own. */
const sheenPaintedOf = (material: Three.Material) => {
  const sheenPicture: unknown = Reflect.get(material, 'sheenColorMap');
  const picture: unknown = Reflect.get(material, 'map');
  return sheenPicture instanceof Three.Texture && sheenPicture === picture;
};

/** The sheen of `material`, as Three's physical material holds it: its sheen colour times its sheen, and how rough, if it has any; tinted as it is painted, its colour as a share of the material's own, which its picture paints alike. */
const sheenOf = (material: Three.Material): Option.Option<Sheen.Layer> => {
  const sheen: unknown = Reflect.get(material, 'sheen');
  const colour: unknown = Reflect.get(material, 'sheenColor');
  const roughness: unknown = Reflect.get(material, 'sheenRoughness');
  const own: unknown = Reflect.get(material, 'color');
  const painted = sheenPaintedOf(material) && own instanceof Three.Color;
  const share = (part: number, of: number) => (painted ? (of > 0 ? part / of : 0) : part);
  return typeof sheen === 'number' &&
    sheen > 0 &&
    colour instanceof Three.Color &&
    typeof roughness === 'number' &&
    Math.max(colour.r, colour.g, colour.b) > 0
    ? Option.some({
        colour: [
          share(colour.r, own instanceof Three.Color ? own.r : 1) * sheen,
          share(colour.g, own instanceof Three.Color ? own.g : 1) * sheen,
          share(colour.b, own instanceof Three.Color ? own.b : 1) * sheen,
        ],
        roughness,
      })
    : Option.none();
};

/** The clear coat over `material`, as Three's physical material holds it: how much, and how rough, if it has any. */
const coatOf = (material: Three.Material): Option.Option<Clearcoat.Coat> => {
  const strength: unknown = Reflect.get(material, 'clearcoat');
  const roughness: unknown = Reflect.get(material, 'clearcoatRoughness');
  return typeof strength === 'number' && strength > 0 && typeof roughness === 'number'
    ? Option.some({ strength, roughness })
    : Option.none();
};

/** How many texels a side a picture a canvas can draw is drawn down to, to work out its colour on average. */
const SMALL = 16;

/** The bytes of `image` drawn down to `SMALL` texels a side, four a texel, if it is a picture a canvas can draw and a canvas is at hand, as in a browser. */
const drawnSmall = (image: unknown): Uint8ClampedArray | undefined => {
  const drawable =
    (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) ||
    (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) ||
    (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas);
  // An image still loading draws as nothing at all.
  const loading =
    typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement && !image.complete;
  if (!drawable || loading || typeof OffscreenCanvas === 'undefined') {
    return undefined;
  }
  const context = new OffscreenCanvas(SMALL, SMALL).getContext('2d');
  if (context === null) {
    return undefined;
  }
  context.drawImage(image, 0, 0, SMALL, SMALL);
  return context.getImageData(0, 0, SMALL, SMALL).data;
};

/** The colour `picture` paints on average, as linear light, red, green, and blue, read from sRGB if it is painted in it: from the bytes it holds, four a texel, as a data texture holds them, or, for a picture a canvas draws, as it draws it small. None for a picture whose texels are not at hand, such as one only the graphics device holds, or one a canvas would draw where there is none. */
export const meanColourOf = (
  picture: Three.Texture,
): Option.Option<readonly [number, number, number]> => {
  const image: unknown = picture.image;
  const held: unknown = Reflect.get(Object(image), 'data');
  const data = held instanceof Uint8Array ? held : drawnSmall(image);
  if (data === undefined || data.length < 4 || data.length % 4 !== 0) {
    return Option.none();
  }
  const linear = (byte: number) =>
    picture.colorSpace === Three.SRGBColorSpace
      ? Three.ColorManagement.colorSpaceToWorking(
          new Three.Color(byte / 255, 0, 0),
          Three.SRGBColorSpace,
        ).r
      : byte / 255;
  // Every byte's linear light, worked out once.
  const table = Array.from({ length: 256 }, (_, byte) => linear(byte));
  const sum = [0, 0, 0];
  const texels = data.length / 4;
  for (let at = 0; at < data.length; at += 4) {
    sum[0] = (sum[0] ?? 0) + (table[data[at] ?? 0] ?? 0);
    sum[1] = (sum[1] ?? 0) + (table[data[at + 1] ?? 0] ?? 0);
    sum[2] = (sum[2] ?? 0) + (table[data[at + 2] ?? 0] ?? 0);
  }
  return Option.some([(sum[0] ?? 0) / texels, (sum[1] ?? 0) / texels, (sum[2] ?? 0) / texels]);
};

/** The picture `material` holds as `key`, if any. */
const pictureOf = (
  material: Three.Material,
  key: 'map' | 'roughnessMap' | 'metalnessMap' | 'normalMap' | 'emissiveMap',
): Option.Option<Three.Texture> => {
  const map: unknown = Reflect.get(material, key);
  return map instanceof Three.Texture ? Option.some(map) : Option.none();
};

/** Numbers pictures as they come, into `list`, the same picture the same number. */
const numbering = () => {
  const list: Array<Three.Texture> = [];
  const known = new Map<Three.Texture, number>();
  return {
    list,
    numberOf: (picture: Three.Texture) => {
      const number = known.get(picture) ?? list.length;
      if (number === list.length) {
        known.set(picture, number);
        list.push(picture);
      }
      return number;
    },
  };
};

/** How bright `material` gives off its light, once if it says not. */
const emissiveIntensityOf = (material: Three.Material): number => {
  const intensity: unknown = Reflect.get(material, 'emissiveIntensity');
  return typeof intensity === 'number' ? intensity : 1;
};

/** Whether `mesh` is bent each frame, by bones or by morphs, so its shape is posed anew each frame. */
const isPosed = (mesh: Three.Mesh) =>
  mesh instanceof Three.SkinnedMesh || mesh.geometry.morphAttributes.position !== undefined;

/** How often `attribute` was written: an interleaved one, as often as the buffer it lies in. */
const writes = (attribute: Three.BufferAttribute | Three.InterleavedBufferAttribute) =>
  attribute instanceof Three.InterleavedBufferAttribute
    ? attribute.data.version
    : attribute.version;

/** How far a geometry has changed: its positions', facings', picture places' and index's versions, and what it draws of them. */
const versionOf = (geometry: Three.BufferGeometry) =>
  [
    ...['position', 'normal', 'uv'].map((name) => {
      const attribute: Three.BufferAttribute | Three.InterleavedBufferAttribute | undefined =
        geometry.attributes[name];
      return attribute === undefined ? 'none' : writes(attribute);
    }),
    geometry.getIndex()?.version ?? 'none',
    geometry.drawRange.start,
    geometry.drawRange.count,
  ].join(':');

/** What a gathering gathers besides meshes, and how: the strands of the hair drawn, if `strands`, where they are drawn now, built anew every time, so best asked for once, as a photograph is; what is see-through, if `seeThrough`, which only a photograph traces: clear where it is all but invisible and unpainted, as a cornea is, and blended otherwise, as `Cut` has it, all of it left out unless asked for; and where a mesh bent by its bones or morphs is posed, `Here`, every frame, unless told `OnDevice`, laid once at rest and posed by the graphics device, as `Poser` poses it, in a box its bones hold. */
export interface GatheringOptions {
  readonly strands?: boolean;
  readonly posing?: 'Here' | 'OnDevice';
  readonly seeThrough?: boolean;
}

/** How far what a bent mesh draws may lie from its rest: from its bones, as far as any corner lies from a bone it follows at rest, and from its rest for every morph, as far as the morph moves any corner, each as far as it is turned. */
interface Reach {
  readonly bones: number;
  readonly morphs: Float32Array;
}

const restBone = new Three.Matrix4();
const boneAt = new Three.Vector3();
const cornerAt = new Three.Vector3();

/** How far what `mesh` draws may lie from its bones and from its rest. */
const reachOf = (mesh: Three.Mesh): Reach => {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const morphs = geometry.morphAttributes['position'] ?? [];
  const reaches = new Float32Array(morphs.length);
  morphs.forEach((morph, target) => {
    let furthest = 0;
    for (let at = 0; at < morph.count; at += 1) {
      const moved = cornerAt.fromBufferAttribute(morph, at);
      if (!geometry.morphTargetsRelative) {
        moved.sub(boneAt.fromBufferAttribute(position, at));
      }
      furthest = Math.max(furthest, moved.length());
    }
    reaches[target] = furthest;
  });
  if (!(mesh instanceof Three.SkinnedMesh)) {
    return { bones: 0, morphs: reaches };
  }
  const { skeleton } = mesh;
  // Where each bone stands at rest, in the mesh's own space, as its skinning has it.
  const rests = skeleton.boneInverses.map((inverse) =>
    new Three.Vector3().applyMatrix4(
      restBone.copy(inverse).invert().premultiply(mesh.bindMatrixInverse),
    ),
  );
  const index = geometry.getAttribute('skinIndex');
  const weight = geometry.getAttribute('skinWeight');
  let furthest = 0;
  for (let at = 0; at < position.count; at += 1) {
    cornerAt.fromBufferAttribute(position, at);
    for (let which = 0; which < 4; which += 1) {
      if (weight.getComponent(at, which) > 0) {
        const rest = rests[index.getComponent(at, which)];
        furthest = Math.max(furthest, rest === undefined ? 0 : rest.distanceTo(cornerAt));
      }
    }
  }
  return { bones: furthest, morphs: reaches };
};

/** A box in `mesh`'s own space holding what it draws however its bones and morphs bend it now: about its bones where they stand, as far as its corners reach from them, or about its rest box `rest`, and further for every morph turned. */
const boundsOf = (mesh: Three.Mesh, rest: Bvh.Box, reach: Reach): Bvh.Box => {
  const influences = mesh.morphTargetInfluences ?? [];
  const morphed = Array.from(reach.morphs).reduce(
    (sum, furthest, target) => sum + Math.abs(influences[target] ?? 0) * furthest,
    0,
  );
  if (!(mesh instanceof Three.SkinnedMesh)) {
    return {
      min: [rest.min[0] - morphed, rest.min[1] - morphed, rest.min[2] - morphed],
      max: [rest.max[0] + morphed, rest.max[1] + morphed, rest.max[2] + morphed],
    };
  }
  const least = [Infinity, Infinity, Infinity];
  const greatest = [-Infinity, -Infinity, -Infinity];
  for (const bone of mesh.skeleton.bones) {
    boneAt.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(mesh.bindMatrixInverse);
    least[0] = Math.min(least[0] ?? 0, boneAt.x);
    least[1] = Math.min(least[1] ?? 0, boneAt.y);
    least[2] = Math.min(least[2] ?? 0, boneAt.z);
    greatest[0] = Math.max(greatest[0] ?? 0, boneAt.x);
    greatest[1] = Math.max(greatest[1] ?? 0, boneAt.y);
    greatest[2] = Math.max(greatest[2] ?? 0, boneAt.z);
  }
  const far = reach.bones + morphed;
  return {
    min: [(least[0] ?? 0) - far, (least[1] ?? 0) - far, (least[2] ?? 0) - far],
    max: [(greatest[0] ?? 0) + far, (greatest[1] ?? 0) + far, (greatest[2] ?? 0) + far],
  };
};

/** A gathering of scenes for rays, which keeps the shapes it built while they stay as they are; and gathers the hair drawn too, if `options` ask it to. */
export const gathering = (options: GatheringOptions = {}): Gathering => {
  const built = new WeakMap<
    Three.BufferGeometry,
    { readonly shape: Triangles; readonly version: string }
  >();
  const posed = new WeakMap<Three.Mesh, Triangles>();
  const onDevice = options.posing === 'OnDevice';
  // Meshes laid at rest for the device to pose, and how far what they draw reaches.
  const atRest = new WeakMap<
    Three.Mesh,
    { readonly shape: Triangles; readonly reach: Reach; readonly nodes: number }
  >();
  const laid: {
    shapes: ReadonlyArray<Shape>;
    flat: ReturnType<typeof flattenShapes>;
  } = { shapes: [], flat: flattenShapes([]) };

  /** The shape `mesh` draws now: kept, posed anew, or built for a geometry that changed. */
  const drawnShapeOf = (mesh: Three.Mesh): Shape => {
    if (isPosed(mesh) && onDevice) {
      const kept = atRest.get(mesh);
      if (kept !== undefined) {
        return kept.shape;
      }
      const { positions, corners } = drawnOf(mesh, false);
      const shape = shapeOf(positions, corners);
      atRest.set(mesh, {
        shape,
        reach: reachOf(mesh),
        nodes: Bvh.threaded(shape.hierarchy).length / Bvh.THREADED,
      });
      return shape;
    }
    if (isPosed(mesh)) {
      const { positions, corners } = drawnOf(mesh, true);
      const before = posed.get(mesh);
      // Bent but the same triangles, it is refitted; with others, built anew.
      const shape =
        before !== undefined && before.positions.length === positions.length
          ? moved(before, positions, corners)
          : shapeOf(positions, corners);
      posed.set(mesh, shape);
      return shape;
    }
    const version = versionOf(mesh.geometry);
    const kept = built.get(mesh.geometry);
    if (kept !== undefined && kept.version === version) {
      return kept.shape;
    }
    const { positions, corners } = drawnOf(mesh, false);
    const shape = shapeOf(positions, corners);
    built.set(mesh.geometry, { shape, version });
    return shape;
  };

  return {
    gather: (scene, camera) => {
      scene.updateMatrixWorld();
      const shapes: Array<Shape> = [];
      const indices = new Map<Shape, number>();
      const placed: Array<Placed> = [];
      const pictures = numbering();
      const finishes = numbering();
      // Each mesh laid at rest once, however many times it is placed.
      const posedMeshes: Array<Three.Mesh> = [];
      scene.traverseVisible((object) => {
        if (options.strands === true && object.layers.test(camera.layers)) {
          Option.map(Hairing.tracedOf(object), ({ points, widths, perStrand, shading }) => {
            const absorption = Hairing.absorptionOf(shading);
            const colour = Hairing.colourOf(shading);
            placed.push({
              shape: shapes.push(strandsOf(points, widths, perStrand)) - 1,
              matrix: object.matrixWorld.clone(),
              colour: [colour.r, colour.g, colour.b],
              emissive: [0, 0, 0],
              casts: object.castShadow,
              material: {
                _tag: 'Hair',
                absorption: [absorption.r, absorption.g, absorption.b],
                roughness: shading.roughness,
                radialRoughness: shading.radialRoughness,
                tilt: shading.offset,
                ior: shading.ior,
              },
            });
          });
        }
        if (!(object instanceof Three.Mesh) || !object.layers.test(camera.layers)) {
          return;
        }
        const material = materialOf(object);
        if (material === undefined || !material.visible) {
          return;
        }
        // What is see-through is left out unless asked for: then what is all but invisible and unpainted is clear, as a cornea is, which still shines, and the rest blended.
        if (material.transparent && options.seeThrough !== true) {
          return;
        }
        const clear = material.transparent ? clearOf(material) : Option.none();
        const cut = Option.isSome(clear) ? Option.none() : cutOf(material);
        if (Option.exists(cut, isCutAway)) {
          return;
        }
        const shape = drawnShapeOf(object);
        if (onDevice && isPosed(object) && !posedMeshes.includes(object)) {
          posedMeshes.push(object);
        }
        const known = indices.get(shape);
        const index = known ?? shapes.length;
        if (known === undefined) {
          indices.set(shape, index);
          shapes.push(shape);
        }
        const colour = Option.getOrElse(colourOf(material, 'color', 1), () => [1, 1, 1] as const);
        const emissive = Option.getOrElse(
          colourOf(material, 'emissive', emissiveIntensityOf(material)),
          () => [0, 0, 0] as const,
        );
        const painted = Option.map(pictureOf(material, 'map'), pictures.numberOf);
        const glowing = Option.map(pictureOf(material, 'emissiveMap'), pictures.numberOf);
        const sheened = sheenOf(material);
        const coated = coatOf(material);
        // Three's standard material reads how rough it is and how metal from a picture each, which a model loaded usually makes one.
        const rough = pictureOf(material, 'roughnessMap');
        const metal = pictureOf(material, 'metalnessMap');
        const finished = Option.map(
          Option.orElse(rough, () => metal),
          (picture) => ({
            picture: finishes.numberOf(picture),
            roughness: Option.contains(rough, picture),
            metalness: Option.contains(metal, picture),
          }),
        );
        // How a relief tilts it, as far as its normal scale says.
        const scale: unknown = Reflect.get(material, 'normalScale');
        const relief = Option.map(pictureOf(material, 'normalMap'), (picture) => ({
          picture: finishes.numberOf(picture),
          scale: scale instanceof Three.Vector2 ? ([scale.x, scale.y] as const) : ([1, 1] as const),
        }));
        const placing = (matrix: Three.Matrix4): Placed => {
          const rest = onDevice ? atRest.get(object) : undefined;
          const plain = {
            shape: index,
            matrix,
            // What is clear shows what is behind it as much as it is see-through, untinted, as alpha blends it, whatever its colour.
            colour: Option.isSome(clear)
              ? ([1 - material.opacity, 1 - material.opacity, 1 - material.opacity] as const)
              : colour,
            emissive,
            // What is clear lets the sun through: it casts no shadow.
            casts: object.castShadow && Option.isNone(clear),
            material: Option.getOrElse(clear, () => surfaceOf(material)),
            // Posed by the device, it is held in a box its bones and morphs hold now.
            ...(rest === undefined
              ? {}
              : { bounds: boundsOf(object, Bvh.boxOf(rest.shape.hierarchy), rest.reach) }),
          };
          const withPicture = Option.match(painted, {
            onNone: () => plain,
            onSome: (picture) => ({ ...plain, picture }),
          });
          const withFinish = Option.match(finished, {
            onNone: () => withPicture,
            onSome: (finish) => ({ ...withPicture, finish }),
          });
          const withRelief = Option.match(relief, {
            onNone: () => withFinish,
            onSome: (tilted) => ({ ...withFinish, relief: tilted }),
          });
          const withGlow = Option.match(glowing, {
            onNone: () => withRelief,
            onSome: (glow) => ({ ...withRelief, glow }),
          });
          const withSheen = Option.match(sheened, {
            onNone: () => withGlow,
            onSome: (sheen) => ({ ...withGlow, sheen, sheenPainted: sheenPaintedOf(material) }),
          });
          const withCoat = Option.match(coated, {
            onNone: () => withSheen,
            onSome: (coat) => ({ ...withSheen, coat }),
          });
          return Option.match(cut, {
            onNone: () => withCoat,
            onSome: (cutAway) => ({ ...withCoat, cut: cutAway }),
          });
        };
        if (object instanceof Three.InstancedMesh) {
          for (let at = 0; at < object.count; at += 1) {
            object.getMatrixAt(at, instance);
            placed.push(
              placing(new Three.Matrix4().multiplyMatrices(object.matrixWorld, instance)),
            );
          }
          return;
        }
        placed.push(placing(object.matrixWorld.clone()));
      });
      // The shapes are laid flat again only when they changed: a moving scene of shapes that stay as they are lays only what is placed.
      const same =
        shapes.length === laid.shapes.length &&
        shapes.every((shape, index) => shape === laid.shapes[index]);
      if (!same) {
        laid.shapes = shapes;
        laid.flat = flattenShapes(shapes);
      }
      const top = flattenPlaced(shapes, laid.flat.roots, placed);
      return {
        shapeNodes: laid.flat.shapeNodes,
        triangles: laid.flat.triangles,
        corners: laid.flat.corners,
        placed: top.placed,
        placedNodes: top.placedNodes,
        placedCount: top.count,
        pictures: pictures.list,
        finishes: finishes.list,
        posed: posedMeshes.flatMap((mesh) => {
          const kept = atRest.get(mesh);
          const index = kept === undefined ? undefined : indices.get(kept.shape);
          if (kept === undefined || index === undefined) {
            return [];
          }
          return [
            {
              mesh,
              firstTriangle: laid.flat.firstTriangles[index] ?? 0,
              firstNode: laid.flat.roots[index] ?? 0,
              nodes: kept.nodes,
              order: kept.shape.hierarchy.order,
            },
          ];
        }),
      };
    },
  };
};

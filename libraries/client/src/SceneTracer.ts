import { Option } from 'effect';
import {
  Break,
  Fn,
  If,
  Loop,
  PI,
  abs,
  bool,
  clamp,
  cos,
  cross,
  dot,
  equirectUV,
  exp,
  float,
  floor,
  fract,
  getScreenPosition,
  getViewPosition,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  pass,
  pow,
  reflect,
  screenCoordinate,
  select,
  sin,
  smoothstep,
  sqrt,
  storage,
  texture,
  uint,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as Three from 'three/webgpu';
import * as Bvh from '#src/Bvh.ts';
import * as Denoising from '#src/Denoising.ts';
import * as PathTracer from '#src/PathTracer.ts';
import * as Poser from '#src/Poser.ts';
import type * as RayTracing from '#src/RayTracing.ts';
import * as Steadying from '#src/Steadying.ts';
import * as TracedScene from '#src/TracedScene.ts';

/**
 * A scene laid flat for rays, held on the graphics device, and the walk through it a shader takes: the same walk `TracedScene.trace` takes, threaded with no stack, in the shader's terms, so what it finds can be told against it. The buffers grow as the scene does, and are written again each frame the scene is laid flat anew; how many shapes are placed is a uniform, so a shader is built once for as long as the buffers fit.
 */

/** A buffer of four numbers at a time on the graphics device, grown as needed, which a shader reads. */
export interface Held {
  /** The shader's view of the buffer. */
  readonly node: Three.StorageBufferNode<'vec4'>;
  /** A view of the buffer a shader writes through, such as one posing a scene's shapes on the device. */
  readonly writable: Three.StorageBufferNode<'vec4'>;
  /** Writes `values` into the buffer from its start, growing it first if they do not fit: a grown buffer is a new one, which shaders reading it are built anew for. The very values written last are not written again, so what the device wrote over them stands. Says whether it grew. */
  readonly write: (values: Float32Array) => boolean;
}

/** A buffer room for `capacity` groups of four numbers, at least one. */
const attributeOf = (capacity: number) =>
  new Three.StorageBufferAttribute(new Float32Array(Math.max(capacity, 1) * 4), 4);

/** A buffer of four numbers at a time, room for `capacity` groups to begin with. */
export const held = (capacity: number): Held => {
  const kept: { attribute: Three.StorageBufferAttribute; last: Option.Option<Float32Array> } = {
    attribute: attributeOf(capacity),
    last: Option.none(),
  };
  const node = storage(kept.attribute, 'vec4', kept.attribute.count).toReadOnly();
  const writable = storage(kept.attribute, 'vec4', kept.attribute.count);
  return {
    node,
    writable,
    write: (values) => {
      if (Option.exists(kept.last, (last) => last === values)) {
        return false;
      }
      kept.last = Option.some(values);
      const needed = Math.ceil(values.length / 4);
      const grew = needed > kept.attribute.count;
      if (grew) {
        // Twice what is needed, so a scene that grows a little at a time is not moved each frame.
        kept.attribute = attributeOf(needed * 2);
        for (const view of [node, writable]) {
          view.value = kept.attribute;
          view.bufferCount = kept.attribute.count;
        }
      }
      kept.attribute.array.set(values);
      kept.attribute.needsUpdate = true;
      return grew;
    },
  };
};

/** The flat scene on the graphics device: its shapes' nodes, their triangles and what their corners say, the placed shapes, their nodes, and how many are placed. */
export interface OnDevice {
  readonly shapeNodes: Held;
  readonly triangles: Held;
  readonly corners: Held;
  readonly placed: Held;
  readonly placedNodes: Held;
  readonly placedCount: Three.UniformNode<'int', number>;
  /** Writes `flat` to the device, and says whether a buffer grew, so shaders reading them are built anew. */
  readonly write: (flat: TracedScene.Flat) => boolean;
}

/** A flat scene's buffers on the graphics device, empty to begin with. */
export const onDevice = (): OnDevice => {
  const shapeNodes = held(64);
  const triangles = held(256);
  const corners = held(256);
  const placed = held(64);
  const placedNodes = held(64);
  const placedCount = uniform(0, 'int');
  return {
    shapeNodes,
    triangles,
    corners,
    placed,
    placedNodes,
    placedCount,
    write: (flat) => {
      const grew = [
        shapeNodes.write(flat.shapeNodes),
        triangles.write(flat.triangles),
        corners.write(flat.corners),
        placed.write(flat.placed),
        placedNodes.write(flat.placedNodes),
      ].some(Boolean);
      placedCount.value = flat.placedCount;
      return grew;
    },
  };
};

/** The least a part of a ray's direction is taken as, so its inverse is never infinite. */
const LEAST = 1e-12;

/** `part`, or the least there is in its direction where it is less. */
const safe = (part: Three.Node<'float'>) =>
  select(abs(part).lessThan(LEAST), select(part.lessThan(0), float(-LEAST), float(LEAST)), part);

/** The inverse of each part of `direction`, a part of nothing taken as the least there is. */
const inverseOf = (direction: Three.Node<'vec3'>) =>
  vec3(1).div(vec3(safe(direction.x), safe(direction.y), safe(direction.z)));

/** Whether the ray from `origin`, its direction's inverse `invert`, meets the box from `least` to `greatest` before `far`. */
const entersBox = (
  least: Three.Node<'vec3'>,
  greatest: Three.Node<'vec3'>,
  origin: Three.Node<'vec3'>,
  invert: Three.Node<'vec3'>,
  far: Three.Node<'float'>,
) => {
  const low = least.sub(origin).mul(invert).toVar();
  const high = greatest.sub(origin).mul(invert).toVar();
  const near = max(max(min(low.x, high.x), min(low.y, high.y)), max(min(low.z, high.z), 0));
  const farthest = min(min(max(low.x, high.x), max(low.y, high.y)), min(max(low.z, high.z), far));
  return near.lessThanEqual(farthest);
};

/** How many groups of four numbers a threaded node takes on the device. */
const NODE_GROUPS = Bvh.THREADED / 4;

/** How many groups of four numbers a placed shape takes on the device. */
const PLACED_GROUPS = TracedScene.PLACED / 4;

/** How many groups of four numbers a triangle takes on the device. */
const TRIANGLE_GROUPS = TracedScene.TRIANGLE / 4;

/** How far along the ray from `origin` going `direction`, as long as `direction` is, it meets the capsule about the line from `a` to `b`, `radius` round, as `TracedScene`'s walk works it out: along its side where the ray is not along the line itself, else the nearer of its round ends; far beyond anything where it misses. */
const meetsLink = (
  a: Three.Node<'vec3'>,
  b: Three.Node<'vec3'>,
  radius: Three.Node<'float'>,
  origin: Three.Node<'vec3'>,
  direction: Three.Node<'vec3'>,
): Three.Node<'float'> => {
  const long = length(direction).max(LEAST);
  const way = direction.div(long);
  const ba = b.sub(a);
  // Worked out from where the ray passes the link's middle, so every number is as small as the link: from where the ray starts, a hair's width squared is lost against the squares of metres it lies away.
  const passing = dot(a.add(b).mul(0.5).sub(origin), way).toVar();
  const oa = origin.add(way.mul(passing)).sub(a).toVar();
  const baba = dot(ba, ba);
  const bard = dot(ba, way);
  const baoa = dot(ba, oa);
  const sideA = baba.sub(bard.mul(bard));
  const sideB = baba.mul(dot(way, oa)).sub(baoa.mul(bard));
  const sideC = baba.mul(dot(oa, oa)).sub(baoa.mul(baoa)).sub(radius.mul(radius).mul(baba));
  const side = sideB.mul(sideB).sub(sideA.mul(sideC));
  const t = sideB
    .negate()
    .sub(sqrt(side.max(0)))
    .div(sideA.max(LEAST));
  const along = baoa.add(t.mul(bard));
  const alongSide = select(
    sideA
      .greaterThan(LEAST)
      .and(side.greaterThanEqual(0))
      .and(along.greaterThan(0))
      .and(along.lessThan(baba)),
    t,
    float(MISSED),
  );
  const roundEnd = (end: Three.Node<'vec3'>) => {
    const from = oa.add(a).sub(end);
    const endB = dot(way, from);
    const round = endB.mul(endB).sub(dot(from, from).sub(radius.mul(radius)));
    return select(round.greaterThan(0), endB.negate().sub(sqrt(round.max(0))), float(MISSED));
  };
  return min(alongSide, min(roundEnd(a), roundEnd(b)))
    .add(passing)
    .div(long);
};

/** How far a ray that misses a link is taken to meet it: beyond anything a walk is looking for. */
const MISSED = 1e30;

/** What a walk is told of a scene's pictures, so it passes through what they cut away, as `TracedScene.Cutting` tells a trace, in a shader's terms: how opaque the picture painting the placed shape `placed` is at `uv`, a whole where none paints it, and a chance, a number from nothing to a whole, fresh each time it is asked, for what is blended. */
export interface Cutting {
  readonly alphaAt: (placed: Three.Node<'int'>, uv: Three.Node<'vec2'>) => Three.Node<'float'>;
  readonly chance: () => Three.Node<'float'>;
}

/** `TracedScene.stands` as a shader works it out: whether a ray meets a surface cut as `cut` says, its picture `alpha` opaque there, `chance` a fresh chance. */
const stands = (
  cut: Three.Node<'float'>,
  alpha: Three.Node<'float'>,
  chance: () => Three.Node<'float'>,
): Three.Node<'bool'> =>
  select(
    cut.greaterThan(0),
    alpha.greaterThanEqual(cut),
    select(cut.lessThan(0), chance().lessThan(alpha.mul(cut.negate())), bool(true)),
  );

/** The walk `trace` takes, as it ends: how far along the ray it met something, which placed shape, -1 for none, which of the triangles or links it met, by its place among them, and the ray as it was in that shape's own space. Told of the scene's pictures by `cutting`, it passes through what they cut away. */
const walk = (
  device: OnDevice,
  origin: Three.Node<'vec3'>,
  direction: Three.Node<'vec3'>,
  far: Three.Node<'float'>,
  seeking: TracedScene.Meets,
  nearest: number = TracedScene.NEAREST,
  cutting?: Cutting,
) => {
  const best = float(far).toVar();
  const hit = int(-1).toVar();
  const item = int(0).toVar();
  const metFrom = vec3(0).toVar();
  const metAlong = vec3(0).toVar();
  const invert = inverseOf(direction).toVar();
  const node = select(device.placedCount.greaterThan(0), int(0), int(-1)).toVar();
  Loop(() => {
    If(node.equal(-1), () => {
      Break();
    });
    const lower = device.placedNodes.node.element(node.mul(NODE_GROUPS)).toVar();
    const upper = device.placedNodes.node.element(node.mul(NODE_GROUPS).add(1)).toVar();
    const after = int(lower.w).toVar();
    const count = int(upper.w).toVar();
    If(entersBox(lower.xyz, upper.xyz, origin, invert, best).not(), () => {
      node.assign(after);
    })
      .ElseIf(count.equal(0), () => {
        node.addAssign(1);
      })
      .Else(() => {
        const first = int(device.placedNodes.node.element(node.mul(NODE_GROUPS).add(2)).x).toVar();
        const placed = first.toVar();
        Loop(() => {
          If(placed.greaterThanEqual(first.add(count)), () => {
            Break();
          });
          const base = placed.mul(PLACED_GROUPS).toVar();
          const row0 = device.placed.node.element(base).toVar();
          const row1 = device.placed.node.element(base.add(1)).toVar();
          const row2 = device.placed.node.element(base.add(2)).toVar();
          const localOrigin = vec3(
            dot(row0.xyz, origin).add(row0.w),
            dot(row1.xyz, origin).add(row1.w),
            dot(row2.xyz, origin).add(row2.w),
          ).toVar();
          const localDirection = vec3(
            dot(row0.xyz, direction),
            dot(row1.xyz, direction),
            dot(row2.xyz, direction),
          ).toVar();
          const localInvert = inverseOf(localDirection).toVar();
          const root = int(device.placed.node.element(base.add(3)).w);
          // How its picture cuts it, as `TracedScene.Cut` has it, read only where the walk is told of its pictures.
          const cut =
            cutting === undefined ? float(0) : device.placed.node.element(base.add(10)).w.toVar();
          // Traced for a shadow, a shape that casts none is passed by, and traced for what is opaque, a shape that is clear: its walk ends before it begins.
          const shapeNode = (
            seeking === 'Casting'
              ? select(device.placed.node.element(base.add(4)).w.greaterThan(0.5), root, int(-1))
              : seeking === 'Opaque'
                ? select(device.placed.node.element(base.add(5)).x.lessThan(3.5), root, int(-1))
                : root
          ).toVar();
          Loop(() => {
            If(shapeNode.equal(-1), () => {
              Break();
            });
            const low = device.shapeNodes.node.element(shapeNode.mul(NODE_GROUPS)).toVar();
            const high = device.shapeNodes.node.element(shapeNode.mul(NODE_GROUPS).add(1)).toVar();
            const shapeAfter = int(low.w).toVar();
            const triangles = int(high.w).toVar();
            If(entersBox(low.xyz, high.xyz, localOrigin, localInvert, best).not(), () => {
              shapeNode.assign(shapeAfter);
            })
              .ElseIf(triangles.equal(0), () => {
                shapeNode.addAssign(1);
              })
              .Else(() => {
                const firstTriangle = int(
                  device.shapeNodes.node.element(shapeNode.mul(NODE_GROUPS).add(2)).x,
                ).toVar();
                const triangle = firstTriangle.toVar();
                Loop(() => {
                  If(triangle.greaterThanEqual(firstTriangle.add(triangles)), () => {
                    Break();
                  });
                  const at = triangle.mul(TRIANGLE_GROUPS).toVar();
                  const first4 = device.triangles.node.element(at).toVar();
                  const a = first4.xyz.toVar();
                  If(first4.w.greaterThan(0.5), () => {
                    // A link of a strand: a capsule about the line from its start to its end.
                    const second = device.triangles.node.element(at.add(1)).toVar();
                    const t = meetsLink(
                      a,
                      second.xyz,
                      second.w,
                      localOrigin,
                      localDirection,
                    ).toVar();
                    If(t.greaterThan(nearest).and(t.lessThan(best)), () => {
                      best.assign(t);
                      hit.assign(placed);
                      item.assign(triangle);
                      metFrom.assign(localOrigin);
                      metAlong.assign(localDirection);
                    });
                  }).Else(() => {
                    const e1 = device.triangles.node.element(at.add(1)).xyz.sub(a).toVar();
                    const e2 = device.triangles.node.element(at.add(2)).xyz.sub(a).toVar();
                    const p = cross(localDirection, e2).toVar();
                    const determinant = dot(e1, p).toVar();
                    If(abs(determinant).greaterThanEqual(LEAST), () => {
                      const scale = float(1).div(determinant).toVar();
                      const s = localOrigin.sub(a).toVar();
                      const u = dot(s, p).mul(scale).toVar();
                      const q = cross(s, e1).toVar();
                      const v = dot(localDirection, q).mul(scale).toVar();
                      const t = dot(e2, q).mul(scale).toVar();
                      If(
                        u
                          .greaterThanEqual(0)
                          .and(v.greaterThanEqual(0))
                          .and(u.add(v).lessThanEqual(1))
                          .and(t.greaterThan(nearest))
                          .and(t.lessThan(best)),
                        () => {
                          const there = bool(true).toVar();
                          if (cutting !== undefined) {
                            // Where it met the triangle in its picture, weighed between its corners', where they say them.
                            const said = triangle.mul(TracedScene.CORNERS / 4);
                            const rest = device.corners.node.element(said.add(3));
                            If(cut.notEqual(0).and(rest.w.greaterThan(0.5)), () => {
                              const weight = float(1).sub(u).sub(v);
                              const uv = vec2(
                                device.corners.node
                                  .element(said)
                                  .w.mul(weight)
                                  .add(device.corners.node.element(said.add(2)).w.mul(u))
                                  .add(rest.y.mul(v)),
                                device.corners.node
                                  .element(said.add(1))
                                  .w.mul(weight)
                                  .add(rest.x.mul(u))
                                  .add(rest.z.mul(v)),
                              );
                              there.assign(
                                stands(cut, cutting.alphaAt(placed, uv), cutting.chance),
                              );
                            });
                          }
                          If(there, () => {
                            best.assign(t);
                            hit.assign(placed);
                            item.assign(triangle);
                            metFrom.assign(localOrigin);
                            metAlong.assign(localDirection);
                          });
                        },
                      );
                    });
                  });
                  triangle.addAssign(1);
                });
                shapeNode.assign(shapeAfter);
              });
          });
          placed.addAssign(1);
        });
        node.assign(after);
      });
  });
  return { best, hit, item, metFrom, metAlong };
};

/**
 * The walk a shader takes through `device` for the ray from `origin` going `direction`, before `far`: what it meets first of what it is `seeking`, passing by whatever is nearer its start than `nearest`, and, told of the scene's pictures by `cutting`, whatever they cut away there, as how far along it in `x` and which placed shape in `y`, -1 where it meets nothing. Built where it is called, into the shader calling it: the same walk as `TracedScene.trace`, the top hierarchy threaded to each shape whose box the ray meets, and that shape's, in its own space, to the triangles.
 */
export const trace = (
  device: OnDevice,
  origin: Three.Node<'vec3'>,
  direction: Three.Node<'vec3'>,
  far: Three.Node<'float'>,
  seeking: TracedScene.Meets = 'Anything',
  nearest: number = TracedScene.NEAREST,
  cutting?: Cutting,
): Three.Node<'vec2'> => {
  const { best, hit } = walk(device, origin, direction, far, seeking, nearest, cutting);
  return vec2(best, float(hit));
};

/** What the ray from `origin` going `direction` meets first in `device` before `far`, as `trace` finds it, passing through what `cutting` says the scene's pictures cut away, which way its surface faces there, in the scene, of length one, turned back toward where the ray came from, where it lies in the picture that paints it, which way a strand it meets runs, root toward tip, or nothing for a triangle, and which ways across a triangle its picture runs, across and down, or nothing where it has no picture, as `TracedScene.trace` works them out: weighed between what the corners of the triangle it meets say, where they say it, and as the triangle itself faces where they do not; up and nowhere where it meets nothing. */
export const traceFacing = (
  device: OnDevice,
  origin: Three.Node<'vec3'>,
  direction: Three.Node<'vec3'>,
  far: Three.Node<'float'>,
  nearest: number = TracedScene.NEAREST,
  cutting?: Cutting,
): {
  readonly met: Three.Node<'vec2'>;
  readonly normal: Three.Node<'vec3'>;
  readonly uv: Three.Node<'vec2'>;
  readonly along: Three.Node<'vec3'>;
  readonly across: Three.Node<'vec3'>;
  readonly down: Three.Node<'vec3'>;
} => {
  const { best, hit, item, metFrom, metAlong } = walk(
    device,
    origin,
    direction,
    far,
    'Anything',
    nearest,
    cutting,
  );
  const at = item.mul(TRIANGLE_GROUPS);
  const first = device.triangles.node.element(at);
  const a = first.xyz;
  const b = device.triangles.node.element(at.add(1)).xyz;
  const c = device.triangles.node.element(at.add(2)).xyz;
  const point = metFrom.add(metAlong.mul(best));
  const ba = b.sub(a);
  const ca = c.sub(a);
  const share = clamp(dot(point.sub(a), ba).div(dot(ba, ba).max(LEAST)), 0, 1);
  // What the corners say: which way each faces, the picture's places in the fourths and the last group, and whether they say it.
  const said = item.mul(TracedScene.CORNERS / 4);
  const n0 = device.corners.node.element(said);
  const n1 = device.corners.node.element(said.add(1));
  const n2 = device.corners.node.element(said.add(2));
  const rest = device.corners.node.element(said.add(3));
  const smooth = rest.w.greaterThan(0.5).and(first.w.lessThan(0.5));
  // How much each corner weighs where the ray met the triangle.
  const towards = point.sub(a);
  const d00 = dot(ba, ba);
  const d01 = dot(ba, ca);
  const d11 = dot(ca, ca);
  const d20 = dot(towards, ba);
  const d21 = dot(towards, ca);
  const below = d00.mul(d11).sub(d01.mul(d01)).toVar();
  const second = select(below.equal(0), float(0), d11.mul(d20).sub(d01.mul(d21)).div(below));
  const third = select(below.equal(0), float(0), d00.mul(d21).sub(d01.mul(d20)).div(below));
  const weight = float(1).sub(second).sub(third);
  const weighed = n0.xyz.mul(weight).add(n1.xyz.mul(second)).add(n2.xyz.mul(third));
  const local = select(
    first.w.greaterThan(0.5),
    point.sub(a).sub(ba.mul(share)),
    select(smooth, weighed, cross(ba, ca)),
  );
  const uv = select(
    smooth,
    vec2(
      n0.w.mul(weight).add(n2.w.mul(second)).add(rest.y.mul(third)),
      n1.w.mul(weight).add(rest.x.mul(second)).add(rest.z.mul(third)),
    ),
    vec2(0),
  );
  // Into the scene by the transpose of the rows that turn the scene into the shape's space.
  const base = select(hit.greaterThanEqual(0), hit, int(0)).mul(PLACED_GROUPS);
  const row0 = device.placed.node.element(base).xyz;
  const row1 = device.placed.node.element(base.add(1)).xyz;
  const row2 = device.placed.node.element(base.add(2)).xyz;
  const turned = normalize(row0.mul(local.x).add(row1.mul(local.y)).add(row2.mul(local.z)));
  const facing = select(dot(turned, direction).greaterThan(0), turned.negate(), turned);
  // A way into the scene by what places it: the inverse of the rows, by their cross products, its determinant keeping which way it runs.
  const determinant = dot(row0, cross(row1, row2));
  const intoScene = (way: Three.Node<'vec3'>) =>
    normalize(
      cross(row1, row2)
        .mul(way.x)
        .add(cross(row2, row0).mul(way.y))
        .add(cross(row0, row1).mul(way.z)),
    ).mul(select(determinant.lessThan(0), float(-1), float(1)));
  const runs = intoScene(ba);
  // Which ways across the triangle its picture runs, across and down: as Three works them out where a mesh holds no tangents.
  const acrossPicture = vec2(n2.w.sub(n0.w), rest.y.sub(n0.w)).toVar();
  const downPicture = vec2(rest.x.sub(n1.w), rest.z.sub(n1.w)).toVar();
  const area = acrossPicture.x.mul(downPicture.y).sub(acrossPicture.y.mul(downPicture.x)).toVar();
  const pictured = smooth.and(first.w.lessThan(0.5)).and(area.abs().greaterThan(1e-12));
  const perArea = float(1).div(select(area.abs().greaterThan(1e-12), area, float(1)));
  const acrossWay = ba.mul(downPicture.y).sub(ca.mul(downPicture.x)).mul(perArea);
  const downWay = ca.mul(acrossPicture.x).sub(ba.mul(acrossPicture.y)).mul(perArea);
  return {
    met: vec2(best, float(hit)),
    normal: select(hit.greaterThanEqual(0), facing, vec3(0, 1, 0)),
    uv: select(hit.greaterThanEqual(0), uv, vec2(0)),
    along: select(hit.greaterThanEqual(0).and(first.w.greaterThan(0.5)), runs, vec3(0)),
    across: select(hit.greaterThanEqual(0).and(pictured), intoScene(acrossWay), vec3(0)),
    down: select(hit.greaterThanEqual(0).and(pictured), intoScene(downWay), vec3(0)),
  };
};

/** What a frame drew that tracing reads: its picture, its depth, its surfaces' directions in the camera's space, a picture of how rough they are in its `a`, one of their colours with how metal they are in its `a`, and how far each pixel moved on the screen since the frame before, as Three.js's velocity has it. */
export interface Drawn {
  readonly picture: Three.TextureNode;
  readonly depth: Three.TextureNode;
  readonly normal: (at: Three.Node<'vec2'>) => Three.Node<'vec3'>;
  readonly surfaces: Three.TextureNode;
  readonly diffuse: Three.TextureNode;
  readonly velocity: Three.TextureNode;
  /** How much of the sky all round the drawing let reach the surface drawn at `at`, as its ambient occlusion kept it: all of it where it has none. */
  readonly kept: (at: Three.Node<'vec2'>) => Three.Node<'float'>;
}

/** The camera's matrices as uniforms that follow it: from its space into the scene's and back, and its projection and that's inverse. */
const cameraOf = (camera: Three.PerspectiveCamera) => ({
  world: uniform(camera.matrixWorld),
  view: uniform(camera.matrixWorldInverse),
  projection: uniform(camera.projectionMatrix),
  projectionInverse: uniform(camera.projectionMatrixInverse),
});

/** `seed` scrambled so that neighbouring seeds give unrelated numbers, by the PCG hash: graphics hardware keeps no better randomness, and a hash of a sine, as many shaders use, repeats across neighbouring pixels in single precision. */
const scrambled = (seed: Three.Node<'uint'>) => {
  const state = seed.mul(uint(747796405)).add(uint(2891336453)).toVar();
  const word = state
    .shiftRight(state.shiftRight(uint(28)).add(uint(4)))
    .bitXor(state)
    .mul(uint(277803737))
    .toVar();
  return word.shiftRight(uint(22)).bitXor(word);
};

/** A number from 0 to 1 for the pixel drawn, the frame, and which of its numbers `draw` asks for, unrelated to any other pixel's, frame's, or draw's. */
const randomOf = (frame: Three.Node<'uint'>, draw: Three.Node<'uint'>) => {
  const pixel = scrambled(uint(screenCoordinate.x)).add(uint(screenCoordinate.y));
  return float(scrambled(scrambled(scrambled(pixel).add(frame)).add(draw))).div(4294967295);
};

/** How bright `light` is, as the eye weighs its colours, as `Steadying.brightnessOf` weighs them. */
const brightnessOf = (light: Three.Node<'vec3'>) => dot(light, vec3(0.2126, 0.7152, 0.0722));

/** A direction about `normal`, as likely as light arriving from it lights a surface facing `normal`: more often near it, seldom along the surface; from two numbers from 0 to 1. */
const cosineAbout = (
  normal: Three.Node<'vec3'>,
  first: Three.Node<'float'>,
  second: Three.Node<'float'>,
) => {
  const up = select(abs(normal.z).lessThan(0.999), vec3(0, 0, 1), vec3(1, 0, 0));
  const tangent = normalize(cross(up, normal)).toVar();
  const bitangent = cross(normal, tangent).toVar();
  const turn = first.mul(PI.mul(2)).toVar();
  const across = sqrt(second).toVar();
  return normalize(
    tangent
      .mul(cos(turn).mul(across))
      .add(bitangent.mul(sin(turn).mul(across)))
      .add(normal.mul(sqrt(float(1).sub(second)))),
  );
};

/** How many numbers each direct light takes: where it shines from and its kind, its colour as bright as it shines and how far it reaches, the way toward it and how it falls off, its cone, and whether a shadow map shadows it. */
export const LIGHT = 16;

/** The kinds of direct light, as a shader tells them apart. */
const POINT = 0;
const SPOT = 1;
const DIRECTIONAL = 2;

const lightPosition = new Three.Vector3();
const lightTarget = new Three.Vector3();
const lightToward = new Three.Vector3();

/**
 * The direct lights of `scene` as ray tracing lights and shadows with them, laid flat for a shader: every point, spot, and directional light drawn and shining. Each is where it shines from, its kind, its colour times its intensity, how far it reaches, the way toward it from where it points, for a spot or the sun, how its light falls off, a spot's cone, as the cosines of its edge and of where its penumbra begins, and whether Three.js shadows it with a shadow map, 1 or 0: its shadows on the screen are left to its map, but what it lights off the screen, which no map draws, the tracing lights and shadows itself.
 */
export const directLights = (scene: Three.Scene): Float32Array => {
  const laid: Array<number> = [];
  scene.traverseVisible((object) => {
    if (
      !(
        object instanceof Three.PointLight ||
        object instanceof Three.SpotLight ||
        object instanceof Three.DirectionalLight
      ) ||
      object.intensity <= 0
    ) {
      return;
    }
    object.getWorldPosition(lightPosition);
    const pointed =
      object instanceof Three.PointLight
        ? lightToward.set(0, 0, 0)
        : lightToward
            .copy(lightPosition)
            .sub(object.target.getWorldPosition(lightTarget))
            .normalize();
    laid.push(
      lightPosition.x,
      lightPosition.y,
      lightPosition.z,
      object instanceof Three.PointLight
        ? POINT
        : object instanceof Three.SpotLight
          ? SPOT
          : DIRECTIONAL,
      object.color.r * object.intensity,
      object.color.g * object.intensity,
      object.color.b * object.intensity,
      object instanceof Three.DirectionalLight ? 0 : object.distance,
      pointed.x,
      pointed.y,
      pointed.z,
      object instanceof Three.DirectionalLight ? 0 : object.decay,
      object instanceof Three.SpotLight ? Math.cos(object.angle) : 0,
      object instanceof Three.SpotLight ? Math.cos(object.angle * (1 - object.penumbra)) : 0,
      object.castShadow ? 1 : 0,
      0,
    );
  });
  return new Float32Array(laid);
};

/** How the scene is traced each frame: gathered and written to the device, and the passes that trace it, light and reflections as told. */
export interface Tracing {
  /** Gathers the scene as it is now and writes it to the device: once a frame, before the passes draw. */
  readonly sync: () => void;
  /** Indirect light in `rgb`, what surfaces cast on one another beyond the sky all round they are lit by already, less where they are darker than it; how much of the ambient light reaches a surface in `a`; steadied over the frames and smoothed. */
  readonly light: Option.Option<Three.PassNode>;
  /** What a surface reflects in `rgb`, weighed by how strongly it does, to be added to what it shows. */
  readonly reflections: Option.Option<Three.PassNode>;
  /** The direct light kept from each surface by what casts a shadow between it and a light, in `rgb`, to be taken from what it shows. */
  readonly shadows: Option.Option<Three.PassNode>;
  readonly dispose: () => void;
}

/** How many of a scene's pictures the tracing knows what they paint on average: the rest are taken as white. */
const PICTURES = 256;

/** How bright the picture all round a scene `shown` is on average, every way alike, without its intensity: each row weighed by how much of the sphere it covers. */
const meanOf = (shown: PathTracer.Environment): Three.Color => {
  const { width, height, data } = shown;
  const sum = [0, 0, 0];
  let weights = 0;
  for (let row = 0; row < height; row++) {
    const weight = Math.cos(((row + 0.5) / height - 0.5) * Math.PI);
    for (let column = 0; column < width; column++) {
      const at = (row * width + column) * 4;
      for (let part = 0; part < 3; part++) {
        sum[part] = (sum[part] ?? 0) + (data[at + part] ?? 0) * weight;
      }
      weights += weight;
    }
  }
  return new Three.Color(
    (sum[0] ?? 0) / Math.max(weights, 1e-9),
    (sum[1] ?? 0) / Math.max(weights, 1e-9),
    (sum[2] ?? 0) / Math.max(weights, 1e-9),
  );
};

/** A full-screen pass drawing `colour` at `resolution` of the canvas's, a picture of four numbers a pixel at half precision. */
const fullScreen = (colour: Three.Node<'vec4'>, resolution: number) => {
  const material = new Three.NodeMaterial();
  material.fragmentNode = colour;
  material.depthTest = false;
  material.depthWrite = false;
  const quad = new Three.QuadMesh(material);
  const drawn = pass(quad, quad.camera, { samples: 0, depthBuffer: false });
  drawn.setResolutionScale(resolution);
  drawn.getTexture('output').type = Three.HalfFloatType;
  return { drawn, material };
};

/**
 * `scene` traced from `camera` through its own triangles by `renderer`, as `told`, reading what each frame `drawn`: indirect light, from `told.rays` rays a pixel cast about each surface as far as the light's radius, what they meet lighting it as it is lit itself; and reflections, from a ray a pixel along the reflection, turned aside as far as the surface is rough.
 */
export const tracing = (
  renderer: Three.WebGPURenderer,
  scene: Three.Scene,
  camera: Three.PerspectiveCamera,
  drawn: Drawn,
  told: RayTracing.Scene,
): Tracing => {
  const device = onDevice();
  // Bodies bent by bones and morphs are laid at rest once and posed on the device every frame, never on the processor.
  const gathering = TracedScene.gathering({ posing: 'OnDevice' });
  const poser = Poser.make(renderer, device);
  const ambient = uniform(new Three.Color(0, 0, 0));
  // What each of the scene's pictures paints on average, as `TracedScene.meanColourOf` works it out, one texel each, white where it cannot tell.
  const meanValues = new Float32Array(PICTURES * 4).fill(1);
  const meanPicture = new Three.DataTexture(
    meanValues,
    PICTURES,
    1,
    Three.RGBAFormat,
    Three.FloatType,
  );
  meanPicture.magFilter = Three.NearestFilter;
  meanPicture.minFilter = Three.NearestFilter;
  meanPicture.needsUpdate = true;
  const means = texture(meanPicture);
  const meansKept = new WeakMap<Three.Texture, readonly [number, number, number]>();
  const meansLaid: { pictures: ReadonlyArray<Three.Texture>; known: boolean } = {
    pictures: [],
    known: false,
  };
  // The sky all round the scene, if it is a picture of numbers, as its environment shows each way, and how bright on average.
  const noSky = new Three.DataTexture(new Float32Array(4), 1, 1, Three.RGBAFormat, Three.FloatType);
  noSky.mapping = Three.EquirectangularReflectionMapping;
  noSky.needsUpdate = true;
  const around = texture(noSky);
  const aroundIntensity = uniform(0);
  const sky: { picture: Three.Texture | null; mean: Three.Color } = {
    picture: null,
    mean: new Three.Color(0, 0, 0),
  };
  /** How bright the sky all round is the way `way`, of length one, as the scene's environment shows it. */
  const shownAround = (way: Three.Node<'vec3'>) =>
    around.sample(equirectUV(way)).level(int(0)).rgb.mul(aroundIntensity);
  const frame = uniform(0, 'uint');
  // How many pixels the frame drawn is across and up, as it was drawn last.
  const drawnSize = uniform(new Three.Vector2(1, 1));
  // The direct lights it lights and shadows with, and how many there are.
  const directs = held(16);
  const directCount = uniform(0, 'int');
  const view = cameraOf(camera);
  const lights = new Three.Color();

  /** What the `index`th direct light lets fall on a surface at `position` facing `normal` that scatters `scattered` of it toward any way, as Three.js lights it, before anything shadows it: falling off with distance, and outside a spot's cone, as Three.js has it fall off, and none for the sun; the way toward it; how far a ray toward it must reach; and whether a shadow map shadows it. */
  const directFrom = (
    index: Three.Node<'int'>,
    position: Three.Node<'vec3'>,
    normal: Three.Node<'vec3'>,
    scattered: Three.Node<'vec3'>,
  ) => {
    const base = index.mul(LIGHT / 4).toVar();
    const where = directs.node.element(base).toVar();
    const shine = directs.node.element(base.add(1)).toVar();
    const pointed = directs.node.element(base.add(2)).toVar();
    const cone = directs.node.element(base.add(3)).toVar();
    const kind = int(where.w).toVar();
    const toward = where.xyz.sub(position).toVar();
    const away = toward.length().toVar();
    const direction = select(kind.equal(DIRECTIONAL), pointed.xyz, toward.div(away)).toVar();
    const falloff = float(1)
      .div(max(away.pow(pointed.w), 0.01))
      .toVar();
    const cutoff = select(
      shine.w.greaterThan(0),
      falloff.mul(float(1).sub(away.div(shine.w).pow(4)).clamp(0, 1).pow(2)),
      falloff,
    );
    const spot = select(
      kind.equal(SPOT),
      smoothstep(cone.x, cone.y, dot(direction, pointed.xyz)),
      float(1),
    );
    const reaching = select(kind.equal(DIRECTIONAL), float(1), cutoff.mul(spot));
    return {
      falling: shine.xyz
        .mul(reaching)
        .mul(max(dot(normal, direction), 0))
        .mul(scattered)
        .toVar(),
      direction,
      far: select(kind.equal(DIRECTIONAL), float(1e4), away.sub(0.05)),
      mapped: cone.z.greaterThan(0.5),
    };
  };

  /** What lights the point `point` the ray met on placed shape `placed`, its surface facing `facing` there: as drawn where the point is on the screen and nothing hides it, else its colour in the ambient light and in each direct light that reaches it, and the light it gives off. */
  const lightAt = (
    point: Three.Node<'vec3'>,
    placed: Three.Node<'int'>,
    facing: Three.Node<'vec3'>,
  ) => {
    const inView = view.view.mul(vec4(point, 1)).xyz.toVar();
    const at = getScreenPosition(inView, view.projection).toVar();
    const onScreen = at.x
      .greaterThanEqual(0)
      .and(at.x.lessThanEqual(1))
      .and(at.y.greaterThanEqual(0))
      .and(at.y.lessThanEqual(1))
      .and(inView.z.lessThan(0));
    const drawnDepth = drawn.depth.sample(at).level(int(0)).r;
    const drawnAt = getViewPosition(at, drawnDepth, view.projectionInverse);
    // What is drawn there is the point only if it lies as deep and faces the same way: the underside of a ball, hidden behind its lit front, lies almost as deep, but faces away.
    const facingInView = view.view.mul(vec4(facing, 0)).xyz;
    const shown = onScreen
      .and(abs(drawnAt.z.sub(inView.z)).lessThan(abs(inView.z).mul(0.03).add(0.05)))
      .and(dot(normalize(drawn.normal(at)), facingInView).greaterThan(0.5));
    const base = placed.mul(PLACED_GROUPS);
    // Its colour, times what its picture paints on average where a picture paints it, as nothing off the screen shows the picture itself.
    const painting = device.placed.node.element(base.add(6));
    const painted = painting.x
      .greaterThan(0.5)
      .and(device.placed.node.element(base.add(5)).x.sub(1).abs().greaterThan(0.5));
    const mean = means.sample(vec2(painting.y.add(0.5).div(PICTURES), 0.5)).level(int(0)).xyz;
    const colour = device.placed.node
      .element(base.add(3))
      .xyz.mul(select(painted.and(painting.y.lessThan(PICTURES)), mean, vec3(1)));
    const glow = device.placed.node.element(base.add(4)).xyz;
    // Off the screen, lit as Three.js lights a matte surface by each direct light that reaches it, as nothing draws it there: a ray toward each light tells whether anything casting a shadow is in the way.
    const direct = vec3(0).toVar();
    If(shown.not(), () => {
      const from = point.add(facing.mul(0.002)).toVar();
      Loop(directCount, ({ i }) => {
        const { falling, direction, far } = directFrom(i, point, facing, colour.div(PI));
        If(max(falling.x, max(falling.y, falling.z)).greaterThan(1e-4), () => {
          const met = trace(device, from, direction, far, 'Casting');
          If(met.y.lessThan(0), () => {
            direct.addAssign(falling);
          });
        });
      });
    });
    return select(
      shown,
      drawn.picture.sample(at).level(int(0)).rgb,
      colour.mul(ambient).add(glow).add(direct),
    );
  };

  /** The middle of the pixel of the frame drawn that `at`, a point of this pass's own coarser picture, falls in: where a surface's depth and its place are read alike, so a surface seen at a slant is never placed behind itself. */
  const drawnPixelAt = (at: Three.Node<'vec2'>) =>
    at.mul(drawnSize).floor().add(0.5).div(drawnSize);

  /** Where the surface drawn at `at` is in the scene, which way it faces there, and where a ray leaving it starts, a little off it so it does not meet itself. */
  const surfaceAt = (at: Three.Node<'vec2'>, depth: Three.Node<'float'>) => {
    const inView = getViewPosition(at, depth, view.projectionInverse).toVar();
    const position = view.world.mul(vec4(inView, 1)).xyz.toVar();
    const normal = normalize(view.world.mul(vec4(drawn.normal(at), 0)).xyz).toVar();
    const origin = position.add(normal.mul(abs(inView.z).mul(0.002).add(0.002))).toVar();
    return { inView, position, normal, origin };
  };

  // Where the camera looked from a frame ago, and how many pixels across and up the light is traced.
  const viewBefore = uniform(new Three.Matrix4());
  const lookedFrom = new Three.Matrix4();
  const tracedSize = uniform(new Three.Vector2(1, 1));

  /** What the frame drew at `at`, a point of the traced light's picture: whether anything is there, where it is in the scene, how far it lies from the camera, which way it faces in the camera's space, and where it was on the screen a frame ago. */
  const drawnAt = (at: Three.Node<'vec2'>) => {
    const on = drawnPixelAt(at).toVar();
    const depth = drawn.depth.sample(on).level(int(0)).r.toVar();
    const inView = getViewPosition(on, depth, view.projectionInverse).toVar();
    const moved = drawn.velocity.sample(on).level(int(0)).xy;
    return {
      somewhere: depth.lessThan(1),
      position: view.world.mul(vec4(inView, 1)).xyz,
      lying: inView.z.negate(),
      // Of length one: where a pixel is multisampled across an edge, the ways its samples face are averaged, shorter.
      facing: normalize(drawn.normal(on)),
      // As Three.js's velocity has it, the screen's up runs against the picture's.
      before: at.sub(moved.mul(vec2(0.5, -0.5))),
    };
  };

  /**
   * The light traced each frame, `traced`, steadied over the frames as `Steadying.steadied` steadies it and smoothed as `Denoising.denoised` smooths a photograph: each pixel's light added to what the frames before held where its surface was a frame ago, in two pictures kept from the frame before, one of the light and one of how many frames, how far the surface lay, and its brightness and brightness squared as they add up; let go of where another surface lay there; then blurred, each time twice as far apart, each neighbour weighed by how it faces, how far it lies, and how bright it is beside how far its brightness strays.
   */
  const steadiedOf = (traced: Three.PassNode) => {
    const keptOf = () => {
      const target = new Three.RenderTarget(1, 1, {
        depthBuffer: false,
        type: Three.HalfFloatType,
        minFilter: Three.NearestFilter,
        magFilter: Three.NearestFilter,
      });
      renderer.initRenderTarget(target);
      return target;
    };
    const lightBefore = keptOf();
    const heldBefore = keptOf();
    const litBefore = texture(lightBefore.texture);
    const heldThen = texture(heldBefore.texture);
    const now = traced.getTextureNode();

    /** What the frames before held at the surface drawn at `at`, as its four nearest pixels a frame ago weigh, those that held another surface left out: how much they weigh together, and what each of `pictures` held there, by its weight. */
    const followed = (at: Three.Node<'vec2'>) => {
      const here = drawnAt(at);
      // How far this surface lay from where the camera was a frame ago.
      const expected = viewBefore.mul(vec4(here.position, 1)).z.negate().toVar();
      const corner = here.before.mul(tracedSize).sub(0.5).toVar();
      const base = floor(corner).toVar();
      const share = fract(corner).toVar();
      const taps = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([across = 0, up = 0]) => {
        const pixel = base.add(vec2(across, up));
        const tapAt = pixel.add(0.5).div(tracedSize).toVar();
        const held = heldThen.sample(tapAt).level(int(0));
        const same = pixel.x
          .greaterThanEqual(0)
          .and(pixel.y.greaterThanEqual(0))
          .and(pixel.x.lessThan(tracedSize.x))
          .and(pixel.y.lessThan(tracedSize.y))
          .and(held.x.greaterThan(0))
          .and(abs(held.y.sub(expected)).lessThanEqual(expected.mul(Steadying.FOLLOWED)));
        const weight = (across === 0 ? float(1).sub(share.x) : share.x).mul(
          up === 0 ? float(1).sub(share.y) : share.y,
        );
        return { at: tapAt, weight: select(same, weight, float(0)).toVar() };
      });
      const total = taps
        .reduce<Three.Node<'float'>>((sum, tap) => sum.add(tap.weight), float(0))
        .toVar();
      const kept = (picture: Three.TextureNode) =>
        taps
          .reduce<Three.Node<'vec4'>>(
            (sum, tap) => sum.add(picture.sample(tap.at).level(int(0)).mul(tap.weight)),
            vec4(0),
          )
          .div(max(total, 1e-6));
      // Held as one, or let go of: a frame alone.
      const frames = select(
        total.greaterThan(0.01),
        min(kept(heldThen).x.add(1), Steadying.MOST),
        float(1),
      ).toVar();
      return { here, frames, kept };
    };

    const lightNow = Fn(() => {
      const at = uv();
      const result = vec4(0, 0, 0, 1).toVar();
      If(drawnAt(at).somewhere, () => {
        const { frames, kept } = followed(at);
        result.assign(mix(kept(litBefore), now.sample(at).level(int(0)), float(1).div(frames)));
      });
      return result;
    })();
    const steadyLight = fullScreen(lightNow, told.resolution);

    const heldNow = Fn(() => {
      const at = uv();
      const result = vec4(0).toVar();
      If(drawnAt(at).somewhere, () => {
        const { here, frames, kept } = followed(at);
        const bright = brightnessOf(now.sample(at).level(int(0)).rgb).toVar();
        const before = kept(heldThen);
        const share = float(1).div(frames);
        result.assign(
          vec4(
            frames,
            here.lying,
            mix(before.z, bright, share),
            mix(before.w, bright.mul(bright), share),
          ),
        );
      });
      return result;
    })();
    const steadyHeld = fullScreen(heldNow, told.resolution);
    const held = steadyHeld.drawn.getTextureNode();

    /** One blur of the light `from`, `step` pixels apart. */
    const blur = (from: Three.TextureNode, step: number) =>
      Fn(() => {
        const at = uv();
        const here = from.sample(at).level(int(0)).toVar();
        const mine = held.sample(at).level(int(0)).toVar();
        const result = vec4(here).toVar();
        If(mine.x.greaterThan(0), () => {
          const facing = drawnAt(at).facing.toVar();
          const variance = select(
            mine.x.lessThan(Steadying.TELLING),
            float(Steadying.UNTOLD),
            max(mine.w.sub(mine.z.mul(mine.z)), 0),
          );
          const deviation = sqrt(variance).toVar();
          const bright = brightnessOf(here.rgb).toVar();
          const total = float(0).toVar();
          const sum = vec4(0).toVar();
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const tapAt = at.add(vec2(dx * step, dy * step).div(tracedSize)).toVar();
              const other = held.sample(tapAt).level(int(0));
              If(
                tapAt.x
                  .greaterThanEqual(0)
                  .and(tapAt.y.greaterThanEqual(0))
                  .and(tapAt.x.lessThanEqual(1))
                  .and(tapAt.y.lessThanEqual(1))
                  .and(other.x.greaterThan(0)),
                () => {
                  const there = from.sample(tapAt).level(int(0)).toVar();
                  const alike = max(facing.dot(drawnAt(tapAt).facing), 0);
                  const weight = float(
                    (Denoising.KERNEL[dx + 2] ?? 0) * (Denoising.KERNEL[dy + 2] ?? 0),
                  )
                    .mul(pow(alike, Denoising.FACING))
                    .mul(
                      exp(
                        abs(mine.y.sub(other.y))
                          .negate()
                          .div(mine.y.mul(Denoising.LYING * Math.hypot(dx, dy) * step).add(1e-6)),
                      ),
                    )
                    .mul(
                      exp(
                        abs(bright.sub(brightnessOf(there.rgb)))
                          .negate()
                          .div(deviation.mul(Denoising.BRIGHTNESS).add(1e-6)),
                      ),
                    )
                    .toVar();
                  total.addAssign(weight);
                  sum.addAssign(there.mul(weight));
                },
              );
            }
          }
          // Where no neighbour weighs anything, not even the pixel itself, it is left as it is.
          result.assign(select(total.greaterThan(1e-12), sum.div(max(total, 1e-12)), here));
        });
        return result;
      })();
    const blurs = Array.from({ length: Steadying.ITERATIONS }).reduce<
      ReadonlyArray<ReturnType<typeof fullScreen>>
    >((made, _, iteration) => {
      const from = made.at(-1)?.drawn.getTextureNode() ?? steadyLight.drawn.getTextureNode();
      return [...made, fullScreen(blur(from, 1 << iteration), told.resolution)];
    }, []);

    /** What `from` drew last frame, kept in `into`, at its size. */
    const keep = (from: Three.PassNode, into: Three.RenderTarget) => {
      const { width, height } = from.renderTarget;
      if (into.width !== width || into.height !== height) {
        into.setSize(width, height);
        renderer.initRenderTarget(into);
      }
      renderer.copyTextureToTexture(from.getTexture('output'), into.texture);
    };
    const drawnOnce = { yet: false };
    return {
      steadied: blurs.at(-1) ?? steadyLight,
      passes: [steadyLight, steadyHeld, ...blurs],
      /** Keeps what the last frame steadied for this one to follow: once a frame, before the passes draw. */
      keep: () => {
        if (drawnOnce.yet) {
          keep(steadyLight.drawn, lightBefore);
          keep(steadyHeld.drawn, heldBefore);
        }
        drawnOnce.yet = true;
        tracedSize.value.set(traced.renderTarget.width, traced.renderTarget.height);
      },
      dispose: () => {
        lightBefore.dispose();
        heldBefore.dispose();
      },
    };
  };

  const light = Option.map(told.light, ({ strength, occlusion, radius }) => {
    const shade = Fn(() => {
      const at = drawnPixelAt(uv()).toVar();
      const depth = drawn.depth.sample(at).r.toVar();
      const result = vec4(0, 0, 0, 1).toVar();
      If(depth.lessThan(1), () => {
        const { origin, normal } = surfaceAt(at, depth);
        const occluded = float(0).toVar();
        const gathered = vec3(0).toVar();
        const replaced = vec3(0).toVar();
        Loop(told.rays, ({ i }) => {
          const draw = uint(i).mul(uint(2));
          const direction = cosineAbout(
            normal,
            randomOf(frame, draw),
            randomOf(frame, draw.add(uint(1))),
          ).toVar();
          const hit = traceFacing(device, origin, direction, float(radius));
          const met = hit.met.toVar();
          If(met.y.greaterThanEqual(0), () => {
            // What lies near shades far more than what lies across the room: the nearer, the more, falling away to nothing at the radius.
            const away = float(1).sub(met.x.div(radius));
            occluded.addAssign(away.mul(away));
            gathered.addAssign(lightAt(origin.add(direction.mul(met.x)), int(met.y), hit.normal));
            replaced.addAssign(shownAround(direction));
          });
        });
        const reaching = max(float(1).sub(occluded.div(told.rays).mul(occlusion)), 0).toVar();
        // What the rays meet lights the surface instead of the sky all round that way, which lights what is drawn already, as much of it as the drawing's occlusion and this one let reach: lighter, it adds to what is shown, and darker, it takes from it, never more than the sky gave.
        const sky = replaced.mul(reaching).mul(drawn.kept(at));
        result.assign(vec4(gathered.sub(sky).div(told.rays).mul(strength), reaching));
      });
      return result;
    })();
    const traced = fullScreen(shade, told.resolution);
    return { traced, ...steadiedOf(traced.drawn) };
  });

  const reflections = Option.map(told.reflections, ({ strength, distance }) => {
    const shade = Fn(() => {
      const at = drawnPixelAt(uv()).toVar();
      const depth = drawn.depth.sample(at).r.toVar();
      const result = vec4(0).toVar();
      If(depth.lessThan(1), () => {
        const { origin, normal, position } = surfaceAt(at, depth);
        const coloured = drawn.diffuse.sample(at).level(int(0)).toVar();
        const rough = drawn.surfaces.sample(at).level(int(0)).a.toVar();
        const toward = normalize(position.sub(view.world.mul(vec4(0, 0, 0, 1)).xyz)).toVar();
        const mirrored = reflect(toward, normal).toVar();
        // Rougher, the reflection is turned further aside, toward any direction about the surface.
        const direction = normalize(
          mix(
            mirrored,
            cosineAbout(normal, randomOf(frame, uint(64)), randomOf(frame, uint(65))),
            rough.mul(rough),
          ),
        ).toVar();
        const hit = traceFacing(device, origin, direction, float(distance));
        const met = hit.met.toVar();
        If(met.y.greaterThanEqual(0), () => {
          const facing = max(dot(toward.negate(), normal), 0);
          const base = mix(vec3(0.04), coloured.rgb, coloured.a).toVar();
          const fresnel = base.add(
            vec3(1)
              .sub(base)
              .mul(pow(float(1).sub(facing), 5)),
          );
          // Weighed by how much a surface facing so reflects, and less the rougher it is, as Three's screen-space reflections are: what it meets there instead of the sky all round, which what it shows reflects already, so it is added to what it shows, and where it meets something darker than the sky, taken from it.
          const weight = fresnel.mul(float(1).sub(rough)).mul(strength);
          result.assign(
            vec4(
              lightAt(origin.add(direction.mul(met.x)), int(met.y), hit.normal)
                .sub(shownAround(direction))
                .mul(weight),
              1,
            ),
          );
        });
      });
      return result;
    })();
    return fullScreen(shade, told.resolution);
  });

  const shadows = Option.map(told.shadows, ({ strength }) => {
    const shade = Fn(() => {
      const at = drawnPixelAt(uv()).toVar();
      const depth = drawn.depth.sample(at).r.toVar();
      const kept = vec3(0).toVar();
      If(depth.lessThan(1), () => {
        const { origin, normal, position } = surfaceAt(at, depth);
        const coloured = drawn.diffuse.sample(at).level(int(0)).toVar();
        // What the surface scatters of the light falling on it, as Three.js lights it: its colour, less as it is metal.
        const scattered = coloured.rgb.mul(float(1).sub(coloured.a)).div(PI).toVar();
        Loop(directCount, ({ i }) => {
          const { falling, direction, far, mapped } = directFrom(i, position, normal, scattered);
          // A light a shadow map shadows is left to its map.
          If(mapped.not().and(max(falling.x, max(falling.y, falling.z)).greaterThan(1e-4)), () => {
            const met = trace(device, origin, direction, far, 'Casting');
            If(met.y.greaterThanEqual(0), () => {
              kept.addAssign(falling);
            });
          });
        });
      });
      return vec4(kept.mul(strength), 1);
    })();
    // A shadow's edge is sharp: it is traced at the whole resolution.
    return fullScreen(shade, 1);
  });

  // The passes that read the scene laid out on the device, and every pass.
  const tracers = [
    ...Option.toArray(Option.map(light, ({ traced }) => traced)),
    ...Option.toArray(reflections),
    ...Option.toArray(shadows),
  ];
  const passes = [
    ...tracers,
    ...Option.toArray(light).flatMap(({ passes: steadying }) => steadying),
  ];
  return {
    sync: () => {
      const flat = gathering.gather(scene, camera);
      // What each picture paints on average, laid again when the pictures are others, or while one is not yet known.
      if (
        !meansLaid.known ||
        flat.pictures.length !== meansLaid.pictures.length ||
        flat.pictures.some((picture, index) => picture !== meansLaid.pictures[index])
      ) {
        meansLaid.pictures = flat.pictures;
        meansLaid.known = flat.pictures
          .slice(0, PICTURES)
          .every(
            (picture) => meansKept.has(picture) || Option.isSome(TracedScene.meanColourOf(picture)),
          );
        meanValues.fill(1);
        flat.pictures.slice(0, PICTURES).forEach((picture, index) => {
          // Kept once known; a picture not yet at hand, such as one still loading, is asked again when the pictures change.
          const known = Option.orElse(Option.fromNullishOr(meansKept.get(picture)), () =>
            TracedScene.meanColourOf(picture),
          );
          Option.map(known, (mean) => meansKept.set(picture, mean));
          meanValues.set([...Option.getOrElse(known, () => [1, 1, 1] as const), 1], index * 4);
        });
        meanPicture.needsUpdate = true;
      }
      const shining = directLights(scene);
      const grew = [device.write(flat), directs.write(shining)].some(Boolean);
      if (grew) {
        // A grown buffer is a new one: the passes reading it are built again for it.
        for (const { material } of tracers) material.needsUpdate = true;
      }
      poser.pose(flat);
      // Where the camera looks from now, and where it looked from a frame ago.
      camera.updateMatrixWorld();
      viewBefore.value.copy(lookedFrom);
      lookedFrom.copy(camera.matrixWorldInverse);
      Option.map(light, ({ keep }) => keep());
      directCount.value = shining.length / LIGHT;
      // What lights a surface off the screen: the sky all round, as bright as it is on average every way, and the scene's ambient and hemisphere lights, the hemisphere's sky and ground alike.
      if (scene.environment !== sky.picture) {
        sky.picture = scene.environment;
        const shown = PathTracer.lightingOf(scene).environment;
        around.value =
          Option.isSome(shown) && scene.environment !== null ? scene.environment : noSky;
        sky.mean = Option.match(shown, {
          onNone: () => new Three.Color(0, 0, 0),
          onSome: meanOf,
        });
      }
      aroundIntensity.value = around.value === noSky ? 0 : scene.environmentIntensity;
      lights.copy(sky.mean).multiplyScalar(aroundIntensity.value);
      // An ambient or hemisphere light's colour times its intensity is the light falling on a surface, as Three and `PathTracer` have it: what the surface gives back is its colour times that over π.
      scene.traverseVisible((object) => {
        if (object instanceof Three.AmbientLight) {
          lights.r += (object.color.r * object.intensity) / Math.PI;
          lights.g += (object.color.g * object.intensity) / Math.PI;
          lights.b += (object.color.b * object.intensity) / Math.PI;
        } else if (object instanceof Three.HemisphereLight) {
          lights.r += (((object.color.r + object.groundColor.r) / 2) * object.intensity) / Math.PI;
          lights.g += (((object.color.g + object.groundColor.g) / 2) * object.intensity) / Math.PI;
          lights.b += (((object.color.b + object.groundColor.b) / 2) * object.intensity) / Math.PI;
        }
      });
      ambient.value.copy(lights);
      drawnSize.value.set(drawn.depth.value.width, drawn.depth.value.height);
      frame.value = (frame.value + 1) % 65536;
    },
    light: Option.map(light, ({ steadied }) => steadied.drawn),
    reflections: Option.map(reflections, ({ drawn: traced }) => traced),
    shadows: Option.map(shadows, ({ drawn: traced }) => traced),
    dispose: () => {
      noSky.dispose();
      meanPicture.dispose();
      for (const { drawn: traced, material } of passes) {
        traced.dispose();
        material.dispose();
      }
      Option.map(light, ({ dispose }) => dispose());
    },
  };
};

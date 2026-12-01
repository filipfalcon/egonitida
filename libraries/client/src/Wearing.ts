import { Data, Effect } from 'effect';
import * as Three from 'three/webgpu';

/**
 * A model of its own put on a body: what is delivered apart from a figure but skinned to a skeleton of the same bone names, such as a hair cut as strands, so a cut is swapped or groomed again without the body. Each of its skinned meshes is bound to the body's own bones, keeping the bind it was delivered with, and hung in the body where its own model hangs it, so it rides the body as the body is posed, and is drawn, fitted and shaded as a part of it.
 */

/** The body lacks a bone a worn mesh is skinned to, or the part a worn mesh hangs in: each one absent, by name. */
export class Unworn extends Data.TaggedError('Unworn')<{
  readonly absent: ReadonlyArray<string>;
}> {}

/**
 * `worn` put on `body`: each skinned mesh of `worn` bound to `body`'s bones of the names of its own, and each of its meshes and lines hung in the object of `body` named as the one it hangs in, skinned or not, as glTF's loader delivers skinned lines, such as a cut's strands, unskinned; what is worn, which leaves `worn`. Fails with `Unworn`, wearing nothing, if `body` lacks a bone or a part any of them needs.
 */
export const wear = (
  body: Three.Object3D,
  worn: Three.Object3D,
): Effect.Effect<ReadonlyArray<Three.Mesh | Three.Line>, Unworn> =>
  Effect.suspend(() => {
    const bones = new Map<string, Three.Bone>();
    body.traverse((part) => {
      if (part instanceof Three.Bone && !bones.has(part.name)) {
        bones.set(part.name, part);
      }
    });
    const drawn: Array<Three.Mesh | Three.Line> = [];
    worn.traverse((part) => {
      if (part instanceof Three.Mesh || part instanceof Three.Line) {
        drawn.push(part);
      }
    });
    const absent = new Set<string>();
    const placed = drawn.map((part) => {
      const own =
        part instanceof Three.SkinnedMesh
          ? part.skeleton.bones.flatMap((bone) => {
              const found = bones.get(bone.name);
              if (found === undefined) {
                absent.add(bone.name);
                return [];
              }
              return [found];
            })
          : [];
      const name = part.parent?.name ?? '';
      const parent = part.parent === worn ? body : body.getObjectByName(name);
      if (parent === undefined) {
        absent.add(name);
      }
      return { part, own, parent };
    });
    if (absent.size > 0) {
      return Effect.fail(new Unworn({ absent: [...absent] }));
    }
    for (const { part, own, parent } of placed) {
      if (part instanceof Three.SkinnedMesh) {
        part.bind(new Three.Skeleton(own, part.skeleton.boneInverses), part.bindMatrix);
      }
      parent?.add(part);
    }
    return Effect.succeed(drawn);
  });

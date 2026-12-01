import { describe, expect, it } from '@effect/vitest';
import { Effect, Exit } from 'effect';
import * as Three from 'three/webgpu';
import * as Wearing from '#src/Wearing';

/**
 * A model as glTF delivers one: a group holding a skeleton of `names`, each bone half a metre above the last, and a mesh `mesh` of one point skinned to the last bone, hung in a group `Hung` beside the skeleton.
 */
const model = (names: ReadonlyArray<string>, mesh: string) => {
  const scene = new Three.Group();
  const hung = new Three.Group();
  hung.name = 'Hung';
  scene.add(hung);
  const bones = names.map((name) => {
    const bone = new Three.Bone();
    bone.name = name;
    bone.position.set(0, 0.5, 0);
    return bone;
  });
  bones.forEach((bone, at) => {
    (bones[at - 1] ?? scene).add(bone);
  });
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute([0, 1, 0], 3));
  geometry.setAttribute(
    'skinIndex',
    new Three.Uint16BufferAttribute([names.length - 1, 0, 0, 0], 4),
  );
  geometry.setAttribute('skinWeight', new Three.Float32BufferAttribute([1, 0, 0, 0], 4));
  const skinned = new Three.SkinnedMesh(geometry, new Three.MeshBasicNodeMaterial());
  skinned.name = mesh;
  hung.add(skinned);
  scene.updateMatrixWorld(true);
  skinned.bind(new Three.Skeleton(bones));
  return { scene, bones, skinned };
};

describe('Wearing', () => {
  it.effect(
    'binds what is worn to the body’s own bones, of the same names, and hangs it where it hung',
    () =>
      Effect.gen(function* () {
        const body = model(['root', 'head'], 'Body');
        const hair = model(['root', 'head'], 'HairStrands');
        const inverses = hair.skinned.skeleton.boneInverses;
        const worn = yield* Wearing.wear(body.scene, hair.scene);
        expect(worn).toEqual([hair.skinned]);
        expect(hair.skinned.skeleton.bones).toEqual(body.bones);
        expect(hair.skinned.skeleton.boneInverses).toBe(inverses);
        expect(hair.skinned.parent).toBe(body.scene.getObjectByName('Hung'));
      }),
  );

  it.effect(
    'hangs what is worn unskinned where it hung too, as glTF delivers skinned lines such as strands',
    () =>
      Effect.gen(function* () {
        const body = model(['root', 'head'], 'Body');
        const hair = model(['root', 'head'], 'HairGuides');
        const strands = new Three.LineSegments(
          new Three.BufferGeometry(),
          new Three.LineBasicNodeMaterial(),
        );
        strands.name = 'HairStrands';
        hair.scene.add(strands);
        const worn = yield* Wearing.wear(body.scene, hair.scene);
        expect(worn).toEqual([hair.skinned, strands]);
        expect(strands.parent).toBe(body.scene);
        expect(body.scene.getObjectByName('HairStrands')).toBe(strands);
      }),
  );

  it.effect('follows the body’s bones once worn', () =>
    Effect.gen(function* () {
      const body = model(['root', 'head'], 'Body');
      const hair = model(['root', 'head'], 'HairStrands');
      yield* Wearing.wear(body.scene, hair.scene);
      body.bones[1]?.position.set(0, 0.5, 0.25);
      body.scene.updateMatrixWorld(true);
      hair.skinned.skeleton.update();
      const moved = new Three.Vector3();
      hair.skinned.getVertexPosition(0, moved);
      expect(moved.z).toBeCloseTo(0.25);
    }),
  );

  it.effect(
    'wears nothing, and names what the body lacks, if the body lacks a bone or a part',
    () =>
      Effect.gen(function* () {
        const body = model(['root'], 'Body');
        const hair = model(['root', 'head'], 'HairStrands');
        const exit = yield* Effect.exit(Wearing.wear(body.scene, hair.scene));
        expect(exit).toStrictEqual(Exit.fail(new Wearing.Unworn({ absent: ['head'] })));
        expect(hair.skinned.parent?.parent).toBe(hair.scene);
      }),
  );
});

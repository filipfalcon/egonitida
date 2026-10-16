import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import * as Three from 'three/webgpu';
import * as SkinShading from '#src/SkinShading.ts';

describe('SkinShading.fit', () => {
  it.effect(
    'draws as skin what is skin, keeping how it is painted and how rough, and leaves the rest',
    () =>
      Effect.gen(function* () {
        const painted = new Three.Texture();
        const skin = new Three.MeshStandardMaterial({ name: 'skin', map: painted, roughness: 0.6 });
        const kit = new Three.MeshStandardMaterial({ name: 'kit' });
        const body = new Three.Mesh(new Three.BufferGeometry(), skin);
        const face = new Three.Mesh(new Three.BufferGeometry(), [skin, kit]);
        const model = new Three.Group().add(body, face);

        yield* SkinShading.fit(model, (material) => material.name === 'skin');

        expect(body.material).toBeInstanceOf(SkinShading.SkinMaterial);
        if (!(body.material instanceof SkinShading.SkinMaterial) || !Array.isArray(face.material)) {
          return;
        }
        expect(body.material.map).toBe(painted);
        expect(body.material.roughness).toBeCloseTo(0.6, 6);
        // One skin for every mesh it was on.
        expect(face.material[0]).toBe(body.material);
        expect(face.material[1]).toBe(kit);
      }),
  );

  it.effect(
    'casts its shadow with the side it is drawn with, so the shadow map tells how deep under its lit side skin lies',
    () =>
      Effect.gen(function* () {
        const front = new Three.MeshStandardMaterial({ name: 'skin' });
        const both = new Three.MeshStandardMaterial({ name: 'skin', side: Three.DoubleSide });
        const body = new Three.Mesh(new Three.BufferGeometry(), front);
        const ear = new Three.Mesh(new Three.BufferGeometry(), both);
        const model = new Three.Group().add(body, ear);

        yield* SkinShading.fit(model, (material) => material.name === 'skin');

        expect(body.material).toBeInstanceOf(SkinShading.SkinMaterial);
        expect(ear.material).toBeInstanceOf(SkinShading.SkinMaterial);
        if (Array.isArray(body.material) || Array.isArray(ear.material)) {
          return;
        }
        expect(body.material.shadowSide).toEqual(Three.FrontSide);
        expect(ear.material.shadowSide).toEqual(Three.DoubleSide);
      }),
  );
});

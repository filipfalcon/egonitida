import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import * as Three from 'three/webgpu';
import * as ClothShading from '#src/ClothShading.ts';

describe('ClothShading.fit', () => {
  it.effect(
    'gives what is cloth a sheen, as Three’s physical material holds one, keeping how it is painted, and leaves the rest',
    () =>
      Effect.gen(function* () {
        const painted = new Three.Texture();
        const jersey = new Three.MeshStandardMaterial({
          name: 'jersey',
          map: painted,
          roughness: 0.9,
        });
        const skin = new Three.MeshStandardMaterial({ name: 'skin' });
        const body = new Three.Mesh(new Three.BufferGeometry(), [jersey, skin]);
        const sleeve = new Three.Mesh(new Three.BufferGeometry(), jersey);
        const model = new Three.Group().add(body, sleeve);

        yield* ClothShading.fit(model, (material) => material.name === 'jersey', {
          sheen: 0.4,
          colour: new Three.Color(1, 1, 1),
          roughness: 0.5,
        });

        expect(sleeve.material).toBeInstanceOf(Three.MeshPhysicalMaterial);
        if (
          !(sleeve.material instanceof Three.MeshPhysicalMaterial) ||
          !Array.isArray(body.material)
        ) {
          return;
        }
        expect(sleeve.material.map).toBe(painted);
        expect(sleeve.material.roughness).toBeCloseTo(0.9, 6);
        expect(sleeve.material.sheen).toBeCloseTo(0.4, 6);
        expect(sleeve.material.sheenRoughness).toBeCloseTo(0.5, 6);
        expect(body.material[0]).toBe(sleeve.material);
        expect(body.material[1]).toBe(skin);
      }),
  );

  it.effect(
    'tints the sheen as its fibres are painted, its own colour and picture, as a fabric’s fibres scatter light their own colour',
    () =>
      Effect.gen(function* () {
        const painted = new Three.Texture();
        const jersey = new Three.MeshStandardMaterial({
          name: 'jersey',
          map: painted,
          color: new Three.Color(0.9, 0.2, 0.1),
        });
        const shirt = new Three.Mesh(new Three.BufferGeometry(), jersey);

        yield* ClothShading.fit(shirt, () => true, {
          sheen: 0.2,
          colour: 'Painted',
          roughness: 0.5,
        });

        expect(shirt.material).toBeInstanceOf(Three.MeshPhysicalMaterial);
        if (!(shirt.material instanceof Three.MeshPhysicalMaterial)) {
          return;
        }
        expect(shirt.material.sheenColor.r).toBeCloseTo(0.9, 6);
        expect(shirt.material.sheenColor.g).toBeCloseTo(0.2, 6);
        expect(shirt.material.sheenColorMap).toBe(painted);
      }),
  );
});

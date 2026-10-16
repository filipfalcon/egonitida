import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import * as Three from 'three/webgpu';
import * as ClearShading from '#src/ClearShading.ts';

describe('ClearShading.fit', () => {
  it.effect(
    'draws what is clear as its shine alone over what shows through it, as smooth and as see-through as it was, and leaves the rest',
    () =>
      Effect.gen(function* () {
        const cornea = new Three.MeshPhysicalMaterial({
          name: 'cornea',
          transparent: true,
          opacity: 0.02,
          roughness: 0.03,
          ior: 1.376,
        });
        const iris = new Three.MeshStandardMaterial({ name: 'iris' });
        const eye = new Three.Mesh(new Three.BufferGeometry(), [iris, cornea]);
        const model = new Three.Group().add(eye);

        yield* ClearShading.fit(model, (material) => material.name === 'cornea');

        if (!Array.isArray(eye.material)) {
          return;
        }
        const [kept, clear] = eye.material;
        expect(kept).toBe(iris);
        expect(clear).toBeInstanceOf(ClearShading.ClearMaterial);
        if (!(clear instanceof ClearShading.ClearMaterial)) {
          return;
        }
        expect(clear.roughness).toBeCloseTo(0.03, 6);
        expect(clear.ior).toBeCloseTo(1.376, 5);
        expect(clear.opacity).toBeCloseTo(0.02, 6);
        expect(clear.transparent).toBe(true);
        // No colour of its own: only its shine is added over what shows through.
        expect(clear.color.getHex()).toBe(0);
        expect(clear.premultipliedAlpha).toBe(true);
      }),
  );
});

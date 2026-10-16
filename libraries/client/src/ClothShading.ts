import { Effect } from 'effect';
import * as Three from 'three/webgpu';

/**
 * Cloth drawn with the sheen of its fibres, as Three's physical material draws it: a standard material made a physical one, everything it held kept, with a sheen, which a game draws as Three does and a photograph traces as `Sheen` has it. A model that holds its sheen itself, as glTF's `KHR_materials_sheen` writes it, needs none of this: Three loads it so.
 */

/** A sheen as Three's physical material holds it: how much, its colour, or the cloth's own colour and picture, as `'Painted'`, as a fabric's fibres scatter light their own colour, and how rough, each from nothing to a whole. */
export interface Told {
  readonly sheen: number;
  readonly colour: Three.Color | 'Painted';
  readonly roughness: number;
}

/** Every material of `model`'s meshes that `isCloth` takes for cloth, given the sheen `told`, keeping all it held. */
export const fit = (
  model: Three.Object3D,
  isCloth: (material: Three.Material) => boolean,
  told: Told,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const fitted = new Map<Three.Material, Three.Material>();
    const clothed = (material: Three.Material): Three.Material => {
      if (!isCloth(material) || !(material instanceof Three.MeshStandardMaterial)) {
        return material;
      }
      const known = fitted.get(material);
      if (known !== undefined) {
        return known;
      }
      const cloth = new Three.MeshPhysicalMaterial();
      // All a standard material holds, as a standard material copies it: a physical one's own copy would read what it does not hold.
      Three.MeshStandardMaterial.prototype.copy.call(cloth, material);
      cloth.sheen = told.sheen;
      if (told.colour === 'Painted') {
        cloth.sheenColor.copy(material.color);
        cloth.sheenColorMap = material.map;
      } else {
        cloth.sheenColor.copy(told.colour);
      }
      cloth.sheenRoughness = told.roughness;
      fitted.set(material, cloth);
      return cloth;
    };
    model.traverse((part) => {
      if (part instanceof Three.Mesh) {
        part.material = Array.isArray(part.material)
          ? part.material.map(clothed)
          : clothed(part.material);
      }
    });
  });

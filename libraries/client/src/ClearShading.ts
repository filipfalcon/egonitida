import { Effect } from 'effect';
import * as Three from 'three/webgpu';

/**
 * What is clear, as a cornea or a pane is, drawn as light meets it: its shine, off its smooth surface, added whole over what shows through it, and what shows through dimmed only as much as it is not see-through. Three draws a see-through material's shine as see-through as the rest of it, so a cornea all but invisible would catch none of the sun; drawn so, it catches it, as an eye does. A photograph traces it alike, as `TracedScene` gathers what is clear.
 */

/** A physical material for what is clear: no colour of its own, its shine added whole, what is behind it showing through as much as it is see-through. */
export class ClearMaterial extends Three.MeshPhysicalNodeMaterial {
  constructor() {
    super();
    this.color.setRGB(0, 0, 0);
    this.transparent = true;
    this.premultipliedAlpha = true;
    this.depthWrite = false;
  }

  /** Its shine, with no colour of its own beneath it, is already as it is added over what shows through: nothing more is taken off it. */
  override setupPremultipliedAlpha(_builder: Three.NodeBuilder, output: Three.Node): Three.Node {
    return output;
  }
}

/** Every material of `model`'s meshes that `isClear` takes for clear, drawn as `ClearMaterial` draws it, as smooth, as see-through, and bending light as it did. */
export const fit = (
  model: Three.Object3D,
  isClear: (material: Three.Material) => boolean,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const fitted = new Map<Three.Material, Three.Material>();
    const cleared = (material: Three.Material): Three.Material => {
      if (!isClear(material) || !(material instanceof Three.MeshStandardMaterial)) {
        return material;
      }
      const known = fitted.get(material);
      if (known !== undefined) {
        return known;
      }
      const clear = new ClearMaterial();
      clear.name = material.name;
      clear.roughness = material.roughness;
      clear.normalMap = material.normalMap;
      clear.normalScale.copy(material.normalScale);
      clear.opacity = material.opacity;
      clear.side = material.side;
      clear.ior = material instanceof Three.MeshPhysicalMaterial ? material.ior : 1.5;
      fitted.set(material, clear);
      return clear;
    };
    model.traverse((part) => {
      if (part instanceof Three.Mesh) {
        part.material = Array.isArray(part.material)
          ? part.material.map(cleared)
          : cleared(part.material);
      }
    });
  });

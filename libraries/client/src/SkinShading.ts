import { Effect } from 'effect';
import {
  BRDF_GGX,
  BRDF_Lambert,
  F_Schlick,
  diffuseContribution,
  exp,
  float,
  fwidth,
  length,
  normalView,
  normalViewGeometry,
  positionView,
  positionViewDirection,
  positionWorld,
  reference,
  roughness,
  select,
  specularColor,
  specularColorBlended,
  specularF90,
  sqrt,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import * as Three from 'three/webgpu';
import * as Skin from '#src/Skin.ts';

/**
 * Skin drawn as the light under it scatters, as `Skin` pre-integrates it: a standard material whose surface takes the direct light as skin does, carried past where the light grazes it as far as it is curved, reddening the edge of its shadow; lets the light of a sun behind it through where it is thin, as an ear against the sun glows red; and reflects it from its oily surface as a standard material does. How curved it is, it works out where it is drawn, from how fast the way it faces turns across a pixel against how far the pixel reaches.
 */

/** How many millimetres a unit of the scene is: a body is made in metres. */
const MILLIMETRES = 1000;

/** How many millimetres of skin a light's shadow map is read through, at most: through more, next to nothing comes, `Skin.transmitted` says. */
const THICKEST = 8;

/** The picture of how skin is lit, as `Skin.table` works it out: bends across, cosines up, read between its texels. */
const tableOf = (): Three.DataTexture => {
  const picture = new Three.DataTexture(
    Skin.table(),
    Skin.BENDS,
    Skin.COSINES,
    Three.RGBAFormat,
    Three.FloatType,
  );
  picture.colorSpace = Three.LinearSRGBColorSpace;
  picture.magFilter = Three.LinearFilter;
  picture.minFilter = Three.LinearFilter;
  picture.wrapS = Three.ClampToEdgeWrapping;
  picture.wrapT = Three.ClampToEdgeWrapping;
  picture.needsUpdate = true;
  return picture;
};

// Lighting's inputs, as Three's lighting model is given them, as the nodes they are.
const asVec3 = (node: Three.Node) => new Three.ConvertNode<'vec3'>(node, 'vec3');
const asFloat = (node: Three.Node) => new Three.ConvertNode<'float'>(node, 'float');

/**
 * The light of a sun behind skin coming through it, as Jimenez and others work it out (2010): how thick the skin is between where the light enters it and where it is drawn, from the light's shadow map, how far beyond what the light meets first the point lies; and as much of the light as gets through so much skin, `Skin.transmitted`, falling on its far side, the light as it is before anything shadows it, as what shadows it is the skin itself. What else stands between, such as a head before an ear, is as thick, and lets none through. A node of its own, as Three makes the shadow map only as the light's shadow is set up, in the same build: it sets that up first, then reads the map it made.
 */
class Through extends Three.Node<'vec3'> {
  readonly #light: Three.DirectionalLight;
  readonly #lightNode: Three.Node;
  readonly #toLight: Three.Node<'vec3'>;
  readonly #before: Three.Node<'vec3'>;

  constructor(
    light: Three.DirectionalLight,
    lightNode: Three.Node,
    toLight: Three.Node<'vec3'>,
    before: Three.Node<'vec3'>,
  ) {
    super('vec3');
    this.#light = light;
    this.#lightNode = lightNode;
    this.#toLight = toLight;
    this.#before = before;
  }

  override setup(builder: Three.NodeBuilder): Three.Node {
    const shadowNode: unknown = Reflect.get(this.#lightNode, 'shadowNode');
    if (shadowNode instanceof Three.Node) {
      shadowNode.build(builder);
    }
    // Cascaded, as Three's `CSMShadowNode` casts it, the map of the cascade nearest the camera, as near as skin's thickness tells.
    const shadow =
      shadowNode instanceof CSMShadowNode ? shadowNode.lights[0]?.shadow : this.#light.shadow;
    const map = shadow?.map?.depthTexture ?? undefined;
    if (shadow === undefined || map === undefined) {
      return vec3(0);
    }
    // Where the point lies in the shadow map, as Three's own shadow finds it, and how deep.
    const matrix = uniform(new Three.Matrix4()).onRenderUpdate(() => shadow.matrix);
    const placed = matrix.mul(vec4(positionWorld, 1)).toVar();
    const coordinate = placed.xyz.div(placed.w).toVar();
    const across = vec2(coordinate.x, float(1).sub(coordinate.y));
    // How thick the skin is, read as Three reads its shadow map, by comparing: a millimetre at a time toward the light, every depth still behind what the light meets first is a millimetre of skin, up to as many as let any light through.
    const range = reference('far', 'float', shadow.camera).sub(
      reference('near', 'float', shadow.camera),
    );
    const step = float(1 / MILLIMETRES).div(range);
    const towardLight = builder.renderer.reversedDepthBuffer ? step : step.negate();
    const thickness = Array.from({ length: THICKEST }, (_, millimetre) =>
      float(1).sub(
        asFloat(texture(map, across).compare(coordinate.z.add(towardLight.mul(millimetre + 0.5)))),
      ),
    )
      .reduce<Three.Node<'float'>>((sum, shaded) => sum.add(shaded), float(0))
      .toVar();
    const squared = thickness.mul(thickness).negate().toVar();
    const transmitted = Skin.PROFILE.reduce<Three.Node<'vec3'>>(
      (sum, { variance, weights }) => sum.add(vec3(...weights).mul(exp(squared.div(variance)))),
      vec3(0),
    );
    const inside = across.x
      .greaterThanEqual(0)
      .and(across.x.lessThanEqual(1))
      .and(across.y.greaterThanEqual(0))
      .and(across.y.lessThanEqual(1))
      .and(coordinate.z.lessThanEqual(1));
    const behind = normalView.dot(this.#toLight).negate().max(0);
    return select(inside, transmitted.mul(behind), vec3(0)).mul(this.#before);
  }
}

/** The light from behind skin that the light `lightNode` stands for, of the way `toLight`, lets through it: none for a light casting no shadow from a directional camera, whose map tells no thickness. */
const throughOf = (lightNode: Three.Node, toLight: Three.Node<'vec3'>) => {
  const light: unknown = Reflect.get(lightNode, 'light');
  const before: unknown =
    Reflect.get(lightNode, 'baseColorNode') ?? Reflect.get(lightNode, 'colorNode');
  return light instanceof Three.DirectionalLight &&
    light.castShadow &&
    light.shadow.camera instanceof Three.OrthographicCamera &&
    before instanceof Three.Node
    ? new Through(light, lightNode, toLight, asVec3(before))
    : undefined;
};

/** Skin's light as a standard material's lighting model has it, its direct diffuse light read from `table` as skin scatters it. */
class SkinLighting extends Three.PhysicalLightingModel {
  readonly #table: Three.DataTexture;

  constructor(table: Three.DataTexture) {
    super();
    this.#table = table;
  }

  override direct({
    lightDirection,
    lightColor,
    lightNode,
    reflectedLight,
  }: Three.LightingModelDirectInput): void {
    const toLight = asVec3(lightDirection);
    const light = asVec3(lightColor);
    const cosine = normalView.dot(toLight);
    // How curved the skin is, per millimetre: how far the way it faces turns across a pixel, over how far across the pixel reaches.
    const bend = length(fwidth(normalViewGeometry))
      .div(length(fwidth(positionView)).mul(MILLIMETRES).max(1e-6))
      .toVar();
    const across = sqrt(bend.div(Skin.MOST_BEND).clamp(0, 1))
      .mul(Skin.BENDS - 1)
      .add(0.5)
      .div(Skin.BENDS);
    const up = cosine
      .mul(0.5)
      .add(0.5)
      .clamp(0, 1)
      .mul(Skin.COSINES - 1)
      .add(0.5)
      .div(Skin.COSINES);
    const lit = texture(this.#table, vec2(across, up)).rgb;
    // As Three's own: what the oily surface reflects is not there for the light under it.
    const half = toLight.add(positionViewDirection).normalize();
    const facingHalf = positionViewDirection.dot(half).clamp();
    const reflected = asVec3(F_Schlick({ f0: specularColor, f90: specularF90, dotVH: facingHalf }));
    // What falls on it, as skin scatters it, let out through its surface as a matte surface lets light out, less what its surface reflects; and what comes through it from behind, let out alike, though into it through its other side, which reflects nothing of it here.
    const matte = asVec3(BRDF_Lambert({ diffuseColor: diffuseContribution }));
    const falling = light.mul(lit).mul(matte).mul(float(1).sub(reflected));
    const through = throughOf(lightNode, toLight);
    const diffuse = through === undefined ? falling : falling.add(through.mul(matte));
    const shine = light
      .mul(cosine.clamp())
      .mul(
        asVec3(
          BRDF_GGX({ lightDirection: toLight, f0: specularColorBlended, f90: float(1), roughness }),
        ),
      );
    const compensation = this.multiScatteringCompensation;
    reflectedLight.directDiffuse.assign(asVec3(reflectedLight.directDiffuse).add(diffuse));
    reflectedLight.directSpecular.assign(
      asVec3(reflectedLight.directSpecular).add(
        compensation === null ? shine : shine.mul(asVec3(compensation)),
      ),
    );
  }
}

/** A standard material for skin: drawn as Three's standard material draws it, but for how the direct light scatters under it; and, for a photograph, how far light goes under it before it meets something, red, green, and blue, in the scene's units. */
export class SkinMaterial extends Three.MeshStandardNodeMaterial {
  readonly #table: Three.DataTexture;
  readonly radius: Three.Vector3;

  constructor(table: Three.DataTexture) {
    super();
    this.#table = table;
    this.radius = new Three.Vector3(...Skin.RADIUS).divideScalar(MILLIMETRES);
  }

  override setupLightingModel(): Three.PhysicalLightingModel {
    return new SkinLighting(this.#table);
  }
}

/** Every material of `model`'s meshes that `isSkin` takes for skin, drawn as skin, keeping what it is painted with, how it is shaped and how rough. */
export const fit = (
  model: Three.Object3D,
  isSkin: (material: Three.Material) => boolean,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const table = tableOf();
    const fitted = new Map<Three.Material, Three.Material>();
    const skinned = (material: Three.Material): Three.Material => {
      if (!isSkin(material) || !(material instanceof Three.MeshStandardMaterial)) {
        return material;
      }
      const known = fitted.get(material);
      if (known !== undefined) {
        return known;
      }
      const skin = new SkinMaterial(table);
      skin.name = material.name;
      skin.color.copy(material.color);
      skin.map = material.map;
      skin.normalMap = material.normalMap;
      skin.normalScale.copy(material.normalScale);
      skin.roughness = material.roughness;
      skin.roughnessMap = material.roughnessMap;
      skin.metalness = material.metalness;
      skin.metalnessMap = material.metalnessMap;
      skin.aoMap = material.aoMap;
      skin.emissive.copy(material.emissive);
      skin.emissiveMap = material.emissiveMap;
      skin.side = material.side;
      // The side it is drawn with in the light's shadow map too, where Three draws the other, so the map holds what the light meets first, and tells how deep under it the skin lies.
      skin.shadowSide = material.side;
      fitted.set(material, skin);
      return skin;
    };
    model.traverse((part) => {
      if (part instanceof Three.Mesh) {
        part.material = Array.isArray(part.material)
          ? part.material.map(skinned)
          : skinned(part.material);
      }
    });
  });

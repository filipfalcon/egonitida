import {
  clamp,
  float,
  int,
  max,
  min,
  normalize,
  pow,
  select,
  texture,
  vec2,
  vec3,
} from 'three/tsl';
import * as Three from 'three/webgpu';
import * as Sheen from '#src/Sheen.ts';

/**
 * The sheen of cloth on the graphics device, as `Sheen` works it out: its fibres' light, and what is under it dimmed by as much as it sends back, read from a picture of `Sheen.albedos`.
 */

type Vec3 = Three.Node<'vec3'>;
type Float = Three.Node<'float'>;

/** The picture of how much a sheen sends back, as `Sheen.albedos` works it out: cosines across, roughnesses up, read between its texels. */
export const albedosOf = (): Three.DataTexture => {
  const picture = new Three.DataTexture(
    Sheen.albedos(),
    Sheen.COSINES,
    Sheen.ROUGHNESSES,
    Three.RedFormat,
    Three.FloatType,
  );
  picture.colorSpace = Three.NoColorSpace;
  picture.magFilter = Three.LinearFilter;
  picture.minFilter = Three.LinearFilter;
  picture.wrapS = Three.ClampToEdgeWrapping;
  picture.wrapT = Three.ClampToEdgeWrapping;
  picture.needsUpdate = true;
  return picture;
};

/** As `Sheen.albedoOf`, from `albedos`, the picture `albedosOf` makes. */
const albedoOf = (albedos: Three.Texture, roughness: Float, cosine: Float) =>
  texture(
    albedos,
    vec2(
      clamp(cosine, 0, 1)
        .mul(Sheen.COSINES - 1)
        .add(0.5)
        .div(Sheen.COSINES),
      clamp(roughness.sub(Sheen.LEAST_ROUGH).div(1 - Sheen.LEAST_ROUGH), 0, 1)
        .mul(Sheen.ROUGHNESSES - 1)
        .add(0.5)
        .div(Sheen.ROUGHNESSES),
    ),
  ).level(int(0)).x;

/** As `Sheen.scattered`: the sheen `colour`, as rough as `roughness`, its light from `lit` toward `seen`, times the cosine it was lit at. */
const scattered = (colour: Vec3, roughness: Float, seen: Vec3, lit: Vec3) => {
  const alpha = max(roughness, Sheen.LEAST_ROUGH).mul(max(roughness, Sheen.LEAST_ROUGH));
  const inverse = float(1).div(alpha);
  const cosHalf = max(normalize(seen.add(lit)).z, 0);
  const sineSquared = max(float(1).sub(cosHalf.mul(cosHalf)), 0.0078125);
  const fibres = float(2)
    .add(inverse)
    .mul(pow(sineSquared, inverse.mul(0.5)))
    .div(2 * Math.PI);
  const unshadowed = clamp(float(1).div(lit.z.add(seen.z).sub(lit.z.mul(seen.z)).mul(4)), 0, 1);
  return select(
    seen.z.greaterThan(0).and(lit.z.greaterThan(0)),
    colour.mul(fibres.mul(unshadowed).mul(lit.z)),
    vec3(0),
  );
};

/** As `Sheen.layered`: `under`, what is under the sheen `colour` as rough as `roughness` sends toward `seen` from `lit`, with the sheen over it, as `albedos` holds how much it sends back. */
export const layered = (
  under: Vec3,
  colour: Vec3,
  roughness: Float,
  seen: Vec3,
  lit: Vec3,
  albedos: Three.Texture,
) => {
  const strongest = max(colour.x, max(colour.y, colour.z));
  const dimmed = float(1).sub(
    strongest.mul(max(albedoOf(albedos, roughness, seen.z), albedoOf(albedos, roughness, lit.z))),
  );
  return select(
    strongest.greaterThan(0),
    under.mul(min(max(dimmed, 0), 1)).add(scattered(colour, roughness, seen, lit)),
    under,
  );
};

/** What `Sheen.layered` makes of `under` as light carried on, the way chosen as likely as `likely`, per steradian: as `layered` sends it, over how likely it was. */
export const carried = (
  under: Vec3,
  colour: Vec3,
  roughness: Float,
  seen: Vec3,
  lit: Vec3,
  albedos: Three.Texture,
  likely: Float,
) =>
  select(
    likely.greaterThan(0),
    layered(under, colour, roughness, seen, lit, albedos).div(likely),
    vec3(0),
  );

import { clamp, cos, dot, exp, float, log, max, pow, select, sin, sqrt, vec3 } from 'three/tsl';
import type * as Three from 'three/webgpu';

/**
 * Light walked under a surface on the graphics device, as `Subsurface` walks it: how thick the medium is and how much it scatters, how far a step goes, and what light comes to after a step that scatters or leaves.
 */

/** A medium under a surface, as `Subsurface.Medium` is. */
export interface Medium {
  readonly extinction: Three.Node<'vec3'>;
  readonly albedo: Three.Node<'vec3'>;
}

/** As `Subsurface.albedoOf`, each colour. */
const albedoOf = (colour: Three.Node<'vec3'>) => {
  const given = clamp(colour, 0, 0.999).toVar();
  return vec3(1).sub(
    pow(
      vec3(4.09712)
        .add(given.mul(4.20863))
        .sub(sqrt(vec3(9.59217).add(given.mul(41.6808)).add(given.mul(given).mul(17.7126)))),
      vec3(2),
    ),
  );
};

/** As `Subsurface.mediumOf`. */
export const mediumOf = (colour: Three.Node<'vec3'>, radius: Three.Node<'vec3'>): Medium => ({
  extinction: vec3(1)
    .div(max(radius, vec3(1e-9)))
    .toVar(),
  albedo: albedoOf(colour).toVar(),
});

/** As `Subsurface.choosingOf`: how likely each colour is to choose a step, as much as `carried` carries of it. */
const choosingOf = (carried: Three.Node<'vec3'>) => {
  const sum = carried.x.add(carried.y).add(carried.z);
  return select(sum.greaterThan(0), carried.div(max(sum, 1e-30)), vec3(1 / 3));
};

/** As `Subsurface.distanceOf`. */
export const distanceOf = (
  medium: Medium,
  carried: Three.Node<'vec3'>,
  choose: Three.Node<'float'>,
  length: Three.Node<'float'>,
) => {
  const choosing = choosingOf(carried).toVar();
  const thick = select(
    choose.lessThan(choosing.x),
    medium.extinction.x,
    select(choose.lessThan(choosing.x.add(choosing.y)), medium.extinction.y, medium.extinction.z),
  );
  return log(float(1).sub(length)).negate().div(thick);
};

/** What `carried` is carried on by after a step `along` long that scattered, as `Subsurface.scatteredAt` has it. */
export const scatteredAt = (
  medium: Medium,
  carried: Three.Node<'vec3'>,
  along: Three.Node<'float'>,
) => {
  const through = exp(medium.extinction.mul(along).negate()).toVar();
  const likely = dot(choosingOf(carried), medium.extinction.mul(through));
  return medium.albedo.mul(medium.extinction).mul(through).div(max(likely, 1e-30));
};

/** What `carried` is carried on by after leaving `along` on, as `Subsurface.leaving` has it. */
export const leaving = (
  medium: Medium,
  carried: Three.Node<'vec3'>,
  along: Three.Node<'float'>,
) => {
  const through = exp(medium.extinction.mul(along).negate()).toVar();
  return through.div(max(dot(choosingOf(carried), through), 1e-30));
};

/** As `Subsurface.anyWay`. */
export const anyWay = (first: Three.Node<'float'>, second: Three.Node<'float'>) => {
  const up = float(1).sub(first.mul(2)).toVar();
  const round = sqrt(max(float(1).sub(up.mul(up)), 0));
  const turn = second.mul(2 * Math.PI);
  return vec3(round.mul(cos(turn)), round.mul(sin(turn)), up);
};

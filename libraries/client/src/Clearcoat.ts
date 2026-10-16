import * as SurfaceScattering from '#src/SurfaceScattering.ts';

/**
 * A clear coat over a surface, as Three.js's physical material lays one, `clearcoat` and `clearcoatRoughness`: a thin layer of lacquer, varnish, or a ball's polyurethane, shining as a smooth surface not metal does, GGX's facets reflecting as Schlick's Fresnel has it from a twenty-fifth head on to all of it at a glance; and what is under it dimmed by as much as the coat reflects where it is seen, as Three dims it. Worked out in the surface's own frame, z the way it faces. Here as a path tracer on the graphics device works it out, so what it finds can be told against it.
 */

/** An amount of light, red, green, and blue. */
export type Colour = readonly [number, number, number];

/** A way, of length one, in a surface's frame: z the way it faces. */
export type Way = readonly [number, number, number];

/** A coat as Three's physical material holds it: how much of one, from none to a whole, and how rough. */
export interface Coat {
  readonly strength: number;
  readonly roughness: number;
}

/** How much of the light its coat reflects where it is seen at `cosine` to the way it faces, as Three's coat reflects it: Schlick's, from a twenty-fifth head on. */
const reflectedAt = (cosine: number) => 0.04 + 0.96 * (1 - Math.min(Math.max(cosine, 0), 1)) ** 5;

/** The coat's shine, as `SurfaceScattering` shines a surface not metal with no matte part: all facets. */
export const shineOf = (coat: Coat): SurfaceScattering.Prepared =>
  SurfaceScattering.prepare({ colour: [0, 0, 0], roughness: coat.roughness, metalness: 0 });

/** How much of what is under `coat` comes through it toward `seen`. */
export const dimming = (coat: Coat, seen: Way) => 1 - coat.strength * reflectedAt(seen[2]);

/** How likely a path off a coated surface seen from `seen` is to follow its coat: as much as the coat reflects there, so what is under it, followed the rest of the time, carries what it would bare. */
export const chance = (coat: Coat, seen: Way) => coat.strength * reflectedAt(seen[2]);

/** What a surface sending `under` from the way `lit` toward `seen` sends under `coat`: `under` dimmed by it, and the coat's own shine, each times the cosine of the way it was lit, as `SurfaceScattering.scattered` is. */
export const layered = (under: Colour, coat: Coat, seen: Way, lit: Way): Colour => {
  if (coat.strength <= 0) {
    return under;
  }
  const dimmed = dimming(coat, seen);
  const [own] = SurfaceScattering.scattered(shineOf(coat), seen, lit);
  const shine = coat.strength * own;
  return [under[0] * dimmed + shine, under[1] * dimmed + shine, under[2] * dimmed + shine];
};

/** What a path that follows the coat of a surface seen from `seen` carries, choosing its way by `numbers`, as `SurfaceScattering.sample` does, chosen as `chance` makes it: the coat's shine over how likely its way was, and over how likely the coat was chosen. */
export const sample = (
  coat: Coat,
  seen: Way,
  numbers: readonly [number, number, number],
): SurfaceScattering.Sampled => {
  const chosen = SurfaceScattering.sample(shineOf(coat), seen, numbers);
  const reflected = reflectedAt(seen[2]);
  const [carried] = chosen.carried;
  return { ...chosen, carried: [carried / reflected, carried / reflected, carried / reflected] };
};

import { Option } from 'effect';
import * as Three from 'three/webgpu';
import * as Clearcoat from '#src/Clearcoat.ts';
import * as HairScattering from '#src/HairScattering.ts';
import * as Sheen from '#src/Sheen.ts';
import * as Subsurface from '#src/Subsurface.ts';
import * as SurfaceScattering from '#src/SurfaceScattering.ts';
import * as TracedScene from '#src/TracedScene.ts';

/**
 * Light worked out by following paths, as light travels back from the eye: each path bounces off what it meets, as much of the light as each surface sends back carried on, until it leaves for the sky, glows, or fades. At every bounce each sun is asked for directly, a ray toward it telling whether it is hidden, and the next bounce is chosen as the surface scatters light, so a path's every sample is about as likely as the light it carries. A photograph made of many such paths, averaged, is what the scene looks like; `radiance` follows one, here as the graphics device follows one for every pixel, so what the device finds can be told against it.
 */

/** A colour, or an amount of light, red, green, and blue. */
export type Colour = readonly [number, number, number];

/** A point, or a direction. */
export type Point = readonly [number, number, number];

/** A sun: the way toward it, of length one, and how much light it shines on a surface square to it. */
export interface Sun {
  readonly toward: Point;
  readonly irradiance: Colour;
}

/** A picture all round a scene, as Three's equirectangular environment is: `width` by `height` pixels, four numbers each, red, green, blue, and nothing, each as bright as a way it shows is, times `intensity`. */
export interface Environment {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
  readonly intensity: number;
}

/** The light about a scene: the sky's, as bright as `up` straight up and `down` straight down, and between them as far up as a way looks, as Three's hemisphere light has it, and as its environment shows each way, if it has one; and each sun's. */
export interface Lighting {
  readonly up: Colour;
  readonly down: Colour;
  readonly environment: Option.Option<Environment>;
  readonly suns: ReadonlyArray<Sun>;
}

/** Where a way lies in an equirectangular picture, from 0 to 1 across and up, as Three's `equirectUV` has it. */
export const equirectangular = (way: Point): readonly [number, number] => [
  Math.atan2(way[2], way[0]) / (2 * Math.PI) + 0.5,
  Math.asin(Math.min(Math.max(way[1], -1), 1)) / Math.PI + 0.5,
];

/** How bright the sky of `lighting` is, looked at the way `way`, of length one: its hemisphere's and its environment's, the nearest pixel of it. */
export const skyAt = (lighting: Lighting, way: Point): Colour => {
  const share = 0.5 + 0.5 * way[1];
  const shown = Option.match(lighting.environment, {
    onNone: () => [0, 0, 0],
    onSome: ({ width, height, data, intensity }) => {
      const [across, up] = equirectangular(way);
      const column = Math.min(Math.floor(across * width), width - 1);
      const row = Math.min(Math.floor(up * height), height - 1);
      const at = (row * width + column) * 4;
      return [0, 1, 2].map((part) => (data[at + part] ?? 0) * intensity);
    },
  });
  return [
    lighting.down[0] + (lighting.up[0] - lighting.down[0]) * share + (shown[0] ?? 0),
    lighting.down[1] + (lighting.up[1] - lighting.down[1]) * share + (shown[1] ?? 0),
    lighting.down[2] + (lighting.up[2] - lighting.down[2]) * share + (shown[2] ?? 0),
  ];
};

/** How many times a path bounces at most, and from how many bounces on it may fade, as likely as it is dark: so many that light bounced among strands of hair, or between walls, is all but never cut short, while fading ends most paths long before. */
const BOUNCES = 32;
const FADING = 3;

/** How far from a surface a path leaves it, so it does not meet the surface it left. */
const AWAY = 1e-4;

/** How far a ray looks for what it meets. */
const FAR = 1e6;

/** A direction about `normal`, of length one, as likely as its cosine to it: as a matte surface scatters light. */
const scattered = (normal: Point, random: () => number): Point => {
  const angle = 2 * Math.PI * random();
  const rise = random();
  const across = Math.sqrt(1 - rise);
  const up = Math.sqrt(rise);
  // Two ways square to the normal and to each other.
  const helper: Point = Math.abs(normal[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const firstRaw: Point = [
    helper[1] * normal[2] - helper[2] * normal[1],
    helper[2] * normal[0] - helper[0] * normal[2],
    helper[0] * normal[1] - helper[1] * normal[0],
  ];
  const firstLong = Math.hypot(...firstRaw);
  const first: Point = [firstRaw[0] / firstLong, firstRaw[1] / firstLong, firstRaw[2] / firstLong];
  const second: Point = [
    normal[1] * first[2] - normal[2] * first[1],
    normal[2] * first[0] - normal[0] * first[2],
    normal[0] * first[1] - normal[1] * first[0],
  ];
  const x = Math.cos(angle) * across;
  const y = Math.sin(angle) * across;
  return [
    first[0] * x + second[0] * y + normal[0] * up,
    first[1] * x + second[1] * y + normal[1] * up,
    first[2] * x + second[2] * y + normal[2] * up,
  ];
};

/** Two ways square to `normal` and to each other, and how a way turns into the frame they make with it, z along `normal`, and back. */
const frameAbout = (normal: Point) => {
  const helper: Point = Math.abs(normal[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const firstRaw: Point = [
    helper[1] * normal[2] - helper[2] * normal[1],
    helper[2] * normal[0] - helper[0] * normal[2],
    helper[0] * normal[1] - helper[1] * normal[0],
  ];
  const firstLong = Math.hypot(...firstRaw);
  const first: Point = [firstRaw[0] / firstLong, firstRaw[1] / firstLong, firstRaw[2] / firstLong];
  const second: Point = [
    normal[1] * first[2] - normal[2] * first[1],
    normal[2] * first[0] - normal[0] * first[2],
    normal[0] * first[1] - normal[1] * first[0],
  ];
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return {
    local: (world: Point): SurfaceScattering.Way => [
      dot(world, first),
      dot(world, second),
      dot(world, normal),
    ],
    world: (inFrame: SurfaceScattering.Way): Point => [
      first[0] * inFrame[0] + second[0] * inFrame[1] + normal[0] * inFrame[2],
      first[1] * inFrame[0] + second[1] * inFrame[1] + normal[1] * inFrame[2],
      first[2] * inFrame[0] + second[2] * inFrame[1] + normal[2] * inFrame[2],
    ],
  };
};

/** A strand of hair met by a ray going `way`, at the placed shape whose numbers start at `base`, running `along`, its surface facing `normal`: the strand ready to scatter light, the way it is seen from in its own frame, and how a way turns into that frame and back. */
const fibreAt = (flat: TracedScene.Flat, base: number, along: Point, normal: Point, way: Point) => {
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const seenWorld: Point = [-way[0], -way[1], -way[2]];
  const lengthwise = dot(seenWorld, along);
  const acrossRaw: Point = [
    seenWorld[0] - along[0] * lengthwise,
    seenWorld[1] - along[1] * lengthwise,
    seenWorld[2] - along[2] * lengthwise,
  ];
  const acrossLong = Math.hypot(...acrossRaw);
  // Seen straight along the strand, it is seen as its surface faces.
  const toward: Point =
    acrossLong > 1e-6
      ? [acrossRaw[0] / acrossLong, acrossRaw[1] / acrossLong, acrossRaw[2] / acrossLong]
      : normal;
  const side: Point = [
    toward[1] * along[2] - toward[2] * along[1],
    toward[2] * along[0] - toward[0] * along[2],
    toward[0] * along[1] - toward[1] * along[0],
  ];
  const local = (world: Point): HairScattering.Way => [
    dot(world, along),
    dot(world, side),
    dot(world, toward),
  ];
  return {
    prepared: HairScattering.prepare({
      offset: Math.min(Math.max(dot(normal, side), -1), 1),
      ior: flat.placed[base + 23] ?? 1.55,
      absorption: [
        flat.placed[base + 24] ?? 0,
        flat.placed[base + 25] ?? 0,
        flat.placed[base + 26] ?? 0,
      ],
      roughness: flat.placed[base + 21] ?? 0.3,
      radialRoughness: flat.placed[base + 22] ?? 0.3,
      tilt: flat.placed[base + 27] ?? 0,
    }),
    seen: local(seenWorld),
    local,
    world: (inFrame: HairScattering.Way): Point => [
      along[0] * inFrame[0] + side[0] * inFrame[1] + toward[0] * inFrame[2],
      along[1] * inFrame[0] + side[1] * inFrame[1] + toward[1] * inFrame[2],
      along[2] * inFrame[0] + side[2] * inFrame[1] + toward[2] * inFrame[2],
    ],
  };
};

/** How much of the light falling on a sheen from everywhere it sends back, as `Sheen.albedos` works it out, once. */
const ALBEDOS = Sheen.albedos();

/** `sent` over how likely the way it was sent was, nothing where it was not likely at all. */
const overLikely = (sent: Colour, likely: number): Colour =>
  likely > 0 ? [sent[0] / likely, sent[1] / likely, sent[2] / likely] : [0, 0, 0];

/**
 * What something clear placed at `base` among `flat`'s, tinted `colour`, met at `point`, facing `normal`, does with light come the way `way`: shines it back as a surface not metal does, as rough as it is, or, as often, lets through what its shine does not send back, tinted by its colour, on the way it came, as through a thin pane. The light it adds, each sun's off its shine, what it carries on by, and where it goes on from, and which way.
 */
const throughClear = (
  flat: TracedScene.Flat,
  base: number,
  colour: Colour,
  point: Point,
  normal: Point,
  way: Point,
  lighting: Lighting,
  random: () => number,
): {
  readonly light: Colour;
  readonly carried: Colour;
  readonly from: Point;
  readonly way: Point;
} => {
  const light = [0, 0, 0];
  const frame = frameAbout(normal);
  const seen = frame.local([-way[0], -way[1], -way[2]]);
  const shine = SurfaceScattering.prepare({
    colour: [0, 0, 0],
    roughness: flat.placed[base + 21] ?? 0,
    metalness: 0,
  });
  const at: Point = [
    point[0] + normal[0] * AWAY,
    point[1] + normal[1] * AWAY,
    point[2] + normal[2] * AWAY,
  ];
  for (const sun of lighting.suns) {
    if (
      sun.toward[0] * normal[0] + sun.toward[1] * normal[1] + sun.toward[2] * normal[2] <= 0 ||
      Option.isSome(TracedScene.trace(flat, at, sun.toward, FAR, 'Casting'))
    ) {
      continue;
    }
    const sent = SurfaceScattering.scattered(shine, seen, frame.local(sun.toward));
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (sent[part] ?? 0) * (sun.irradiance[part] ?? 0);
    }
  }
  const lit: Colour = [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
  // Shone back as often as its shine sends back where it is seen, carrying as much more for it as that is rare; let through the rest of the time, carrying what its shine does not send back over how likely that was, its colour.
  const reflects = shineOf(seen[2]);
  if (random() < reflects) {
    const chosen = SurfaceScattering.sample(shine, seen, [random(), random(), random()]);
    return {
      light: lit,
      carried: [
        chosen.carried[0] / reflects,
        chosen.carried[1] / reflects,
        chosen.carried[2] / reflects,
      ],
      from: at,
      way: frame.world(chosen.way),
    };
  }
  return {
    light: lit,
    carried: [colour[0], colour[1], colour[2]],
    from: [point[0] - normal[0] * AWAY, point[1] - normal[1] * AWAY, point[2] - normal[2] * AWAY],
    way,
  };
};

/** How wide the sun looks, as the angle from its middle to its edge, in radians: half a degree across. */
export const SUN_RADIUS = 0.00465;

/** A way toward a point of a sun's disc, the sun toward `toward`, of length one, the point chosen as evenly over the disc as `first` and `second`, from 0 to 1, choose it. */
export const towardSun = (toward: Point, first: number, second: number): Point => {
  const cosine = 1 - first * (1 - Math.cos(SUN_RADIUS));
  const sine = Math.sqrt(Math.max(1 - cosine * cosine, 0));
  const turn = 2 * Math.PI * second;
  const frame = frameAbout(toward);
  return frame.world([sine * Math.cos(turn), sine * Math.sin(turn), cosine]);
};

/** How much light skin shines back or lets in reflects off its surface, facing what sees it at `cosine`, as Schlick has it for what is not metal. */
const shineOf = (cosine: number) => 0.04 + 0.96 * (1 - Math.max(Math.min(cosine, 1), 0)) ** 5;

/**
 * What skin placed at `base` among `flat`'s, of `colour`, met at `point`, facing `normal`, does with light come the way `way`: shines it back as a surface not metal does, or, as often, lets in what its shine does not send back and walks it under it as `Subsurface` does, as far as the skin says each colour goes, until it leaves through a surface again, as a matte surface lets light out, lit there by each sun it sees. The light it adds, each sun's, what it carries on by, and where it goes on from, and which way; nothing where the walk was given up.
 */
const throughSkin = (
  flat: TracedScene.Flat,
  base: number,
  colour: Colour,
  point: Point,
  normal: Point,
  way: Point,
  lighting: Lighting,
  random: () => number,
): {
  readonly light: Colour;
  readonly carried: Colour;
  readonly next: { readonly from: Point; readonly way: Point } | undefined;
} => {
  const light = [0, 0, 0];
  const frame = frameAbout(normal);
  const seen = frame.local([-way[0], -way[1], -way[2]]);
  const shine = SurfaceScattering.prepare({
    colour: [0, 0, 0],
    roughness: flat.placed[base + 21] ?? 1,
    metalness: 0,
  });
  const at: Point = [
    point[0] + normal[0] * AWAY,
    point[1] + normal[1] * AWAY,
    point[2] + normal[2] * AWAY,
  ];
  for (const sun of lighting.suns) {
    if (
      sun.toward[0] * normal[0] + sun.toward[1] * normal[1] + sun.toward[2] * normal[2] <= 0 ||
      Option.isSome(TracedScene.trace(flat, at, sun.toward, FAR, 'Casting'))
    ) {
      continue;
    }
    const sent = SurfaceScattering.scattered(shine, seen, frame.local(sun.toward));
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (sent[part] ?? 0) * (sun.irradiance[part] ?? 0);
    }
  }
  const lit: Colour = [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
  // Shone back or let in, each as likely as the other, each carrying twice as much for it.
  if (random() < 0.5) {
    const chosen = SurfaceScattering.sample(shine, seen, [random(), random(), random()]);
    return {
      light: lit,
      carried: [chosen.carried[0] * 2, chosen.carried[1] * 2, chosen.carried[2] * 2],
      next: { from: at, way: frame.world(chosen.way) },
    };
  }
  const medium = Subsurface.mediumOf(colour, [
    flat.placed[base + 22] ?? 0,
    flat.placed[base + 23] ?? 0,
    flat.placed[base + 34] ?? 0,
  ]);
  const into = 2 * (1 - shineOf(seen[2]));
  let carried: Subsurface.Colour = [into, into, into];
  let inside: Point = [
    point[0] - normal[0] * AWAY,
    point[1] - normal[1] * AWAY,
    point[2] - normal[2] * AWAY,
  ];
  let walking = scattered([-normal[0], -normal[1], -normal[2]], random);
  for (let step = 0; step < Subsurface.STEPS; step++) {
    const along = Subsurface.distanceOf(medium, carried, random(), random());
    const met = Option.getOrUndefined(
      TracedScene.trace(flat, inside, walking, along, 'Anything', Subsurface.NEAREST),
    );
    if (met !== undefined) {
      carried = Subsurface.leaving(medium, carried, met.distance);
      // Out through the surface it met, which faces back in, where the walk came from.
      const outward: Point = [-met.normal[0], -met.normal[1], -met.normal[2]];
      const out: Point = [
        inside[0] + walking[0] * met.distance + outward[0] * AWAY,
        inside[1] + walking[1] * met.distance + outward[1] * AWAY,
        inside[2] + walking[2] * met.distance + outward[2] * AWAY,
      ];
      const leavingLight = [...lit];
      for (const sun of lighting.suns) {
        const cosine =
          sun.toward[0] * outward[0] + sun.toward[1] * outward[1] + sun.toward[2] * outward[2];
        if (
          cosine <= 0 ||
          Option.isSome(TracedScene.trace(flat, out, sun.toward, FAR, 'Casting'))
        ) {
          continue;
        }
        for (let part = 0; part < 3; part++) {
          leavingLight[part] =
            (leavingLight[part] ?? 0) +
            ((carried[part] ?? 0) * cosine * (sun.irradiance[part] ?? 0)) / Math.PI;
        }
      }
      return {
        light: [leavingLight[0] ?? 0, leavingLight[1] ?? 0, leavingLight[2] ?? 0],
        carried,
        next: { from: out, way: scattered(outward, random) },
      };
    }
    inside = [
      inside[0] + walking[0] * along,
      inside[1] + walking[1] * along,
      inside[2] + walking[2] * along,
    ];
    carried = Subsurface.scatteredAt(medium, carried, along);
    const [x, y, z] = Subsurface.anyWay(random(), random());
    walking = [x, y, z];
  }
  return { light: lit, carried: [0, 0, 0], next: undefined };
};

/**
 * How much light reaches `origin` from the way `direction`, of length one, through `flat` lit by `given`, each sun as wide as the sun is, along one path whose bounces `random` chooses: what each surface met gives off, each sun it sees, as each surface scatters light, a shining one as `SurfaceScattering` has it, something matte as Lambert has it, skin as `Subsurface` walks light under it, what is clear as a thin pane, hair as `HairScattering` has it, and the sky where the path leaves the scene, each carried back as much as the surfaces between send it on. From the fourth bounce a path fades as likely as it is dark, what remains of it carried on as much brighter, so no light is lost on average.
 */
export const radiance = (
  flat: TracedScene.Flat,
  origin: Point,
  direction: Point,
  given: Lighting,
  random: () => number,
): Colour => {
  const light = [0, 0, 0];
  const carried = [1, 1, 1];
  let from = origin;
  let way = direction;
  for (let bounce = 0; bounce < BOUNCES; bounce++) {
    // Each sun seen this bounce from a point of its disc chosen anew, so what a shadow hides of it hides only so much.
    const lighting: Lighting = {
      ...given,
      suns: given.suns.map((sun) => ({
        ...sun,
        toward: towardSun(sun.toward, random(), random()),
      })),
    };
    const hit = Option.getOrUndefined(TracedScene.trace(flat, from, way, FAR));
    if (hit === undefined) {
      const sky = skyAt(lighting, way);
      for (let part = 0; part < 3; part++) {
        light[part] = (light[part] ?? 0) + (carried[part] ?? 0) * (sky[part] ?? 0);
      }
      break;
    }
    const base = hit.placed * TracedScene.PLACED;
    const colour: Colour = [
      flat.placed[base + 12] ?? 0,
      flat.placed[base + 13] ?? 0,
      flat.placed[base + 14] ?? 0,
    ];
    const glow: Colour = [
      flat.placed[base + 16] ?? 0,
      flat.placed[base + 17] ?? 0,
      flat.placed[base + 18] ?? 0,
    ];
    const { normal } = hit;
    const point: Point = [
      from[0] + way[0] * hit.distance,
      from[1] + way[1] * hit.distance,
      from[2] + way[2] * hit.distance,
    ];
    const hair = Option.filter(hit.along, () => (flat.placed[base + 20] ?? 0) === 1);
    if (Option.isSome(hair)) {
      for (let part = 0; part < 3; part++) {
        light[part] = (light[part] ?? 0) + (carried[part] ?? 0) * (glow[part] ?? 0);
      }
      const fibre = fibreAt(flat, base, hair.value, normal, way);
      for (const sun of lighting.suns) {
        // Light goes through a strand: it is lit from wherever a sun is not hidden.
        if (Option.isSome(TracedScene.trace(flat, point, sun.toward, FAR, 'Casting'))) {
          continue;
        }
        const sent = HairScattering.scattered(fibre.prepared, fibre.seen, fibre.local(sun.toward));
        for (let part = 0; part < 3; part++) {
          light[part] =
            (light[part] ?? 0) +
            (carried[part] ?? 0) * (sent[part] ?? 0) * (sun.irradiance[part] ?? 0);
        }
      }
      const chosen = HairScattering.sample(fibre.prepared, fibre.seen, [
        random(),
        random(),
        random(),
        random(),
      ]);
      for (let part = 0; part < 3; part++) {
        carried[part] = (carried[part] ?? 0) * (chosen.carried[part] ?? 0);
      }
      if (bounce >= FADING) {
        const keep = Math.min(Math.max(carried[0] ?? 0, carried[1] ?? 0, carried[2] ?? 0), 1);
        if (random() >= keep) {
          break;
        }
        for (let part = 0; part < 3; part++) {
          carried[part] = (carried[part] ?? 0) / keep;
        }
      }
      // On from where it met the strand, through it or away from it.
      from = point;
      way = fibre.world(chosen.way);
      continue;
    }
    const at: Point = [
      from[0] + way[0] * hit.distance + normal[0] * AWAY,
      from[1] + way[1] * hit.distance + normal[1] * AWAY,
      from[2] + way[2] * hit.distance + normal[2] * AWAY,
    ];
    for (let part = 0; part < 3; part++) {
      light[part] = (light[part] ?? 0) + (carried[part] ?? 0) * (glow[part] ?? 0);
    }
    if ((flat.placed[base + 20] ?? 0) === 4) {
      const passed = throughClear(flat, base, colour, point, normal, way, lighting, random);
      for (let part = 0; part < 3; part++) {
        light[part] = (light[part] ?? 0) + (carried[part] ?? 0) * (passed.light[part] ?? 0);
        carried[part] = (carried[part] ?? 0) * (passed.carried[part] ?? 0);
      }
      from = passed.from;
      way = passed.way;
      continue;
    }
    if ((flat.placed[base + 20] ?? 0) === 3) {
      const walked = throughSkin(flat, base, colour, point, normal, way, lighting, random);
      for (let part = 0; part < 3; part++) {
        light[part] = (light[part] ?? 0) + (carried[part] ?? 0) * (walked.light[part] ?? 0);
        carried[part] = (carried[part] ?? 0) * (walked.carried[part] ?? 0);
      }
      if (walked.next === undefined) {
        break;
      }
      if (bounce >= FADING) {
        const keep = Math.min(Math.max(carried[0] ?? 0, carried[1] ?? 0, carried[2] ?? 0), 1);
        if (random() >= keep) {
          break;
        }
        for (let part = 0; part < 3; part++) {
          carried[part] = (carried[part] ?? 0) / keep;
        }
      }
      from = walked.next.from;
      way = walked.next.way;
      continue;
    }
    // A surface shines as Three's standard material does; something matte, as Lambert has it.
    const shining = (flat.placed[base + 20] ?? 0) === 0;
    const frame = frameAbout(normal);
    const surface = SurfaceScattering.prepare({
      colour,
      roughness: shining ? (flat.placed[base + 21] ?? 1) : 1,
      metalness: shining ? (flat.placed[base + 22] ?? 0) : 0,
    });
    const seen = frame.local([-way[0], -way[1], -way[2]]);
    // The sheen over it, as `Sheen` has it, if it has one.
    const sheenColour: Colour = [
      flat.placed[base + 36] ?? 0,
      flat.placed[base + 37] ?? 0,
      flat.placed[base + 38] ?? 0,
    ];
    // Tinted as it is painted, its colour a share of the surface's own here.
    const sheenPainted = (flat.placed[base + 42] ?? 0) > 0.5;
    const sheen: Sheen.Layer | undefined =
      Math.max(...sheenColour) > 0
        ? {
            colour: sheenPainted
              ? [sheenColour[0] * colour[0], sheenColour[1] * colour[1], sheenColour[2] * colour[2]]
              : sheenColour,
            roughness: flat.placed[base + 39] ?? 1,
          }
        : undefined;
    // The clear coat over that, as `Clearcoat` has it, if it has one.
    const strength = flat.placed[base + 40] ?? 0;
    const coat: Clearcoat.Coat | undefined =
      strength > 0 ? { strength, roughness: flat.placed[base + 41] ?? 1 } : undefined;
    for (const sun of lighting.suns) {
      if (
        sun.toward[0] * normal[0] + sun.toward[1] * normal[1] + sun.toward[2] * normal[2] <= 0 ||
        Option.isSome(TracedScene.trace(flat, at, sun.toward, FAR, 'Casting'))
      ) {
        continue;
      }
      const lit = frame.local(sun.toward);
      const under: Colour = shining
        ? SurfaceScattering.scattered(surface, seen, lit)
        : [
            (colour[0] * lit[2]) / Math.PI,
            (colour[1] * lit[2]) / Math.PI,
            (colour[2] * lit[2]) / Math.PI,
          ];
      const sheened = sheen === undefined ? under : Sheen.layered(under, sheen, seen, lit, ALBEDOS);
      const sent = coat === undefined ? sheened : Clearcoat.layered(sheened, coat, seen, lit);
      for (let part = 0; part < 3; part++) {
        light[part] =
          (light[part] ?? 0) +
          (carried[part] ?? 0) * (sent[part] ?? 0) * (sun.irradiance[part] ?? 0);
      }
    }
    if (coat !== undefined && random() < Clearcoat.chance(coat, seen)) {
      // Off its coat, as often as the coat reflects where it is seen: what is under it, followed the rest of the time, carries what it would bare.
      const chosen = Clearcoat.sample(coat, seen, [random(), random(), random()]);
      for (let part = 0; part < 3; part++) {
        carried[part] = (carried[part] ?? 0) * (chosen.carried[part] ?? 0);
      }
      way = frame.world(chosen.way);
    } else if (shining) {
      const chosen = SurfaceScattering.sample(surface, seen, [random(), random(), random()]);
      // Under a sheen, what the way chosen carries is the sheen's and what is under it dimmed, over how likely it was.
      const sent =
        sheen === undefined
          ? chosen.carried
          : overLikely(
              Sheen.layered(
                SurfaceScattering.scattered(surface, seen, chosen.way),
                sheen,
                seen,
                chosen.way,
                ALBEDOS,
              ),
              SurfaceScattering.likelihood(surface, seen, chosen.way),
            );
      for (let part = 0; part < 3; part++) {
        carried[part] = (carried[part] ?? 0) * (sent[part] ?? 0);
      }
      way = frame.world(chosen.way);
    } else {
      way = scattered(normal, random);
      // Scattered as a matte surface scatters light: its cosine and the chance of choosing it cancel, leaving its colour.
      const out = frame.local(way);
      const sent =
        sheen === undefined
          ? colour
          : overLikely(
              Sheen.layered(
                [
                  (colour[0] * out[2]) / Math.PI,
                  (colour[1] * out[2]) / Math.PI,
                  (colour[2] * out[2]) / Math.PI,
                ],
                sheen,
                seen,
                out,
                ALBEDOS,
              ),
              out[2] / Math.PI,
            );
      for (let part = 0; part < 3; part++) {
        carried[part] = (carried[part] ?? 0) * (sent[part] ?? 0);
      }
    }
    if (bounce >= FADING) {
      // A path carrying more than it met, as one off a shine may, never fades.
      const keep = Math.min(Math.max(carried[0] ?? 0, carried[1] ?? 0, carried[2] ?? 0), 1);
      if (random() >= keep) {
        break;
      }
      for (let part = 0; part < 3; part++) {
        carried[part] = (carried[part] ?? 0) / keep;
      }
    }
    from = at;
  }
  return [light[0] ?? 0, light[1] ?? 0, light[2] ?? 0];
};

/** The light `scene` is lit by, as Three lights it, for a path: its environment, if it is a picture of numbers all round it, such as `Sky.gradient` makes; each hemisphere light its sky, as bright as its colour times its intensity over π, the radiance a surface's irradiance from it comes of; and each directional light a sun, toward where it stands from where it points, as much light on a surface square to it as its colour times its intensity. */
export const lightingOf = (scene: Three.Scene): Lighting => {
  const up = [0, 0, 0];
  const down = [0, 0, 0];
  const suns: Array<Sun> = [];
  scene.updateMatrixWorld();
  scene.traverseVisible((object) => {
    if (object instanceof Three.HemisphereLight) {
      const scale = object.intensity / Math.PI;
      up[0] = (up[0] ?? 0) + object.color.r * scale;
      up[1] = (up[1] ?? 0) + object.color.g * scale;
      up[2] = (up[2] ?? 0) + object.color.b * scale;
      down[0] = (down[0] ?? 0) + object.groundColor.r * scale;
      down[1] = (down[1] ?? 0) + object.groundColor.g * scale;
      down[2] = (down[2] ?? 0) + object.groundColor.b * scale;
    }
    if (object instanceof Three.DirectionalLight) {
      const from = new Three.Vector3().setFromMatrixPosition(object.matrixWorld);
      const to = new Three.Vector3().setFromMatrixPosition(object.target.matrixWorld);
      const toward = from.sub(to).normalize();
      suns.push({
        toward: [toward.x, toward.y, toward.z],
        irradiance: [
          object.color.r * object.intensity,
          object.color.g * object.intensity,
          object.color.b * object.intensity,
        ],
      });
    }
  });
  const environment = scene.environment;
  return {
    up: [up[0] ?? 0, up[1] ?? 0, up[2] ?? 0],
    down: [down[0] ?? 0, down[1] ?? 0, down[2] ?? 0],
    environment:
      environment instanceof Three.DataTexture &&
      environment.mapping === Three.EquirectangularReflectionMapping &&
      environment.image.data instanceof Float32Array
        ? Option.some({
            width: environment.image.width,
            height: environment.image.height,
            data: environment.image.data,
            intensity: scene.environmentIntensity,
          })
        : Option.none(),
    suns,
  };
};

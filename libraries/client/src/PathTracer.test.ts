import { describe, expect, it } from '@effect/vitest';
import { Option } from 'effect';
import * as Three from 'three/webgpu';
import * as PathTracer from '#src/PathTracer.ts';
import * as TracedScene from '#src/TracedScene.ts';

/** A floor ten metres across at y = 0, facing up, as two triangles. */
const floor = TracedScene.shapeOf(
  new Float32Array([-5, 0, -5, 5, 0, 5, 5, 0, -5, -5, 0, -5, -5, 0, 5, 5, 0, 5]),
);

/** A box a metre across, as twelve triangles. */
const box = TracedScene.shapeOf(
  (() => {
    const geometry = new Three.BoxGeometry(1, 1, 1).toNonIndexed();
    return new Float32Array(geometry.getAttribute('position').array);
  })(),
);

const placed = (
  shape: number,
  colour: readonly [number, number, number],
  options: {
    readonly at?: readonly [number, number, number];
    readonly emissive?: readonly [number, number, number];
  } = {},
): TracedScene.Placed => ({
  shape,
  matrix: new Three.Matrix4().makeTranslation(...(options.at ?? [0, 0, 0])),
  colour,
  emissive: options.emissive ?? [0, 0, 0],
  casts: true,
});

/** A stream of numbers from 0 to 1 that is the same for the same seed. */
const numbers = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

const down: readonly [number, number, number] = [0, -1, 0];
const above: readonly [number, number, number] = [0.3, 2, 0.2];

describe('PathTracer.skyAt', () => {
  it('is as bright as the sky straight up, as the ground straight down, and between them halfway at the horizon', () => {
    const lighting: PathTracer.Lighting = {
      up: [1, 1, 1],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [],
    };

    expect(PathTracer.skyAt(lighting, [0, 1, 0])).toEqual([1, 1, 1]);
    expect(PathTracer.skyAt(lighting, [0, -1, 0])).toEqual([0, 0, 0]);
    expect(PathTracer.skyAt(lighting, [1, 0, 0])).toEqual([0.5, 0.5, 0.5]);
  });
});

describe('PathTracer.radiance', () => {
  it('is the sky where a ray meets nothing', () => {
    const lighting: PathTracer.Lighting = {
      up: [0.2, 0.4, 0.8],
      down: [0.2, 0.4, 0.8],
      environment: Option.none(),
      suns: [],
    };
    const empty = TracedScene.flatten([], []);

    expect(PathTracer.radiance(empty, [0, 0, 0], [0, 0, -1], lighting, numbers(1))).toEqual([
      0.2, 0.4, 0.8,
    ]);
  });

  it('is a matte floor’s colour times the sky above it, however its light is sampled', () => {
    const lighting: PathTracer.Lighting = {
      up: [1, 1, 1],
      down: [1, 1, 1],
      environment: Option.none(),
      suns: [],
    };
    const flat = TracedScene.flatten([floor], [placed(0, [0.5, 0.5, 0.5])]);

    for (let seed = 1; seed <= 20; seed++) {
      const [red] = PathTracer.radiance(flat, above, down, lighting, numbers(seed));
      expect(red).toBeCloseTo(0.5, 6);
    }
  });

  it('is lit by a sun straight above a matte floor as much as Lambert has it, and none of it in a box’s shadow', () => {
    const lighting: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
    };
    const flat = TracedScene.flatten(
      [floor, box],
      [placed(0, [0.5, 0.5, 0.5]), placed(1, [0, 0, 0], { at: [3, 1, 0] })],
    );

    const [lit] = PathTracer.radiance(flat, above, down, lighting, numbers(3));
    const [shaded] = PathTracer.radiance(flat, [3, 0.3, 0], down, lighting, numbers(3));
    expect(lit).toBeCloseTo(0.5 / Math.PI, 6);
    expect(shaded).toBeCloseTo(0, 6);
  });

  it('carries light through as many bounces as it takes, inside a closed box glowing as much as it sends back', () => {
    const lighting: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [],
    };
    // Each wall gives off 1 and sends on 0.8 of what reaches it: 1 + 0.8 + 0.64 + … = 5 in all.
    const flat = TracedScene.flatten(
      [box],
      [placed(0, [0.8, 0.8, 0.8], { emissive: [1, 1, 1], at: [0, 0, 0] })],
    );
    const random = numbers(9);
    const count = 4000;
    let sum = 0;
    for (let path = 0; path < count; path++) {
      const z = 1 - 2 * random();
      const across = Math.sqrt(1 - z * z);
      const angle = 2 * Math.PI * random();
      const way: readonly [number, number, number] = [
        across * Math.cos(angle),
        across * Math.sin(angle),
        z,
      ];
      sum += PathTracer.radiance(flat, [0, 0, 0], way, lighting, random)[0];
    }

    expect(sum / count).toBeGreaterThan(4.85);
    expect(sum / count).toBeLessThan(5.15);
  });

  it('shines off a smooth floor where a sun glances off it toward the eye, more than off a matte one', () => {
    const lighting: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
    };
    const smooth = TracedScene.flatten(
      [floor],
      [
        {
          ...placed(0, [0.5, 0.5, 0.5]),
          material: { _tag: 'Surface', roughness: 0.2, metalness: 0 },
        },
      ],
    );

    const [shine] = PathTracer.radiance(smooth, above, down, lighting, numbers(3));

    expect(shine).toBeGreaterThan(2 * (0.5 / Math.PI));
  });

  it('gives off the light of what glows', () => {
    const lighting: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [],
    };
    const flat = TracedScene.flatten([floor], [placed(0, [0, 0, 0], { emissive: [2, 1, 0.5] })]);

    expect(PathTracer.radiance(flat, above, down, lighting, numbers(5))).toEqual([2, 1, 0.5]);
  });
});

describe('PathTracer.radiance under the sun', () => {
  it('blurs the edge of a shadow as far as the sun is wide, seen from how far it is cast', () => {
    const lighting: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
    };
    // A box a metre across, its edge at x = 0.5, its bottom twenty metres above a floor.
    const flat = TracedScene.flatten(
      [floor, box],
      [placed(0, [1, 1, 1]), placed(1, [0, 0, 0], { at: [0, 20.5, 0] })],
    );
    const litAt = (x: number) => {
      const random = numbers(6);
      const paths = 2000;
      let sum = 0;
      for (let path = 0; path < paths; path++) {
        sum += (PathTracer.radiance(flat, [x, 0.5, 0], down, lighting, random)[0] ?? 0) / paths;
      }
      return sum * Math.PI;
    };

    // Right under the box's edge, half the sun is hidden; a little in or out from it, more or less.
    expect(litAt(0.5)).toBeGreaterThan(0.3);
    expect(litAt(0.5)).toBeLessThan(0.7);
    expect(litAt(0.4)).toBeLessThan(litAt(0.5));
    expect(litAt(0.6)).toBeGreaterThan(litAt(0.5));
    expect(litAt(0)).toBeCloseTo(0, 6);
    expect(litAt(1)).toBeCloseTo(1, 3);
  });
});

describe('PathTracer.radiance through what is clear', () => {
  /** A pane, a box a centimetre thick and ten metres across, clear, a metre above a white matte floor. */
  const paned = TracedScene.flatten(
    [floor, box],
    [
      placed(0, [1, 1, 1]),
      {
        shape: 1,
        matrix: new Three.Matrix4().compose(
          new Three.Vector3(0, 1, 0),
          new Three.Quaternion(),
          new Three.Vector3(10, 0.01, 10),
        ),
        colour: [1, 1, 1],
        emissive: [0, 0, 0],
        casts: false,
        material: { _tag: 'Clear', roughness: 0.05, ior: 1.5 },
      },
    ],
  );
  const seenOf = (
    lighting: PathTracer.Lighting,
    origin: readonly [number, number, number],
    direction: readonly [number, number, number],
  ) => {
    const random = numbers(8);
    const paths = 4000;
    let sum = 0;
    for (let path = 0; path < paths; path++) {
      sum += (PathTracer.radiance(paned, origin, direction, lighting, random)[0] ?? 0) / paths;
    }
    return sum;
  };

  it('lets the floor show through it, as little dimmed as its shine takes, and the sun light the floor through it', () => {
    const sunlit: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
    };

    // Through both its faces, each taking about four hundredths, seen aside from where it mirrors the sun.
    const seen = seenOf(sunlit, [-1, 3, 0.1], [0.287, -0.958, 0]);
    expect(seen).toBeGreaterThan(0.85 / Math.PI);
    // A little more than the floor alone shows: the floor sees itself in the pane too.
    expect(seen).toBeLessThan(1.08 / Math.PI);
  });

  it('shines the sun back off it where it mirrors the sun toward the eye', () => {
    const sunlit: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [-0.6, 0.8, 0], irradiance: [1, 1, 1] }],
    };

    // Seen as the sun mirrors off it toward the eye, and seen aside from that.
    const mirrored = seenOf(sunlit, [3, 5, 0], [-0.6, -0.8, 0]);
    const aside = seenOf(sunlit, [-3, 5, 0], [0.6, -0.8, 0]);
    expect(mirrored).toBeGreaterThan(aside * 3);
  });
});

describe('PathTracer.radiance off cloth', () => {
  /** A white matte floor, under a white sheen as rough as `roughness` if any. */
  const floorOf = (roughness: number | undefined) =>
    TracedScene.flatten(
      [floor],
      [
        {
          ...placed(0, [0.8, 0.8, 0.8]),
          ...(roughness === undefined ? {} : { sheen: { colour: [1, 1, 1], roughness } }),
        },
      ],
    );
  /** The light seen off `flat` from `origin` the way `direction`, on average over many paths, red. */
  const seenOf = (
    flat: TracedScene.Flat,
    lighting: PathTracer.Lighting,
    origin: readonly [number, number, number],
    direction: readonly [number, number, number],
  ) => {
    const random = numbers(4);
    const paths = 4000;
    let sum = 0;
    for (let path = 0; path < paths; path++) {
      sum += (PathTracer.radiance(flat, origin, direction, lighting, random)[0] ?? 0) / paths;
    }
    return sum;
  };

  it('glints where it is seen and lit at a glance, as velvet does', () => {
    const glancing: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [-0.97, 0.24, 0], irradiance: [1, 1, 1] }],
    };
    const seen = [0.97, -0.24, 0] as const;
    const from = [-4, 1, 0] as const;

    expect(seenOf(floorOf(0.5), glancing, from, seen)).toBeGreaterThan(
      seenOf(floorOf(undefined), glancing, from, seen) * 1.5,
    );
  });

  it('glints the colour of its fibres where its sheen is tinted as it is painted, and white where it is not', () => {
    const glancing: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [-0.97, 0.24, 0], irradiance: [1, 1, 1] }],
    };
    const red = (painted: boolean) =>
      TracedScene.flatten(
        [floor],
        [
          {
            ...placed(0, [0.8, 0.05, 0.05]),
            sheen: { colour: [1, 1, 1], roughness: 0.5 },
            sheenPainted: painted,
          },
        ],
      );
    const seen = (flat: TracedScene.Flat) => {
      const random = numbers(4);
      const sum = [0, 0, 0];
      for (let path = 0; path < 2000; path++) {
        const light = PathTracer.radiance(flat, [-4, 1, 0], [0.97, -0.24, 0], glancing, random);
        for (let part = 0; part < 3; part++) {
          sum[part] = (sum[part] ?? 0) + (light[part] ?? 0);
        }
      }
      return sum;
    };
    const [paintedRed = 0, paintedGreen = 0] = seen(red(true));
    const [whiteRed = 0, whiteGreen = 0] = seen(red(false));

    expect(paintedGreen / paintedRed).toBeLessThan((whiteGreen / whiteRed) * 0.5);
  });

  it('sends back no more than reaches it from a sky alike all round', () => {
    const even: PathTracer.Lighting = {
      up: [1, 1, 1],
      down: [1, 1, 1],
      environment: Option.none(),
      suns: [],
    };

    for (const direction of [down, [0.9, -0.44, 0]] as const) {
      const seen = seenOf(floorOf(0.4), even, [-1, 1, 0], direction);
      expect(seen).toBeLessThan(1.02);
      expect(seen).toBeGreaterThan(0.6);
    }
  });
});

describe('PathTracer.radiance off a clear coat', () => {
  /** A matte floor of `colour`, under a clear coat as rough as `roughness` if any. */
  const floorOf = (colour: number, roughness: number | undefined) =>
    TracedScene.flatten(
      [floor],
      [
        {
          ...placed(0, [colour, colour, colour]),
          ...(roughness === undefined ? {} : { coat: { strength: 1, roughness } }),
        },
      ],
    );
  /** The light seen off `flat` from `origin` the way `direction`, on average over many paths, red. */
  const seenOf = (
    flat: TracedScene.Flat,
    lighting: PathTracer.Lighting,
    origin: readonly [number, number, number],
    direction: readonly [number, number, number],
  ) => {
    const random = numbers(6);
    const paths = 4000;
    let sum = 0;
    for (let path = 0; path < paths; path++) {
      sum += (PathTracer.radiance(flat, origin, direction, lighting, random)[0] ?? 0) / paths;
    }
    return sum;
  };
  const even: PathTracer.Lighting = {
    up: [1, 1, 1],
    down: [1, 1, 1],
    environment: Option.none(),
    suns: [],
  };

  it('mirrors a sun off a black surface under it, where bare it shows nothing', () => {
    const sunlit: PathTracer.Lighting = {
      up: [0, 0, 0],
      down: [0, 0, 0],
      environment: Option.none(),
      suns: [{ toward: [-0.6, 0.8, 0], irradiance: [1, 1, 1] }],
    };

    const mirrored = seenOf(floorOf(0, 0.1), sunlit, [3, 4, 0], [-0.6, -0.8, 0]);
    const aside = seenOf(floorOf(0, 0.1), sunlit, [-3, 4, 0], [0.6, -0.8, 0]);
    expect(mirrored).toBeGreaterThan(aside * 10);
    expect(seenOf(floorOf(0, undefined), sunlit, [3, 4, 0], [-0.6, -0.8, 0])).toBeCloseTo(0, 6);
  });

  it('sends back from a sky alike all round what its coat reflects over a black surface, more at a glance, and about all over a white one', () => {
    const square = seenOf(floorOf(0, 0.1), even, [0, 1, 0], down);
    const glancing = seenOf(floorOf(0, 0.1), even, [-4, 1, 0], [0.97, -0.24, 0]);

    expect(square).toBeGreaterThan(0.03);
    expect(square).toBeLessThan(0.06);
    expect(glancing).toBeGreaterThan(square * 2);
    expect(seenOf(floorOf(0.8, 0.1), even, [0, 1, 0], down)).toBeCloseTo(0.8, 1);
  });
});

describe('PathTracer.radiance through skin', () => {
  /** A cube of `material` a centimetre across, at the origin, lit by a sun straight above and nothing else. */
  const cube = (material: TracedScene.Material) =>
    TracedScene.flatten(
      [box],
      [
        {
          shape: 0,
          matrix: new Three.Matrix4().makeScale(0.01, 0.01, 0.01),
          colour: [0.8, 0.5, 0.35],
          emissive: [0, 0, 0],
          casts: true,
          material,
        },
      ],
    );
  const lighting: PathTracer.Lighting = {
    up: [0, 0, 0],
    down: [0, 0, 0],
    environment: Option.none(),
    suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
  };
  /** The light seen on the cube's side a millimetre below its top, which the sun does not reach, on average over many paths. */
  const sideOf = (flat: TracedScene.Flat) => {
    const random = numbers(9);
    const paths = 3000;
    const sum = [0, 0, 0];
    for (let path = 0; path < paths; path++) {
      const seen = PathTracer.radiance(flat, [0.1, 0.004, 0], [-1, 0, 0], lighting, random);
      for (let part = 0; part < 3; part++) {
        sum[part] = (sum[part] ?? 0) + (seen[part] ?? 0) / paths;
      }
    }
    return sum;
  };

  it('lights the side of skin the sun does not reach, by light let in at its top, red the most', () => {
    const [red = 0, green = 0, blue = 0] = sideOf(
      cube({ _tag: 'Skin', roughness: 0.5, radius: [0.00367, 0.00137, 0.00068] }),
    );
    const [plain = 0] = sideOf(cube({ _tag: 'Surface', roughness: 0.5, metalness: 0 }));

    expect(red).toBeGreaterThan(0.01);
    expect(red).toBeGreaterThan(green);
    expect(green).toBeGreaterThan(blue);
    // The sun's disc only just peeks over the side's edge: next to nothing reaches it, far less than skin carries there.
    expect(plain).toBeLessThan(red / 20);
  });
});

describe('PathTracer.radiance through hair', () => {
  /** One strand along x, a centimetre thick, lying at y = 0. */
  const strand = TracedScene.strandsOf(
    new Float32Array([-1, 0, 0, 1, 0, 0]),
    new Float32Array([0.02, 0.02]),
    2,
  );
  const sunAbove: PathTracer.Lighting = {
    up: [0, 0, 0],
    down: [0, 0, 0],
    environment: Option.none(),
    suns: [{ toward: [0, 1, 0], irradiance: [1, 1, 1] }],
  };
  const madeOf = (material: TracedScene.Material): TracedScene.Placed => ({
    shape: 0,
    matrix: new Three.Matrix4(),
    colour: [0, 0, 0],
    emissive: [0, 0, 0],
    casts: true,
    material,
  });

  it('shines white off a strand of black hair where a sun glances off it, as nothing matte of its colour does', () => {
    const black: TracedScene.Material = {
      _tag: 'Hair',
      absorption: [50, 50, 50],
      roughness: 0.3,
      radialRoughness: 0.3,
      tilt: 0,
      ior: 1.55,
    };
    const hair = TracedScene.flatten([strand], [madeOf(black)]);
    const matte = TracedScene.flatten([strand], [madeOf(TracedScene.matte)]);

    const [shine] = PathTracer.radiance(hair, [0, 1, 0], down, sunAbove, numbers(2));
    const [dull] = PathTracer.radiance(matte, [0, 1, 0], down, sunAbove, numbers(2));

    expect(shine).toBeGreaterThan(0.05);
    expect(dull).toBeCloseTo(0, 6);
  });
});

describe('PathTracer.lightingOf', () => {
  it('lights a path as Three lights the scene: its hemisphere as the sky, its directional lights as suns', () => {
    const scene = new Three.Scene();
    scene.add(new Three.HemisphereLight(0xffffff, 0x000000, Math.PI));
    const sun = new Three.DirectionalLight(0xffffff, 2);
    sun.position.set(0, 4, 3);
    scene.add(sun);

    const lighting = PathTracer.lightingOf(scene);

    expect(lighting.up[0]).toBeCloseTo(1, 6);
    expect(lighting.down[0]).toBeCloseTo(0, 6);
    expect(lighting.suns).toHaveLength(1);
    expect(lighting.suns[0]?.toward[1]).toBeCloseTo(0.8, 6);
    expect(lighting.suns[0]?.toward[2]).toBeCloseTo(0.6, 6);
    expect(lighting.suns[0]?.irradiance[0]).toBeCloseTo(2, 6);
  });
});

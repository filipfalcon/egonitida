import * as Three from 'three/webgpu';

/**
 * A sky as a picture all round a scene, as Three reads an environment: lighting what the scene holds from every way at once, and reflected in what shines, as a game draws it, and lighting a photograph's every path that leaves the scene, as `PathTracer` and `Photo` read it, so both are lit by the one sky.
 */

/** How many pixels the picture of a sky has, down it; it has twice as many across, a way for each. */
const HEIGHT = 32;

/** A sky as bright as `up` straight up, `down` straight down, and between them as far up as a way looks, `intensity` times, as a hemisphere light of those colours lights what it falls on: each way as bright as its colour times the intensity over π. */
export const gradient = (
  up: Three.Color,
  down: Three.Color,
  intensity: number,
): Three.DataTexture => {
  const width = HEIGHT * 2;
  const data = new Float32Array(width * HEIGHT * 4);
  for (let row = 0; row < HEIGHT; row++) {
    // Each row as far up as Three's equirectangular picture puts it, from straight down at the first.
    const rise = Math.sin(((row + 0.5) / HEIGHT - 0.5) * Math.PI);
    const share = 0.5 + 0.5 * rise;
    const scale = intensity / Math.PI;
    const colour = [
      (down.r + (up.r - down.r) * share) * scale,
      (down.g + (up.g - down.g) * share) * scale,
      (down.b + (up.b - down.b) * share) * scale,
    ];
    for (let column = 0; column < width; column++) {
      data.set([...colour, 1], (row * width + column) * 4);
    }
  }
  const sky = new Three.DataTexture(data, width, HEIGHT, Three.RGBAFormat, Three.FloatType);
  sky.mapping = Three.EquirectangularReflectionMapping;
  sky.colorSpace = Three.LinearSRGBColorSpace;
  sky.magFilter = Three.LinearFilter;
  sky.minFilter = Three.LinearFilter;
  sky.needsUpdate = true;
  return sky;
};

/** How much light the sun straight overhead gives a surface facing it, unless told otherwise: as a directional light's intensity. */
export const SUNLIGHT = 4;

/** How many pixels the picture of an atmosphere has, down it; it has twice as many across. Fine enough for the horizon's glow and the haze about the sun, which is drawn as a light. */
const ATMOSPHERE_HEIGHT = 128;

/**
 * The wavelengths an atmosphere is worked out at, in nanometres, every 20 from 390 to 710, as Bruneton works his out (2017), rather than at a red, a green, and a blue: the air's molecules scatter as the fourth power of a wavelength, so a single wavelength for each of a screen's colours would make the sky far bluer than any it shows. Beyond them, an eye sees almost nothing.
 */
export const WAVELENGTHS = Array.from({ length: 17 }, (_, index) => 390 + index * 20);

/** How far apart the wavelengths are, in nanometres. */
const BETWEEN = 20;

/** The sunlight above the air, per nanometre, every 10 from 360, as Bruneton has it from Kurucz's measurements, in watts per square metre. */
const SOLAR = [
  1.11776, 1.14259, 1.01249, 1.14716, 1.72765, 1.73054, 1.6887, 1.61253, 1.91198, 2.03474, 2.02042,
  2.02212, 1.93377, 1.95809, 1.91686, 1.8298, 1.8685, 1.8931, 1.85149, 1.8504, 1.8341, 1.8345,
  1.8147, 1.78158, 1.7533, 1.6965, 1.68194, 1.64654, 1.6048, 1.52143, 1.55622, 1.5113, 1.474,
  1.4482, 1.41018, 1.36775, 1.34188, 1.31429, 1.28303, 1.26758, 1.2367, 1.2082, 1.18737, 1.14683,
  1.12362, 1.1058, 1.07124, 1.04992,
] as const;

/** How much light a molecule of ozone takes in, every 10 nanometres from 360, as Bruneton has it from Serdyuchenko's measurements, in square metres. */
const OZONE_CROSS_SECTION = [
  1.18e-27, 2.182e-28, 2.818e-28, 6.636e-28, 1.527e-27, 2.763e-27, 5.52e-27, 8.451e-27, 1.582e-26,
  2.316e-26, 3.669e-26, 4.924e-26, 7.752e-26, 9.016e-26, 1.48e-25, 1.602e-25, 2.139e-25, 2.755e-25,
  3.091e-25, 3.5e-25, 4.266e-25, 4.672e-25, 4.398e-25, 4.701e-25, 5.019e-25, 4.305e-25, 3.74e-25,
  3.215e-25, 2.662e-25, 2.238e-25, 1.852e-25, 1.473e-25, 1.209e-25, 9.423e-26, 7.455e-26, 6.566e-26,
  5.105e-26, 4.15e-26, 4.228e-26, 3.237e-26, 2.451e-26, 2.801e-26, 2.534e-26, 1.624e-26, 1.465e-26,
  2.078e-26, 1.383e-26, 7.105e-27,
] as const;

/** How much each of the `WAVELENGTHS` stirs an eye's three kinds of response, as the CIE's standard observer of 1931 has it: x̄, ȳ, z̄. */
const MATCHING = [
  [0.004243, 0.00012, 0.02005001],
  [0.04351, 0.00121, 0.2074],
  [0.2839, 0.0116, 1.3856],
  [0.3362, 0.038, 1.77211],
  [0.19536, 0.09098, 1.28764],
  [0.03201, 0.20802, 0.46518],
  [0.0093, 0.503, 0.1582],
  [0.1655, 0.862, 0.04216],
  [0.4334499, 0.9949501, 0.008749999],
  [0.7621, 0.952, 0.0021],
  [1.0263, 0.757, 0.0011],
  [1.0026, 0.503, 0.00034],
  [0.6424, 0.265, 0.00004999999],
  [0.2835, 0.107, 0],
  [0.0874, 0.032, 0],
  [0.0227, 0.00821, 0],
  [0.005790346, 0.002091, 0],
] as const;

/** From what an eye's three kinds of response make of a light to its linear sRGB, as the sRGB standard turns them. */
const XYZ_TO_SRGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
] as const;

/** How much of each colour of a screen, red, green, and blue, linear, each wavelength of the sunlight above the air makes, as much light as it brings: a light worked out wavelength by wavelength, each a share of the sunlight there, comes to its colour on a screen weighed by these. */
const SHOWN = WAVELENGTHS.map((wavelength) => {
  const response = MATCHING[(wavelength - 390) / BETWEEN] ?? [0, 0, 0];
  const sunlight = SOLAR[(wavelength - 360) / 10] ?? 0;
  return XYZ_TO_SRGB.map(
    ([x, y, z]) => (x * response[0] + y * response[1] + z * response[2]) * sunlight * BETWEEN,
  );
});

/** A light worked out wavelength by wavelength, each of the `WAVELENGTHS` a share of the sunlight above the air there, as a screen shows it, red, green, and blue, linear: as the CIE's standard observer sees each wavelength, so a light of many wavelengths shows as an eye sees it, not as three of them would. */
export const shown = (light: ReadonlyArray<number>): readonly [number, number, number] => {
  const colour = [0, 0, 0];
  SHOWN.forEach((weights, index) => {
    for (let part = 0; part < 3; part++) {
      colour[part] = (colour[part] ?? 0) + (weights[part] ?? 0) * (light[index] ?? 0);
    }
  });
  return [colour[0] ?? 0, colour[1] ?? 0, colour[2] ?? 0];
};

// The Earth and its air, as Bruneton's precomputed atmosphere has them (2017), in metres.
const GROUND = 6360e3;
const TOP = 6460e3;
/** Rayleigh scattering by the air's molecules at the ground, each wavelength, per metre, as the fourth power of the wavelength, thinning by e every `RAYLEIGH_HEIGHT` up. */
const RAYLEIGH = WAVELENGTHS.map((wavelength) => 1.24062e-6 * (wavelength / 1000) ** -4);
const RAYLEIGH_HEIGHT = 8000;
/** Mie scattering and extinction by the haze at the ground, per metre, alike at every wavelength, thinning by e every `MIE_HEIGHT` up, and how far forward it scatters. */
const MIE_SCATTERING = 3.996e-6;
const MIE_EXTINCTION = 4.44e-6;
const MIE_HEIGHT = 1200;
const MIE_FORWARD = 0.8;
/** Absorption by ozone, each wavelength, per metre, three hundred Dobson units of it, densest `OZONE_MIDDLE` up and thinning to none `OZONE_WIDTH` above and below: what keeps a twilight sky blue. */
const OZONE = WAVELENGTHS.map(
  (wavelength) => ((300 * 2.687e20) / 15000) * (OZONE_CROSS_SECTION[(wavelength - 360) / 10] ?? 0),
);
const OZONE_MIDDLE = 25000;
const OZONE_WIDTH = 15000;
/** How high the eye is above the ground. */
const EYE = 2;
/** How many steps a way through the air is taken in, toward the eye and toward the sun. */
const VIEW_STEPS = 40;
const SUN_STEPS = 24;

/** A light or a share of one, each of the `WAVELENGTHS`. */
type Spectrum = ReadonlyArray<number>;

/** How many of the `WAVELENGTHS` there are. */
const PARTS = WAVELENGTHS.length;

/** How many heights and angles to straight up what the air lets through toward the sun is worked out for. */
const THROUGH_HEIGHTS = 64;
const THROUGH_ANGLES = 256;

/** What the air lets through toward the sun from a point, each wavelength, written into `into`: by its place, and the way toward the sun. */
type Through = (
  point: readonly [number, number, number],
  sun: readonly [number, number, number],
  into: Float64Array,
) => void;

/** What the air lets through, as `throughAir` works it out, worked out once for every height and angle to straight up, as Bruneton's atmosphere keeps it, and read between them: so the sky need not walk to the sun from every point it scatters at. Heights are kept closer near the ground, where the air is thickest. */
const throughTable = (haze: number): Through => {
  const table = new Float32Array(THROUGH_HEIGHTS * THROUGH_ANGLES * PARTS);
  for (let level = 0; level < THROUGH_HEIGHTS; level++) {
    const height = (level / (THROUGH_HEIGHTS - 1)) ** 2 * (TOP - GROUND);
    for (let angle = 0; angle < THROUGH_ANGLES; angle++) {
      const cosine = (angle / (THROUGH_ANGLES - 1)) * 2 - 1;
      const through = throughAir(
        [0, GROUND + height, 0],
        [Math.sqrt(Math.max(1 - cosine * cosine, 0)), cosine, 0],
        haze,
      );
      table.set(through, (level * THROUGH_ANGLES + angle) * PARTS);
    }
  }
  return (point, sun, into) => {
    const up = Math.hypot(...point);
    const cosine = (point[0] * sun[0] + point[1] * sun[1] + point[2] * sun[2]) / up;
    const level =
      Math.sqrt(Math.min(Math.max((up - GROUND) / (TOP - GROUND), 0), 1)) * (THROUGH_HEIGHTS - 1);
    const angle = Math.min(Math.max((cosine + 1) / 2, 0), 1) * (THROUGH_ANGLES - 1);
    const low = Math.floor(level);
    const left = Math.floor(angle);
    const high = Math.min(low + 1, THROUGH_HEIGHTS - 1);
    const right = Math.min(left + 1, THROUGH_ANGLES - 1);
    const across = angle - left;
    const rise = level - low;
    const lowLeft = (low * THROUGH_ANGLES + left) * PARTS;
    const lowRight = (low * THROUGH_ANGLES + right) * PARTS;
    const highLeft = (high * THROUGH_ANGLES + left) * PARTS;
    const highRight = (high * THROUGH_ANGLES + right) * PARTS;
    for (let part = 0; part < PARTS; part++) {
      into[part] =
        ((table[lowLeft + part] ?? 0) * (1 - across) + (table[lowRight + part] ?? 0) * across) *
          (1 - rise) +
        ((table[highLeft + part] ?? 0) * (1 - across) + (table[highRight + part] ?? 0) * across) *
          rise;
    }
  };
};

/** How many heights and sun angles the light scattered many times is worked out for, and how many ways about each point and steps along each. */
const MANY_HEIGHTS = 32;
const MANY_ANGLES = 32;
const MANY_WAYS = 64;
const MANY_STEPS = 20;

/**
 * The light the air scatters more than once toward any way, each wavelength, at every height and angle of the sun to straight up there, as Hillaire works it out (2020): the light scattered twice, as if every scattering scattered alike every way, and the share of it scattered again, added up as a geometric series. `manyAt` reads it.
 */
const manyTimes = (haze: number, through: Through, ground: Spectrum): Float32Array => {
  const table = new Float32Array(MANY_HEIGHTS * MANY_ANGLES * PARTS);
  const everyWay = 1 / (4 * Math.PI);
  // Ways evenly about a sphere, on a Fibonacci spiral.
  const ways = Array.from({ length: MANY_WAYS }, (_, index) => {
    const up = 1 - (2 * (index + 0.5)) / MANY_WAYS;
    const round = Math.sqrt(1 - up * up);
    const turn = index * Math.PI * (3 - Math.sqrt(5));
    return [round * Math.cos(turn), up, round * Math.sin(turn)] as const;
  });
  const twice = new Float64Array(PARTS);
  const again = new Float64Array(PARTS);
  const kept = new Float64Array(PARTS);
  const sunlit = new Float64Array(PARTS);
  for (let level = 0; level < MANY_HEIGHTS; level++) {
    const height = ((level + 0.5) / MANY_HEIGHTS) * (TOP - GROUND);
    const origin = [0, GROUND + height, 0] as const;
    for (let angle = 0; angle < MANY_ANGLES; angle++) {
      const cosine = ((angle + 0.5) / MANY_ANGLES) * 2 - 1;
      const sun = [Math.sqrt(1 - cosine * cosine), cosine, 0] as const;
      twice.fill(0);
      again.fill(0);
      for (const way of ways) {
        const onGround = sphereAlong(origin, way, GROUND, true);
        const far = onGround ?? sphereAlong(origin, way, TOP, false) ?? 0;
        kept.fill(1);
        for (let step = 0; step < MANY_STEPS; step++) {
          const length = far / MANY_STEPS;
          const at = (step + 0.5) * length;
          const point = [
            origin[0] + way[0] * at,
            origin[1] + way[1] * at,
            origin[2] + way[2] * at,
          ] as const;
          const { rayleigh, mie, ozone } = thicknessAt(Math.hypot(...point) - GROUND);
          through(point, sun, sunlit);
          for (let part = 0; part < PARTS; part++) {
            const scattering = (RAYLEIGH[part] ?? 0) * rayleigh + MIE_SCATTERING * haze * mie;
            const extinction =
              (RAYLEIGH[part] ?? 0) * rayleigh +
              MIE_EXTINCTION * haze * mie +
              (OZONE[part] ?? 0) * ozone;
            const reaching = kept[part] ?? 0;
            twice[part] =
              (twice[part] ?? 0) + reaching * scattering * everyWay * (sunlit[part] ?? 0) * length;
            again[part] = (again[part] ?? 0) + reaching * scattering * length;
            kept[part] = reaching * Math.exp(-extinction * length);
          }
        }
        if (onGround !== undefined) {
          const point = [
            origin[0] + way[0] * onGround,
            origin[1] + way[1] * onGround,
            origin[2] + way[2] * onGround,
          ] as const;
          const up = Math.hypot(...point);
          const facing = Math.max(
            (point[0] * sun[0] + point[1] * sun[1] + point[2] * sun[2]) / up,
            0,
          );
          through(point, sun, sunlit);
          for (let part = 0; part < PARTS; part++) {
            twice[part] =
              (twice[part] ?? 0) +
              ((kept[part] ?? 0) * (ground[part] ?? 0) * (sunlit[part] ?? 0) * facing) / Math.PI;
          }
        }
      }
      for (let part = 0; part < PARTS; part++) {
        const scattered = (twice[part] ?? 0) / MANY_WAYS;
        const share = (again[part] ?? 0) / MANY_WAYS;
        table[(level * MANY_ANGLES + angle) * PARTS + part] =
          scattered / (1 - Math.min(share, 0.99));
      }
    }
  }
  return table;
};

/** The light `table` holds scattered many times toward any way at `point`, the sun the way `sun`, each wavelength, between its nearest heights and angles, written into `into`. */
const manyAt = (
  table: Float32Array,
  point: readonly [number, number, number],
  sun: readonly [number, number, number],
  into: Float64Array,
) => {
  const up = Math.hypot(...point);
  const cosine = (point[0] * sun[0] + point[1] * sun[1] + point[2] * sun[2]) / up;
  const level = Math.min(
    Math.max(((up - GROUND) / (TOP - GROUND)) * MANY_HEIGHTS - 0.5, 0),
    MANY_HEIGHTS - 1,
  );
  const angle = Math.min(Math.max(((cosine + 1) / 2) * MANY_ANGLES - 0.5, 0), MANY_ANGLES - 1);
  const low = Math.floor(level);
  const left = Math.floor(angle);
  const high = Math.min(low + 1, MANY_HEIGHTS - 1);
  const right = Math.min(left + 1, MANY_ANGLES - 1);
  const across = angle - left;
  const rise = level - low;
  const lowLeft = (low * MANY_ANGLES + left) * PARTS;
  const lowRight = (low * MANY_ANGLES + right) * PARTS;
  const highLeft = (high * MANY_ANGLES + left) * PARTS;
  const highRight = (high * MANY_ANGLES + right) * PARTS;
  for (let part = 0; part < PARTS; part++) {
    into[part] =
      ((table[lowLeft + part] ?? 0) * (1 - across) + (table[lowRight + part] ?? 0) * across) *
        (1 - rise) +
      ((table[highLeft + part] ?? 0) * (1 - across) + (table[highRight + part] ?? 0) * across) *
        rise;
  }
};

/** How an atmosphere is told: the way toward the sun, of any length; how hazy the air is, 1 as Bruneton's air, as clean as high on a mountain, its haze letting through all but half a percent of the light straight up, and a usual clear day's some ten to thirty times as hazy; the colour of the ground beneath the horizon; and how much light the sun straight overhead gives. */
export interface AtmosphereTold {
  readonly sun: Three.Vector3;
  readonly haze?: number;
  readonly ground?: Three.Color;
  readonly sunlight?: number;
}

/** A sky as the air scatters the sunlight, and the sunlight through it: the picture all round a scene, as `gradient` makes one, and the sun's light as a directional light gives it, its colour of brightness one and its intensity. */
export interface Atmosphere {
  readonly picture: Three.DataTexture;
  readonly sunlight: { readonly colour: Three.Color; readonly intensity: number };
}

/** Where the ray from `origin` going `way`, of length one, leaves the sphere of radius `radius` about the Earth's middle, or meets it from outside first if `entering`; none if it misses it. */
const sphereAlong = (
  origin: readonly [number, number, number],
  way: readonly [number, number, number],
  radius: number,
  entering: boolean,
): number | undefined => {
  const b = origin[0] * way[0] + origin[1] * way[1] + origin[2] * way[2];
  const c = origin[0] ** 2 + origin[1] ** 2 + origin[2] ** 2 - radius * radius;
  const disc = b * b - c;
  if (disc < 0) {
    return undefined;
  }
  const along = entering ? -b - Math.sqrt(disc) : -b + Math.sqrt(disc);
  return along > 0 ? along : undefined;
};

/** How thick the air is at `height` above the ground: its molecules, its haze, and its ozone, each as a share of how thick it is where it is thickest. */
const thicknessAt = (height: number) => ({
  rayleigh: Math.exp(-height / RAYLEIGH_HEIGHT),
  mie: Math.exp(-height / MIE_HEIGHT),
  ozone: Math.max(0, 1 - Math.abs(height - OZONE_MIDDLE) / OZONE_WIDTH),
});

/** How much of each wavelength the air lets through along `way` from `origin` to the top of the air, through `haze` times Bruneton's haze: none where the Earth is in the way. */
const throughAir = (
  origin: readonly [number, number, number],
  way: readonly [number, number, number],
  haze: number,
): Spectrum => {
  if (sphereAlong(origin, way, GROUND, true) !== undefined) {
    return Array.from({ length: PARTS }, () => 0);
  }
  const far = sphereAlong(origin, way, TOP, false) ?? 0;
  const depth = Array.from({ length: PARTS }, () => 0);
  for (let step = 0; step < SUN_STEPS; step++) {
    // Denser near where it starts, where the air is thickest.
    const from = far * (step / SUN_STEPS) ** 2;
    const to = far * ((step + 1) / SUN_STEPS) ** 2;
    const at = (from + to) / 2;
    const point = [origin[0] + way[0] * at, origin[1] + way[1] * at, origin[2] + way[2] * at];
    const { rayleigh, mie, ozone } = thicknessAt(Math.hypot(...point) - GROUND);
    for (let part = 0; part < PARTS; part++) {
      depth[part] =
        (depth[part] ?? 0) +
        ((RAYLEIGH[part] ?? 0) * rayleigh +
          MIE_EXTINCTION * haze * mie +
          (OZONE[part] ?? 0) * ozone) *
          (to - from);
    }
  }
  return depth.map((part) => Math.exp(-part));
};

/** Three smooth bumps across the wavelengths, about blue, green, and red, of which a surface's reflectance is made. */
const BUMPS = [450, 540, 620].map((middle) =>
  WAVELENGTHS.map((wavelength) => Math.exp(-(((wavelength - middle) / 45) ** 2))),
);

/** The inverse of a 3 × 3 matrix, by rows. */
const inverse = (m: ReadonlyArray<ReadonlyArray<number>>) => {
  const at = (row: number, column: number) => m[row]?.[column] ?? 0;
  const cofactor = (row: number, column: number) => {
    const rows = [0, 1, 2].filter((r) => r !== row);
    const columns = [0, 1, 2].filter((c) => c !== column);
    const [r0 = 0, r1 = 0] = rows;
    const [c0 = 0, c1 = 0] = columns;
    return (
      ((row + column) % 2 === 0 ? 1 : -1) * (at(r0, c0) * at(r1, c1) - at(r0, c1) * at(r1, c0))
    );
  };
  const determinant =
    at(0, 0) * cofactor(0, 0) + at(0, 1) * cofactor(0, 1) + at(0, 2) * cofactor(0, 2);
  return [0, 1, 2].map((row) => [0, 1, 2].map((column) => cofactor(column, row) / determinant));
};

/**
 * How much of each wavelength a surface of `colour`, in linear sRGB, reflects, as smooth across the wavelengths as three bumps make it: so that under `light`, worked out wavelength by wavelength, it shows `colour` times what a white surface shows, as a camera balanced to that light shows it. Never less than none.
 */
const reflectanceOf = (colour: readonly [number, number, number], light: Spectrum): Spectrum => {
  const white = shown(light);
  // What each bump shows under the light, as a share of what white shows, each of the screen's colours.
  const bumps = BUMPS.map((bump) => shown(bump.map((share, part) => share * (light[part] ?? 0))));
  const matrix = [0, 1, 2].map((part) =>
    bumps.map((bump) => (bump[part] ?? 0) / (white[part] || 1)),
  );
  const weights = inverse(matrix).map((row) =>
    row.reduce((sum, value, part) => sum + value * (colour[part] ?? 0), 0),
  );
  return WAVELENGTHS.map((_, part) =>
    Math.max(
      BUMPS.reduce((sum, bump, index) => sum + (bump[part] ?? 0) * (weights[index] ?? 0), 0),
      0,
    ),
  );
};

/**
 * A sky as the air scatters the sunlight, once as Nishita's model of it works it out (1993) and many times as Hillaire's does (2020), with the Earth's air and the sunlight above it as Bruneton has them (2017), wavelength by wavelength, and shown as an eye sees each, as the CIE's standard observer has it: its molecules scattering blue more than red, which turns the sky blue and a setting sun red; its haze scattering every colour, mostly forward, which whitens the horizon and glows about the sun; and its ozone taking orange, which keeps a twilight sky blue. Below the horizon, the ground, as its colour lit by the sun and the sky. Balanced as a camera set to daylight balances it, so the sun straight overhead is white; the sunlight as `told.sunlight` makes it, with the sun overhead, and the sky in the same light.
 */
export const atmosphere = (told: AtmosphereTold): Atmosphere => {
  const haze = told.haze ?? 1;
  const ground = told.ground ?? new Three.Color(0.1, 0.1, 0.1);
  const strength = told.sunlight ?? SUNLIGHT;
  const sunWay = told.sun.clone().normalize();
  const sun = [sunWay.x, sunWay.y, sunWay.z] as const;
  const eye = [0, GROUND + EYE, 0] as const;
  // As a camera set to daylight balances it: what the air lets through with the sun overhead, white.
  const overheadLight = throughAir(eye, [0, 1, 0], haze);
  const overhead = shown(overheadLight);
  const groundReflects = reflectanceOf([ground.r, ground.g, ground.b], overheadLight);
  const toSun = throughTable(haze);
  const many = manyTimes(haze, toSun, groundReflects);
  const balanced = (light: Spectrum) =>
    shown(light).map((part, index) => part / (overhead[index] || 1));
  const phases = (cosine: number) => {
    const rayleigh = (3 / (16 * Math.PI)) * (1 + cosine * cosine);
    const g = MIE_FORWARD;
    const mie =
      ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + cosine * cosine)) /
      ((2 + g * g) * (1 + g * g - 2 * g * cosine) ** 1.5);
    return { rayleigh, mie };
  };

  /** What the air scatters toward the eye looking `way`, before `far`, each wavelength, and how much of what lies at `far` reaches the eye. */
  const scattered = (way: readonly [number, number, number], far: number) => {
    const light = Array.from({ length: PARTS }, () => 0);
    const depth = Array.from({ length: PARTS }, () => 0);
    const sunlit = new Float64Array(PARTS);
    const again = new Float64Array(PARTS);
    const { rayleigh: rayleighPhase, mie: miePhase } = phases(
      way[0] * sun[0] + way[1] * sun[1] + way[2] * sun[2],
    );
    for (let step = 0; step < VIEW_STEPS; step++) {
      const from = far * (step / VIEW_STEPS) ** 2;
      const to = far * ((step + 1) / VIEW_STEPS) ** 2;
      const at = (from + to) / 2;
      const length = to - from;
      const point = [eye[0] + way[0] * at, eye[1] + way[1] * at, eye[2] + way[2] * at] as const;
      const { rayleigh, mie, ozone } = thicknessAt(Math.hypot(...point) - GROUND);
      toSun(point, sun, sunlit);
      manyAt(many, point, sun, again);
      for (let part = 0; part < PARTS; part++) {
        const extinction =
          (RAYLEIGH[part] ?? 0) * rayleigh +
          MIE_EXTINCTION * haze * mie +
          (OZONE[part] ?? 0) * ozone;
        // Halfway through this step, what the air lets through from it to the eye.
        const reaching = Math.exp(-((depth[part] ?? 0) + (extinction * length) / 2));
        const scattering =
          (RAYLEIGH[part] ?? 0) * rayleigh * rayleighPhase + MIE_SCATTERING * haze * mie * miePhase;
        // Scattered once from the sun, and many times from everywhere.
        const everywhere =
          ((RAYLEIGH[part] ?? 0) * rayleigh + MIE_SCATTERING * haze * mie) * (again[part] ?? 0);
        light[part] =
          (light[part] ?? 0) + reaching * (scattering * (sunlit[part] ?? 0) + everywhere) * length;
        depth[part] = (depth[part] ?? 0) + extinction * length;
      }
    }
    return { light, through: depth.map((part) => Math.exp(-part)) };
  };

  const height = ATMOSPHERE_HEIGHT;
  const width = height * 2;
  const data = new Float32Array(width * height * 4);
  const wayOf = (column: number, row: number) => {
    // Each pixel the way Three's equirectangular picture puts it: across from -x round, up from straight down.
    const around = ((column + 0.5) / width - 0.5) * 2 * Math.PI;
    const rise = ((row + 0.5) / height - 0.5) * Math.PI;
    return [
      Math.cos(rise) * Math.cos(around),
      Math.sin(rise),
      Math.cos(rise) * Math.sin(around),
    ] as const;
  };
  // The sky above the horizon first, and what it lights the ground with, each wavelength.
  const skyLight = Array.from({ length: PARTS }, () => 0);
  for (let row = height / 2; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const way = wayOf(column, row);
      const far = sphereAlong(eye, way, TOP, false) ?? 0;
      const { light } = scattered(way, far);
      const colour = balanced(light).map((part) => part * strength);
      data.set([colour[0] ?? 0, colour[1] ?? 0, colour[2] ?? 0, 1], (row * width + column) * 4);
      const solid =
        ((2 * Math.PI) / width) *
        (Math.PI / height) *
        Math.cos(((row + 0.5) / height - 0.5) * Math.PI);
      for (let part = 0; part < PARTS; part++) {
        skyLight[part] = (skyLight[part] ?? 0) + (light[part] ?? 0) * way[1] * solid;
      }
    }
  }
  // The ground: what it reflects of the sun through the air and of the sky, over π, through the air between it and the eye.
  const sunOnGround = throughAir(eye, sun, haze).map((part) => part * Math.max(sun[1], 0));
  for (let row = 0; row < height / 2; row++) {
    for (let column = 0; column < width; column++) {
      const way = wayOf(column, row);
      const far = sphereAlong(eye, way, GROUND, true) ?? sphereAlong(eye, way, TOP, false) ?? 0;
      const { light, through } = scattered(way, far);
      const seen = light.map(
        (air, part) =>
          air +
          (((groundReflects[part] ?? 0) * ((sunOnGround[part] ?? 0) + (skyLight[part] ?? 0))) /
            Math.PI) *
            (through[part] ?? 0),
      );
      const colour = balanced(seen).map((part) => part * strength);
      data.set([colour[0] ?? 0, colour[1] ?? 0, colour[2] ?? 0, 1], (row * width + column) * 4);
    }
  }
  const picture = new Three.DataTexture(data, width, height, Three.RGBAFormat, Three.FloatType);
  picture.mapping = Three.EquirectangularReflectionMapping;
  picture.colorSpace = Three.LinearSRGBColorSpace;
  picture.magFilter = Three.LinearFilter;
  picture.minFilter = Three.LinearFilter;
  picture.needsUpdate = true;
  const [red = 0, green = 0, blue = 0] = balanced(throughAir(eye, sun, haze));
  const bright = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return {
    picture,
    sunlight: {
      colour:
        bright > 0
          ? new Three.Color(red / bright, green / bright, blue / bright)
          : new Three.Color(1, 1, 1),
      intensity: strength * bright,
    },
  };
};

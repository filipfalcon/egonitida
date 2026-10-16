import { describe, expect, it } from '@effect/vitest';
import * as Three from 'three/webgpu';
import * as PathTracer from '#src/PathTracer.ts';
import * as Sky from '#src/Sky.ts';

describe('Sky.gradient', () => {
  it('is as bright as a hemisphere light of its colours is, straight up, straight down, and halfway at the horizon', () => {
    const up = new Three.Color(1, 0.5, 0.25);
    const down = new Three.Color(0, 0, 0.5);
    const sky = Sky.gradient(up, down, Math.PI);
    const scene = new Three.Scene();
    scene.environment = sky;

    const lighting = PathTracer.lightingOf(scene);

    const [upRed, upGreen] = PathTracer.skyAt(lighting, [0, 1, 0]);
    const [, , downBlue] = PathTracer.skyAt(lighting, [0, -1, 0]);
    const [horizonRed] = PathTracer.skyAt(lighting, [1, 0, 0]);
    expect(upRed).toBeCloseTo(1, 1);
    expect(upGreen).toBeCloseTo(0.5, 1);
    expect(downBlue).toBeCloseTo(0.5, 1);
    expect(horizonRed).toBeCloseTo(0.5, 1);
  });

  it('lies about the scene as Three reads an environment: a picture all round it, every way once', () => {
    const sky = Sky.gradient(new Three.Color(1, 1, 1), new Three.Color(0, 0, 0), 1);

    expect(sky.mapping).toBe(Three.EquirectangularReflectionMapping);
    expect(sky.image.width).toBe(2 * sky.image.height);
  });
});

/** The way `degrees` above the horizon, turned `around` degrees about straight up from +x toward +z. */
const wayAt = (degrees: number, around = 0): PathTracer.Point => {
  const up = (degrees * Math.PI) / 180;
  const turn = (around * Math.PI) / 180;
  return [Math.cos(up) * Math.cos(turn), Math.sin(up), Math.cos(up) * Math.sin(turn)];
};

/** How bright `colour` looks, as the eye weighs its colours. */
const brightness = ([red = 0, green = 0, blue = 0]: ReadonlyArray<number>) =>
  0.2126 * red + 0.7152 * green + 0.0722 * blue;

/** The sky `sky` makes, as a path reads it. */
const lightingOf = (sky: Sky.Atmosphere) => {
  const scene = new Three.Scene();
  scene.environment = sky.picture;
  return PathTracer.lightingOf(scene);
};

describe('Sky.shown', () => {
  it('shows a light of many wavelengths as an eye sees it: sunlight scattered as the fourth power of its wavelength, against the sunlight, as the CIE’s observer sees it every five nanometres', () => {
    const scattered = Sky.WAVELENGTHS.map((wavelength) => (wavelength / 550) ** -4);
    const [red, green, blue] = Sky.shown(scattered);
    const [sunRed, sunGreen, sunBlue] = Sky.shown(Sky.WAVELENGTHS.map(() => 1));
    const relative = [red / sunRed, green / sunGreen, blue / sunBlue];

    expect((relative[0] ?? 0) / (relative[1] ?? 1)).toBeCloseTo(0.513, 1);
    expect((relative[2] ?? 0) / (relative[1] ?? 1)).toBeCloseTo(2.335, 1);
  });
});

describe('Sky.atmosphere', () => {
  const high = Sky.atmosphere({ sun: new Three.Vector3(...wayAt(60)) });
  const setting = Sky.atmosphere({ sun: new Three.Vector3(...wayAt(3)) });
  const green = Sky.atmosphere({
    sun: new Three.Vector3(...wayAt(60)),
    ground: new Three.Color(0.1, 0.4, 0.1),
  });

  it('is bluer straight up than by the horizon, and brighter by the horizon, the sun high', () => {
    const lighting = lightingOf(high);
    const [upRed, , upBlue] = PathTracer.skyAt(lighting, wayAt(89, 180));
    const [byRed, , byBlue] = PathTracer.skyAt(lighting, wayAt(3, 180));

    expect(upBlue / upRed).toBeGreaterThan(byBlue / byRed);
    expect(upBlue).toBeGreaterThan(upRed * 2);
    expect(brightness(PathTracer.skyAt(lighting, wayAt(3, 180)))).toBeGreaterThan(
      brightness(PathTracer.skyAt(lighting, wayAt(89, 180))),
    );
  });

  it('is brightest about the sun, its haze scattering the sunlight forward', () => {
    const lighting = lightingOf(high);

    expect(brightness(PathTracer.skyAt(lighting, wayAt(50)))).toBeGreaterThan(
      brightness(PathTracer.skyAt(lighting, wayAt(50, 180))) * 2,
    );
  });

  it('gives sunlight through the air, white with the sun high and dimmer and redder as it sets', () => {
    const { colour, intensity } = high.sunlight;
    const low = setting.sunlight;

    expect(intensity).toBeGreaterThan(0.8 * Sky.SUNLIGHT);
    expect(intensity).toBeLessThan(Sky.SUNLIGHT);
    expect(colour.b / colour.r).toBeGreaterThan(0.85);
    expect(low.intensity).toBeLessThan(intensity / 2);
    expect(low.colour.b / low.colour.r).toBeLessThan(0.5);
    // A colour of brightness one, its intensity apart.
    expect(brightness([colour.r, colour.g, colour.b])).toBeCloseTo(1, 6);
  });

  it('lights far less than the sun does, as a clear day’s sky does', () => {
    const lighting = lightingOf(high);
    // What the sky lights a surface facing up with: its radiance, by the cosine, over the half of the sphere above.
    const steps = 48;
    let lit = 0;
    for (let up = 0; up < steps; up++) {
      for (let around = 0; around < steps * 2; around++) {
        const rise = ((up + 0.5) / steps) * 90;
        const cosine = Math.sin((rise * Math.PI) / 180);
        const solid =
          (Math.PI / 2 / steps) * ((2 * Math.PI) / (steps * 2)) * Math.cos((rise * Math.PI) / 180);
        lit +=
          brightness(PathTracer.skyAt(lighting, wayAt(rise, (around * 360) / (steps * 2)))) *
          cosine *
          solid;
      }
    }
    const sunlit = high.sunlight.intensity * Math.sin((60 * Math.PI) / 180);

    expect(lit / sunlit).toBeGreaterThan(0.08);
    expect(lit / sunlit).toBeLessThan(0.35);
  });

  it('lights the shade bluer than the sun, as the air’s molecules scatter blue more than red', () => {
    const lighting = lightingOf(high);
    // What the sky lights a surface facing up with, red, green, and blue.
    const steps = 48;
    const lit = [0, 0, 0];
    for (let up = 0; up < steps; up++) {
      for (let around = 0; around < steps * 2; around++) {
        const rise = ((up + 0.5) / steps) * 90;
        const cosine = Math.sin((rise * Math.PI) / 180);
        const solid =
          (Math.PI / 2 / steps) * ((2 * Math.PI) / (steps * 2)) * Math.cos((rise * Math.PI) / 180);
        const seen = PathTracer.skyAt(lighting, wayAt(rise, (around * 360) / (steps * 2)));
        for (let part = 0; part < 3; part++) {
          lit[part] = (lit[part] ?? 0) + (seen[part] ?? 0) * cosine * solid;
        }
      }
    }
    const [red = 0, green = 1, blue = 0] = lit;

    expect(red / green).toBeLessThan(0.9);
    expect(blue / green).toBeGreaterThan(1.2);
  });

  it('shows the ground below the horizon, as its colour lit by the sun and the sky', () => {
    const [red, greenish] = PathTracer.skyAt(lightingOf(green), wayAt(-30));

    expect(greenish).toBeGreaterThan(red * 2.5);
  });

  it('lies about the scene as Three reads an environment, as Sky.gradient does', () => {
    expect(high.picture.mapping).toBe(Three.EquirectangularReflectionMapping);
    expect(high.picture.image.width).toBe(2 * high.picture.image.height);
  });
});

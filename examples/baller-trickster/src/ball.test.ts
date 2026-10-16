import { describe, expect, it } from '@effect/vitest';
import * as Three from 'three/webgpu';
import * as Ball from '#src/ball.ts';

const panels = Ball.panels(256);

/** How bright the ball's colour is where it shows the way `way`, of length one, red, green, and blue together. */
const brightnessAt = (way: readonly [number, number, number]) => {
  const [u, v] = Ball.placeOf(way);
  const x = Math.min(Math.floor(u * panels.width), panels.width - 1);
  const y = Math.min(Math.floor(v * panels.height), panels.height - 1);
  const at = (y * panels.width + x) * 4;
  return (panels.colour[at] ?? 0) + (panels.colour[at + 1] ?? 0) + (panels.colour[at + 2] ?? 0);
};

const unit = (x: number, y: number, z: number) => {
  const long = Math.hypot(x, y, z);
  return [x / long, y / long, z / long] as const;
};

const golden = (1 + Math.sqrt(5)) / 2;

describe('Ball.panels', () => {
  it('paints twelve pentagons dark and twenty hexagons white, as a classic football is', () => {
    const pentagons = [
      [0, 1, golden],
      [0, -1, -golden],
      [1, golden, 0],
      [-golden, 0, -1],
    ] as const;
    const hexagons = [
      [1, 1, 1],
      [-1, 1, -1],
      [0, golden, 1 / golden],
      [1 / golden, 0, golden],
    ] as const;

    for (const [x, y, z] of pentagons) {
      expect(brightnessAt(unit(x, y, z))).toBeLessThan(150);
    }
    for (const [x, y, z] of hexagons) {
      expect(brightnessAt(unit(x, y, z))).toBeGreaterThan(500);
    }
  });

  it('stitches its panels together along seams darker than the panels beside them', () => {
    // Halfway between two hexagons' middles lies the seam between them.
    const first = unit(1, 1, 1);
    const second = unit(golden, 1 / golden, 0);
    const seam = unit(first[0] + second[0], first[1] + second[1], first[2] + second[2]);

    expect(brightnessAt(seam)).toBeLessThan(brightnessAt(first) * 0.8);
  });

  it('tilts its surface into its seams, every way of length one, never facing in', () => {
    for (let at = 0; at < panels.relief.length; at += 4 * 97) {
      const way = [0, 1, 2].map((part) => ((panels.relief[at + part] ?? 0) / 255) * 2 - 1);
      expect(Math.hypot(...way)).toBeCloseTo(1, 1);
      expect(way[2]).toBeGreaterThan(0.5);
    }
  });
});

describe('Ball.placeOf', () => {
  it('places a way in the picture where Three’s sphere lays it, up its picture toward its top', () => {
    const sphere = new Three.SphereGeometry(1, 16, 8);
    const position = sphere.getAttribute('position');
    const uv = sphere.getAttribute('uv');
    for (let at = 0; at < position.count; at += 7) {
      const way = [position.getX(at), position.getY(at), position.getZ(at)] as const;
      // Away from the poles, where across means nothing, and the seam, where it is 0 and 1 alike.
      if (Math.abs(way[1]) > 0.95 || uv.getX(at) < 0.01 || uv.getX(at) > 0.99) {
        continue;
      }
      const [across, up] = Ball.placeOf(way);
      expect(across).toBeCloseTo(uv.getX(at), 5);
      expect(up).toBeCloseTo(uv.getY(at), 5);
    }
  });
});

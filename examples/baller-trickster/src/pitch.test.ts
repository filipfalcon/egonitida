import { describe, expect, it } from '@effect/vitest';
import * as Three from 'three/webgpu';
import * as Pitch from '#src/pitch.ts';

const turf = Pitch.turf(256);

/** How bright the turf's colour is at a texel, red, green, and blue together. */
const brightnessAt = (x: number, y: number) => {
  const at = (y * turf.size + x) * 4;
  return (turf.colour[at] ?? 0) + (turf.colour[at + 1] ?? 0) + (turf.colour[at + 2] ?? 0);
};

/** The mean brightness of the turf's columns from `from` to `to`. */
const meanOf = (from: number, to: number) => {
  let sum = 0;
  let count = 0;
  for (let y = 0; y < turf.size; y++) {
    for (let x = from; x < to; x++) {
      sum += brightnessAt(x, y);
      count++;
    }
  }
  return sum / count;
};

describe('Pitch.turf', () => {
  it('is mown in stripes, one lighter than the other, as a pitch is', () => {
    const half = turf.size / 2;
    const first = meanOf(0, half);
    const second = meanOf(half, turf.size);

    expect(Math.abs(first - second) / Math.max(first, second)).toBeGreaterThan(0.08);
  });

  it('is green, as grass is', () => {
    for (let at = 0; at < turf.colour.length; at += 4 * 97) {
      expect(turf.colour[at + 1]).toBeGreaterThan(turf.colour[at] ?? 0);
      expect(turf.colour[at + 1]).toBeGreaterThan(turf.colour[at + 2] ?? 0);
    }
  });

  it('meets itself across its edges, so it lies over a pitch with no seam', () => {
    // Across an edge it changes no more than between neighbours within it, on average.
    let within = 0;
    let across = 0;
    for (let y = 0; y < turf.size; y++) {
      within += Math.abs(brightnessAt(10, y) - brightnessAt(11, y));
      across += Math.abs(brightnessAt(turf.size - 1, y) - brightnessAt(0, y));
    }

    expect(across).toBeLessThan(within * 1.5);
  });

  it('tilts its surface as its blades stand, every way of length one, never facing down', () => {
    for (let at = 0; at < turf.relief.length; at += 4 * 89) {
      const way = [0, 1, 2].map((part) => ((turf.relief[at + part] ?? 0) / 255) * 2 - 1);
      expect(Math.hypot(...way)).toBeCloseTo(1, 1);
      expect(way[2]).toBeGreaterThan(0.5);
    }
  });
});

describe('Pitch.markings', () => {
  const markings = Pitch.markings();
  const box = new Three.Box3().setFromObject(markings);

  it('marks out a pitch as the Laws of the Game do, its lines reaching to its edges, painted just above the turf', () => {
    expect(box.max.x - box.min.x).toBeCloseTo(Pitch.LENGTH + Pitch.LINE, 2);
    expect(box.max.z - box.min.z).toBeCloseTo(Pitch.WIDTH + Pitch.LINE, 2);
    expect(box.min.y).toBeGreaterThan(0);
    expect(box.max.y).toBeLessThan(0.01);
  });

  it('marks a centre circle about the middle, where the kick-off is', () => {
    const lines = markings.getObjectByName(Pitch.LINES);
    expect(lines).toBeInstanceOf(Three.Mesh);
    if (!(lines instanceof Three.Mesh)) {
      return;
    }
    const position = lines.geometry.getAttribute('position');
    // Some of the paint lies on the circle, as far from the middle as it is round.
    let onCircle = 0;
    for (let at = 0; at < position.count; at++) {
      const away = Math.hypot(position.getX(at), position.getZ(at));
      if (Math.abs(away - Pitch.CIRCLE) <= Pitch.LINE) {
        onCircle++;
      }
    }
    expect(onCircle).toBeGreaterThan(64);
  });
});

describe('Pitch.goals', () => {
  it('stands a goal on each goal line, its posts as far apart within and its bar as high beneath as the Laws say', () => {
    const goals = Pitch.goals();
    const box = new Three.Box3().setFromObject(goals);

    expect(box.max.x).toBeCloseTo(Pitch.LENGTH / 2 + Pitch.POST / 2, 1);
    expect(box.min.x).toBeCloseTo(-Pitch.LENGTH / 2 - Pitch.POST / 2, 1);
    expect(box.max.z - box.min.z).toBeCloseTo(Pitch.GOAL_WIDTH + 2 * Pitch.POST, 2);
    expect(box.max.y).toBeCloseTo(Pitch.GOAL_HEIGHT + Pitch.POST, 2);
  });
});

describe('Pitch.blades', () => {
  const grown = Pitch.blades(new Three.Texture(), 400);
  const blades = grown.getObjectByName(Pitch.GREEN_BLADES);
  const geometry = blades instanceof Three.Mesh ? blades.geometry : new Three.BufferGeometry();
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');

  it('grows short blades about the middle, standing on the turf, none taller than a mown pitch’s', () => {
    let tallest = 0;
    for (let at = 0; at < position.count; at++) {
      tallest = Math.max(tallest, position.getY(at));
      expect(Math.abs(position.getX(at))).toBeLessThanOrEqual(Pitch.BLADES / 2 + 0.05);
      expect(Math.abs(position.getZ(at))).toBeLessThanOrEqual(Pitch.BLADES / 2 + 0.05);
    }
    expect(tallest).toBeGreaterThan(0.015);
    expect(tallest).toBeLessThanOrEqual(Pitch.TALLEST);
  });

  it('shortens its blades toward its edges, to nothing, so it meets the turf with no edge', () => {
    let nearEdge = 0;
    for (let at = 0; at < position.count; at++) {
      const away = Math.max(Math.abs(position.getX(at)), Math.abs(position.getZ(at)));
      if (away > Pitch.BLADES / 2 - 0.05) {
        nearEdge = Math.max(nearEdge, position.getY(at));
      }
    }
    expect(nearEdge).toBeLessThan(0.005);
  });

  it('paints each blade as the turf beneath it is painted, where the pitch lays its picture', () => {
    for (let at = 0; at < position.count; at += 997) {
      expect(uv.getX(at)).toBeCloseTo((position.getX(at) + Pitch.PITCH / 2) / Pitch.PITCH, 4);
    }
  });
});

describe('Pitch.paintedAt', () => {
  it('tells where the lines are painted: the halfway line, the centre circle and mark, the touch lines, and a penalty area', () => {
    expect(Pitch.paintedAt(0, 2)).toBe(true);
    expect(Pitch.paintedAt(0.2, 2)).toBe(false);
    expect(Pitch.paintedAt(Pitch.CIRCLE, 0.01)).toBe(true);
    expect(Pitch.paintedAt(Pitch.CIRCLE - 0.2, 0.01)).toBe(false);
    expect(Pitch.paintedAt(0.05, 0.05)).toBe(true);
    expect(Pitch.paintedAt(10, Pitch.WIDTH / 2)).toBe(true);
    expect(Pitch.paintedAt(Pitch.LENGTH / 2 - 16.5, 0)).toBe(true);
    expect(Pitch.paintedAt(20, 20)).toBe(false);
  });

  it('paints the blades growing on a line white, as a line is painted over the grass', () => {
    const grown = Pitch.blades(new Three.Texture(), 400);
    const painted = grown.getObjectByName(Pitch.PAINTED_BLADES);
    expect(painted).toBeInstanceOf(Three.Mesh);
    if (!(painted instanceof Three.Mesh)) {
      return;
    }
    const position = painted.geometry.getAttribute('position');
    expect(position.count).toBeGreaterThan(0);
    for (let at = 0; at < position.count; at += 3) {
      // Each painted blade's root on a line.
      expect(Math.abs(position.getX(at))).toBeLessThan(Pitch.LINE);
    }
  });
});

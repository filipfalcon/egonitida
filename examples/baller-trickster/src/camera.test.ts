import { describe, expect, it } from '@effect/vitest';
import { Controls, Devices } from '@egonitida/client';
import * as Body from '#src/body.ts';
import * as Camera from '#src/camera.ts';
import * as BallerControls from '#src/controls.ts';

/** The controls as read over the keys `keys`, held after nothing. */
const holding = (...keys: ReadonlyArray<string>) =>
  Controls.read(
    BallerControls.bindings,
    { ...Devices.idle, keys: new Set(keys) },
    Controls.start(BallerControls.bindings),
  );

/** A camera floating at head height, looking along +z, through a lens as wide as a camera's is to begin with. */
const floating: Camera.Floating = { at: { x: 0, y: 1.6, z: 0 }, heading: 0, pitch: 0, lens: 50 };

describe('the camera floating as a photograph is taken', () => {
  it('floats ahead where it looks and aside, at the left stick or WASD', () => {
    const ahead = Camera.float(holding('KeyW'), floating, 1);
    const aside = Camera.float(holding('KeyD'), floating, 1);

    expect(ahead.at.z).toBeCloseTo(Camera.FLOATING.along, 6);
    expect(ahead.at.x).toBeCloseTo(0, 6);
    // Looking along +z, its right lies toward -x.
    expect(aside.at.x).toBeCloseTo(-Camera.FLOATING.along, 6);
  });

  it('rises at U or the right trigger, sinks at Q or the left, never under the ground', () => {
    const risen = Camera.float(holding('KeyU'), floating, 1);
    const sunk = Camera.float(holding('KeyQ'), floating, 10);

    expect(risen.at.y).toBeCloseTo(1.6 + Camera.FLOATING.up, 6);
    expect(sunk.at.y).toBeCloseTo(Camera.LOWEST_FLOAT, 6);
  });

  it('turns where it looks at the right stick or IJKL, never straight up or down', () => {
    const right = Camera.float(holding('KeyL'), floating, 0.5);
    const up = Camera.float(holding('KeyI'), floating, 100);

    expect(right.heading).toBeLessThan(0);
    expect(up.pitch).toBeCloseTo(Camera.STEEPEST, 6);
  });

  it('zooms in at + or the right bumper, its lens narrower, and out at -, within a lens’s reach', () => {
    const inward = Camera.float(holding('Equal'), floating, 1);
    const outward = Camera.float(holding('Minus'), floating, 100);

    expect(inward.lens).toBeLessThan(floating.lens);
    expect(outward.lens).toBeCloseTo(Camera.WIDEST, 6);
  });

  it('starts floating where a camera stands, looking where it looks', () => {
    const started = Camera.floatingFrom(
      { x: 1, y: 2, z: 3 },
      { x: 0, y: -Math.SQRT1_2, z: Math.SQRT1_2 },
      40,
    );

    expect(started.at).toEqual({ x: 1, y: 2, z: 3 });
    expect(started.heading).toBeCloseTo(0, 6);
    expect(started.pitch).toBeCloseTo(-Math.PI / 4, 6);
    expect(started.lens).toBe(40);
    const looking = Camera.lookingOf(started);
    expect(looking.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(looking.z).toBeCloseTo(Math.SQRT1_2, 6);
  });

  /** How `shot`, framed about `at` for her facing +x, stands: which way from `at` the camera is, of length one, how far, how far up and down it takes in at `at`, and which way it looks. */
  const framedBy = (shot: Camera.Shot, at: { readonly x: number; readonly z: number }) => {
    const framed = Camera.shotOf(shot, at, Math.PI / 2);
    const half = Math.tan(((framed.lens / 2) * Math.PI) / 180);
    const away = Math.hypot(framed.at.x - at.x, framed.at.z - at.z);
    return {
      framed,
      toward: { x: (framed.at.x - at.x) / away, z: (framed.at.z - at.z) / away },
      lowest: framed.at.y - away * half,
      highest: framed.at.y + away * half,
    };
  };

  it('frames a portrait of her from before her and a little to her left: from her waist to just above her head, level, through a portrait’s long lens, looking back at her', () => {
    const { framed, toward, lowest, highest } = framedBy(Camera.PORTRAIT, { x: 2, z: 3 });

    // Facing +x, her left lies along −z.
    expect(toward.x).toBeCloseTo(Math.cos(Camera.PORTRAIT.aside), 6);
    expect(toward.z).toBeCloseTo(-Math.sin(Camera.PORTRAIT.aside), 6);
    expect(toward.z).toBeLessThan(0);
    // Looking back at her, along the way from the camera to her.
    expect(Math.sin(framed.heading)).toBeCloseTo(-toward.x, 6);
    expect(Math.cos(framed.heading)).toBeCloseTo(-toward.z, 6);
    expect(framed.pitch).toBeCloseTo(0, 6);
    expect(lowest).toBeCloseTo(Camera.PORTRAIT.bottom, 6);
    expect(highest).toBeCloseTo(Camera.PORTRAIT.top, 6);
  });

  it('frames her feet and the ball from before her and a little to her right: from the grass to above her knees, short of her shorts, level, looking back at them', () => {
    const { framed, toward, lowest, highest } = framedBy(Camera.FEET, { x: 2, z: 3 });

    // Facing +x, her right lies along +z.
    expect(toward.x).toBeGreaterThan(0.8);
    expect(toward.z).toBeGreaterThan(0);
    expect(Math.sin(framed.heading)).toBeCloseTo(-toward.x, 6);
    expect(Math.cos(framed.heading)).toBeCloseTo(-toward.z, 6);
    expect(framed.pitch).toBeCloseTo(0, 6);
    expect(lowest).toBeLessThanOrEqual(0);
    expect(highest).toBeGreaterThan(Body.bones['calf_l']?.at.y ?? Infinity);
    // Short of her shorts, whose hem her model hangs 0.61 m above the grass, where she stands, a tenth farther off than what is framed, so a tenth more of her is taken in.
    const middle = (lowest + highest) / 2;
    expect(middle + (highest - middle) * 1.1).toBeLessThan(0.61);
  });

  it('frames her from behind, from her waist to above her head, level, looking at her back', () => {
    const { framed, toward, lowest, highest } = framedBy(Camera.BACK, { x: 2, z: 3 });

    // Facing +x, behind her lies along −x.
    expect(toward.x).toBeCloseTo(-1, 6);
    expect(Math.sin(framed.heading)).toBeCloseTo(-toward.x, 6);
    expect(framed.pitch).toBeCloseTo(0, 6);
    expect(lowest).toBeCloseTo(Camera.PORTRAIT.bottom, 6);
    expect(highest).toBeCloseTo(Camera.PORTRAIT.top, 6);
  });

  it('lights her from behind against the camera, low, so the sun rims her hair, and out of what the camera takes in', () => {
    // Facing +x, the sun before her, toward the camera behind her looking at her.
    const way = Camera.sunOf(Camera.BACK, Math.PI / 2);
    const half = (Camera.BACK.lens / 2) * (Math.PI / 180);

    expect(way.x).toBeGreaterThan(0.8);
    expect(Math.asin(way.y)).toBeGreaterThan(half);
    expect(Math.asin(way.y)).toBeLessThan(Camera.PORTRAIT.sunUp);
  });

  it('lights each shot by a sun before her, from the side the camera stands on, high as a key light', () => {
    // Facing +x, her left lies along −z and her right along +z.
    const portrait = Camera.sunOf(Camera.PORTRAIT, Math.PI / 2);
    const feet = Camera.sunOf(Camera.FEET, Math.PI / 2);

    for (const way of [portrait, feet]) {
      expect(Math.hypot(way.x, way.y, way.z)).toBeCloseTo(1, 6);
      expect(way.x).toBeGreaterThan(0.5);
    }
    expect(portrait.z).toBeLessThan(0);
    expect(feet.z).toBeGreaterThan(0);
    expect(portrait.y).toBeCloseTo(Math.sin(Camera.PORTRAIT.sunUp), 6);
  });
});

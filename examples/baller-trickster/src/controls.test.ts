import { describe, expect, it } from '@effect/vitest';
import { Controls, Devices } from '@egonitida/client';
import * as Baller from '#src/baller.ts';
import * as Camera from '#src/camera.ts';
import * as BallerControls from '#src/controls.ts';

/** The controls as read over `devices`, after nothing. */
const read = (devices: Devices.Reading) =>
  Controls.read(BallerControls.bindings, devices, Controls.start(BallerControls.bindings));

/** A pad holding `pad`, and nothing else held. */
const onPad = (pad: Partial<Devices.Pad>): Devices.Reading => ({
  ...Devices.idle,
  pads: [{ ...Devices.idlePad, ...pad }],
});

describe('the baller’s controls', () => {
  it('place each foot by its stick and lift it by its trigger', () => {
    const feet = BallerControls.feetOf(
      read(
        onPad({
          axes: { ...Devices.idlePad.axes, LeftX: 1, RightY: -1 },
          buttons: { ...Devices.idlePad.buttons, RightTrigger: 0.5 },
        }),
      ),
      Baller.idle,
    );

    expect(feet.left.x).toBeCloseTo(1, 6);
    expect(feet.right.y).toBeCloseTo(1, 6);
    // Past where a resting trigger drifts, the rest of its travel stretched to a full press.
    expect(feet.right.lift).toBeCloseTo((0.5 - 0.05) / 0.95, 6);
    expect(feet.left.lift).toBe(0);
  });

  it('place them by the keys as well, and put the ball back at a press of R', () => {
    const controls = read({ ...Devices.idle, keys: new Set(['KeyW', 'KeyQ', 'KeyR']) });

    expect(BallerControls.feetOf(controls, Baller.idle).left).toEqual({ x: 0, y: 1, lift: 1 });
    expect(BallerControls.replaced(controls)).toBe(true);
  });

  it('take a photograph at a press of P, or of the pad’s Create button', () => {
    expect(BallerControls.photographed(read({ ...Devices.idle, keys: new Set(['KeyP']) }))).toBe(
      true,
    );
    expect(
      BallerControls.photographed(
        read(onPad({ buttons: { ...Devices.idlePad.buttons, Select: 1 } })),
      ),
    ).toBe(true);
    expect(BallerControls.photographed(read(Devices.idle))).toBe(false);
  });

  it('turn the camera by a stick held in, its foot holding where it was', () => {
    const held = { x: 0.3, y: 0.5, lift: 0 };
    const controls = read(
      onPad({
        axes: { ...Devices.idlePad.axes, LeftX: 1 },
        buttons: { ...Devices.idlePad.buttons, LeftStick: 1 },
      }),
    );

    const feet = BallerControls.feetOf(controls, { ...Baller.idle, left: held });
    const turned = Camera.orbit(controls, Camera.start, 0.5);

    expect(feet.left).toEqual(held);
    expect(turned.around).toBeCloseTo(Camera.TURN.around * 0.5, 6);
    expect(turned.up).toBeCloseTo(Camera.start.up, 6);
  });

  it('never turn the camera under the ground or over her head', () => {
    const controls = read(
      onPad({
        axes: { ...Devices.idlePad.axes, RightY: 1 },
        buttons: { ...Devices.idlePad.buttons, RightStick: 1 },
      }),
    );

    expect(Camera.orbit(controls, Camera.start, 10).up).toBe(Camera.LOWEST);
  });

  it('send her walking the way the camera looks: ahead away from it, and to either side of it', () => {
    const ahead = read({ ...Devices.idle, keys: new Set(['ArrowUp']) });
    const right = read({ ...Devices.idle, keys: new Set(['ArrowRight']) });

    // Behind her, the camera looks ahead along the pitch.
    expect(BallerControls.walkOf(ahead, 0).x).toBeCloseTo(0, 6);
    expect(BallerControls.walkOf(ahead, 0).y).toBeCloseTo(1, 6);
    // Turned a quarter round to her left, it looks across the pitch toward her right.
    expect(BallerControls.walkOf(ahead, Math.PI / 2).x).toBeCloseTo(1, 6);
    expect(BallerControls.walkOf(ahead, Math.PI / 2).y).toBeCloseTo(0, 6);
    expect(BallerControls.walkOf(right, Math.PI / 2).x).toBeCloseTo(0, 6);
    expect(BallerControls.walkOf(right, Math.PI / 2).y).toBeCloseTo(-1, 6);
  });

  it('frame her from behind at a press of B, or of the pad’s Cross button', () => {
    expect(BallerControls.backFramed(read({ ...Devices.idle, keys: new Set(['KeyB']) }))).toBe(
      true,
    );
    expect(
      BallerControls.backFramed(read(onPad({ buttons: { ...Devices.idlePad.buttons, South: 1 } }))),
    ).toBe(true);
  });

  it('frame her feet and the ball at a press of H, or of the pad’s Circle button', () => {
    expect(BallerControls.feetFramed(read({ ...Devices.idle, keys: new Set(['KeyH']) }))).toBe(
      true,
    );
    expect(
      BallerControls.feetFramed(read(onPad({ buttons: { ...Devices.idlePad.buttons, East: 1 } }))),
    ).toBe(true);
  });

  it('frame a portrait at a press of G, or of the pad’s Options button', () => {
    expect(BallerControls.portraited(read({ ...Devices.idle, keys: new Set(['KeyG']) }))).toBe(
      true,
    );
    expect(
      BallerControls.portraited(read(onPad({ buttons: { ...Devices.idlePad.buttons, Start: 1 } }))),
    ).toBe(true);
  });
});

import { Controls } from '@egonitida/client';
import type { Component } from '@egonitida/core';
import * as Baller from '#src/baller.ts';

/**
 * How the baller is played, with a pad first: the left stick places her left foot and the right stick her right, ahead and back, out and in; the triggers lift them; Triangle, or R, puts the ball back, and Square, or F, drops it onto her left foot; the directional pad, or the arrow keys, walk her; Create, or P, takes a photograph of her, path traced, and puts it away again; Options, or G, frames a portrait of her, from her waist to above her head, her eyes far away, the help hidden, and lets it go again; Circle, or H, frames her feet and the ball, from her knees down, the help hidden, and lets them go again; Cross, or B, frames her from behind, her head turned to her left, the help hidden, and lets it go again. Held in, L3 or R3, a stick turns the camera about her instead, its foot holding where it was. On a keyboard, WASD place her left foot and IJKL her right, Q and U lift them, and the left and right Shift keys turn the camera by them. While a photograph is taken, the same controls float the camera instead, as `Camera.float` says, the bumpers, or + and -, zooming it.
 */

/** Her feet and the ball, as controls. */
export const bindings = {
  left: Controls.stick({
    pad: 'LeftStick',
    keys: { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' },
  }),
  right: Controls.stick({
    pad: 'RightStick',
    keys: { up: 'KeyI', down: 'KeyK', left: 'KeyJ', right: 'KeyL' },
  }),
  liftLeft: Controls.button({ pad: 'LeftTrigger', key: 'KeyQ' }),
  liftRight: Controls.button({ pad: 'RightTrigger', key: 'KeyU' }),
  replace: Controls.button({ pad: 'North', key: 'KeyR' }),
  leftCamera: Controls.button({ pad: 'LeftStick', key: 'ShiftLeft' }),
  rightCamera: Controls.button({ pad: 'RightStick', key: 'ShiftRight' }),
  drop: Controls.button({ pad: 'West', key: 'KeyF' }),
  photograph: Controls.button({ pad: 'Select', key: 'KeyP' }),
  portrait: Controls.button({ pad: 'Start', key: 'KeyG' }),
  feet: Controls.button({ pad: 'East', key: 'KeyH' }),
  back: Controls.button({ pad: 'South', key: 'KeyB' }),
  zoomIn: Controls.button({ pad: 'RightBumper', key: 'Equal' }),
  zoomOut: Controls.button({ pad: 'LeftBumper', key: 'Minus' }),
  walkAhead: Controls.button({ pad: 'Up', key: 'ArrowUp' }),
  walkBack: Controls.button({ pad: 'Down', key: 'ArrowDown' }),
  walkLeft: Controls.button({ pad: 'Left', key: 'ArrowLeft' }),
  walkRight: Controls.button({ pad: 'Right', key: 'ArrowRight' }),
};

/** The controls as read in a moment. */
export type Read = Controls.Read<typeof bindings>;

/** Where `controls` place her feet, after `before`: each stick its foot, across and ahead, each trigger as far as it is pulled; a stick turning the camera, its button held, leaves its foot where `before` placed it. */
export const feetOf = (
  controls: Read,
  before: Component.ValueOf<typeof Baller.Feet>,
): Component.ValueOf<typeof Baller.Feet> => {
  const left = controls.values.stick('left');
  const right = controls.values.stick('right');
  return {
    left: controls.values.button('leftCamera').held
      ? before.left
      : { x: left.x, y: left.y, lift: controls.values.button('liftLeft').value },
    right: controls.values.button('rightCamera').held
      ? before.right
      : { x: right.x, y: right.y, lift: controls.values.button('liftRight').value },
  };
};

/** Whether `controls` put the ball back: a press, once. */
export const replaced = (controls: Read): boolean => controls.values.button('replace').pressed;

/** Whether `controls` took a photograph, or put one away: a press of P, or of the pad's Create button, once. */
export const photographed = (controls: Read): boolean =>
  controls.values.button('photograph').pressed;

/** Whether `controls` framed a portrait of her, or let it go: a press of G, or of the pad's Options button, once. */
export const portraited = (controls: Read): boolean => controls.values.button('portrait').pressed;

/** Whether `controls` framed her feet and the ball, or let them go: a press of H, or of the pad's Circle button, once. */
export const feetFramed = (controls: Read): boolean => controls.values.button('feet').pressed;

/** Whether `controls` framed her from behind, or let it go: a press of B, or of the pad's Cross button, once. */
export const backFramed = (controls: Read): boolean => controls.values.button('back').pressed;

/** Whether `controls` dropped the ball onto her foot: a press, once. */
export const dropped = (controls: Read): boolean => controls.values.button('drop').pressed;

/** Where `controls` send her walking, the camera turned `around` her as `Camera.Orbit` turns it: by the directional pad, or the arrow keys, ahead away from the camera, back toward it, and to either side of it, as the pitch runs, across to its right and ahead along it. */
export const walkOf = (controls: Read, around: number): Component.ValueOf<typeof Baller.Walk> => {
  const held = (name: 'walkAhead' | 'walkBack' | 'walkLeft' | 'walkRight') =>
    controls.values.button(name).held ? 1 : 0;
  const ahead = held('walkAhead') - held('walkBack');
  const right = held('walkRight') - held('walkLeft');
  // The camera looks along (−sin, cos) of how far it is turned around her, its right along (−cos, −sin); the pitch's right runs along −x and ahead along +z.
  const x = -ahead * Math.sin(around) - right * Math.cos(around);
  const z = ahead * Math.cos(around) - right * Math.sin(around);
  return { x: -x, y: z };
};

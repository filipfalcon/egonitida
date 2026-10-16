import { describe, expect, it } from '@effect/vitest';
import * as WhiteBalance from '#src/WhiteBalance.ts';

/** What `matrix`, row by row, makes of `colour`. */
const applied = (
  matrix: WhiteBalance.Matrix,
  colour: readonly [number, number, number],
): readonly [number, number, number] => {
  const row = (index: number) =>
    (matrix[index * 3] ?? 0) * colour[0] +
    (matrix[index * 3 + 1] ?? 0) * colour[1] +
    (matrix[index * 3 + 2] ?? 0) * colour[2];
  return [row(0), row(1), row(2)];
};

/** How far a colour is from grey: its greatest part over its least. */
const tinge = ([red, green, blue]: readonly [number, number, number]) =>
  Math.max(red, green, blue) / Math.min(red, green, blue);

describe('WhiteBalance.balanceOf', () => {
  it('leaves white as it is: a light already white, as the screen’s white, is shown as it is', () => {
    const balance = WhiteBalance.balanceOf([1, 1, 1], WhiteBalance.metered());
    const matrix = WhiteBalance.matrixOf(balance);

    for (const [index, value] of matrix.entries()) {
      expect(value).toBeCloseTo(index % 4 === 0 ? 1 : 0, 3);
    }
  });

  it('shows a light of a black body as warm as a lamp, or as cool as shade, as white, as bright as it was', () => {
    for (const kelvin of [3000, 9000]) {
      const light = WhiteBalance.lightOf(kelvin);
      const balance = WhiteBalance.balanceOf(light, WhiteBalance.metered());
      const shown = applied(WhiteBalance.matrixOf(balance), light);

      expect(balance.kelvin).toBeCloseTo(kelvin, -2);
      expect(tinge(shown)).toBeLessThan(1.01);
      expect(WhiteBalance.brightnessOf(shown)).toBeCloseTo(WhiteBalance.brightnessOf(light), 2);
    }
  });

  it('takes out no more tint off the colours a black body can have than a camera’s tint does, so a green light stays a little green', () => {
    const green: readonly [number, number, number] = [0.4, 1, 0.4];
    const shown = applied(
      WhiteBalance.matrixOf(WhiteBalance.balanceOf(green, WhiteBalance.metered())),
      green,
    );
    const freely = applied(
      WhiteBalance.matrixOf(WhiteBalance.balanceOf(green, WhiteBalance.metered({ tint: 1 }))),
      green,
    );

    expect(tinge(freely)).toBeLessThan(1.01);
    expect(tinge(shown)).toBeGreaterThan(1.05);
    expect(tinge(shown)).toBeLessThan(tinge(green));
  });

  it('balances no warmer or cooler than its range', () => {
    const told = WhiteBalance.metered({ least: 4000, most: 8000 });

    expect(WhiteBalance.balanceOf(WhiteBalance.lightOf(2000), told).kelvin).toBeCloseTo(4000, -1);
    expect(WhiteBalance.balanceOf(WhiteBalance.lightOf(14000), told).kelvin).toBeCloseTo(8000, -1);
  });
});

describe('WhiteBalance.adapted', () => {
  it('comes nearer what it aims for as the eye adapts, the gap shrinking by e every adaptation, however the time is cut', () => {
    const told = WhiteBalance.metered({ adaptation: 1 });
    const from = WhiteBalance.balanceOf(WhiteBalance.lightOf(5000), told);
    const to = WhiteBalance.balanceOf(WhiteBalance.lightOf(8000), told);
    const once = WhiteBalance.adapted(from, to, 1, told);
    const twice = WhiteBalance.adapted(WhiteBalance.adapted(from, to, 0.5, told), to, 0.5, told);
    const mired = (kelvin: number) => 1e6 / kelvin;

    expect(mired(once.kelvin)).toBeCloseTo(
      mired(to.kelvin) + (mired(from.kelvin) - mired(to.kelvin)) * Math.exp(-1),
      3,
    );
    expect(twice.kelvin).toBeCloseTo(once.kelvin, 3);
    expect(WhiteBalance.adapted(from, to, 0, told).kelvin).toBeCloseTo(from.kelvin, 6);
  });
});

// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest';
import { Effect, Option } from 'effect';
import * as Antialiasing from '#src/Antialiasing.ts';
import * as Exposure from '#src/Exposure.ts';
import * as Look from '#src/Look.ts';
import * as RayTracing from '#src/RayTracing.ts';
import * as Viewport from '#src/Viewport.ts';
import * as WhiteBalance from '#src/WhiteBalance.ts';

describe('Viewport.secondsBetween', () => {
  it('is nothing at the first frame', () => {
    expect(Viewport.secondsBetween(Option.none(), 1000)).toBe(0);
  });

  it('is the time between the display’s moments for two frames', () => {
    expect(Viewport.secondsBetween(Option.some(1000), 1016.5)).toBeCloseTo(0.0165);
  });

  it('is never less than nothing, nor more than a short step after a long pause', () => {
    expect(Viewport.secondsBetween(Option.some(1000), 990)).toBe(0);
    expect(Viewport.secondsBetween(Option.some(1000), 61_000)).toBe(0.25);
  });
});

describe('Viewport.framesPerSecond', () => {
  it('counts the frames drawn within the last second', () => {
    const drawn = [0, 400, 1016.7, 1033.3, 1050, 1900];

    expect(Viewport.framesPerSecond(drawn, 2000)).toBe(4);
    expect(Viewport.framesPerSecond(drawn, 2051)).toBe(1);
  });

  it('is none once nothing is drawn, as in a tab in the background', () => {
    expect(Viewport.framesPerSecond([0, 16.7, 33.3], 5000)).toBe(0);
    expect(Viewport.framesPerSecond([], 5000)).toBe(0);
  });
});

describe('Viewport.pointOf', () => {
  const canvas = { left: 100, top: 50, width: 400, height: 200 };

  it('is where a pointer is on the canvas, from -1 to 1 across it and up it', () => {
    expect(Viewport.pointOf({ clientX: 300, clientY: 150 }, canvas)).toEqual({ x: 0, y: 0 });
    expect(Viewport.pointOf({ clientX: 100, clientY: 50 }, canvas)).toEqual({ x: -1, y: 1 });
    expect(Viewport.pointOf({ clientX: 500, clientY: 250 }, canvas)).toEqual({ x: 1, y: -1 });
  });
});

describe('Viewport.occlusion', () => {
  it('shades what lies within half a unit, at full strength, worked out at half the resolution, unless told otherwise', () => {
    expect(Viewport.occlusion()).toEqual({ radius: 0.5, strength: 1, resolution: 0.5 });
  });

  it('keeps what it is told', () => {
    expect(Viewport.occlusion({ radius: 2, strength: 0.6, resolution: 1 })).toEqual({
      radius: 2,
      strength: 0.6,
      resolution: 1,
    });
  });

  it('never shades less than nothing, nor works out at less than a tenth of the resolution or more than all of it', () => {
    expect(Viewport.occlusion({ radius: -1, strength: -1, resolution: 0 })).toEqual({
      radius: 0,
      strength: 0,
      resolution: 0.1,
    });
    expect(Viewport.occlusion({ resolution: 3 }).resolution).toBe(1);
  });
});

describe('Viewport.motionBlur', () => {
  it('keeps the shutter open half a frame, sampled twelve times along the way, unless told otherwise', () => {
    expect(Viewport.motionBlur()).toEqual({ shutter: 0.5, samples: 12 });
  });

  it('keeps the shutter open from none of a frame to all of it, and samples from two to thirty-two times', () => {
    expect(Viewport.motionBlur({ shutter: -1, samples: 0 })).toEqual({ shutter: 0, samples: 2 });
    expect(Viewport.motionBlur({ shutter: 3, samples: 100 })).toEqual({ shutter: 1, samples: 32 });
    expect(Viewport.motionBlur({ samples: 7.6 }).samples).toBe(8);
  });
});

describe('Viewport.bloom', () => {
  it('glows about what is brighter than white, a tenth as strong, half as far as it may, unless told otherwise', () => {
    expect(Viewport.bloom()).toEqual({ strength: 0.1, radius: 0.5, threshold: 1 });
  });

  it('never glows less than none, nor spreads less than none or more than all it may', () => {
    expect(Viewport.bloom({ strength: -1, radius: -1, threshold: -1 })).toEqual({
      strength: 0,
      radius: 0,
      threshold: 0,
    });
    expect(Viewport.bloom({ radius: 3 }).radius).toBe(1);
  });
});

describe('Viewport.drawingOf', () => {
  it('has the renderer draw alone, one sample a pixel, unless told otherwise, as bare Three.js does', () => {
    expect(Viewport.drawingOf({})).toEqual({ _tag: 'Alone', multisampled: false });
  });

  it('has it draw alone when nothing needs a pass, multisampled or not', () => {
    expect(Viewport.drawingOf({ antialiasing: Antialiasing.none })).toEqual({
      _tag: 'Alone',
      multisampled: false,
    });
  });

  it('draws through passes for ambient occlusion, or antialiasing the renderer cannot do alone', () => {
    expect(Viewport.drawingOf({ antialiasing: Antialiasing.morphological })).toEqual({
      _tag: 'Passes',
      occlusion: Option.none(),
      rayTracing: Option.none(),
      motionBlur: Option.none(),
      bloom: Option.none(),
      antialiasing: Antialiasing.morphological,
      exposure: Option.none(),
      whiteBalance: Option.none(),
      look: Option.none(),
    });
    expect(Viewport.drawingOf({ occlusion: Option.some(Viewport.occlusion()) })._tag).toBe(
      'Passes',
    );
  });

  it('draws through passes for ray tracing, through the screen or the scene', () => {
    expect(Viewport.drawingOf({ rayTracing: Option.some(RayTracing.scene()) })).toEqual({
      _tag: 'Passes',
      occlusion: Option.none(),
      rayTracing: Option.some(RayTracing.scene()),
      motionBlur: Option.none(),
      bloom: Option.none(),
      antialiasing: Antialiasing.none,
      exposure: Option.none(),
      whiteBalance: Option.none(),
      look: Option.none(),
    });
    expect(Viewport.drawingOf({ rayTracing: Option.some(RayTracing.screen()) })._tag).toBe(
      'Passes',
    );
  });

  it('draws through passes to meter its exposure or balance its white', () => {
    expect(Viewport.drawingOf({ exposure: Option.some(Exposure.metered()) })._tag).toBe('Passes');
    expect(Viewport.drawingOf({ whiteBalance: Option.some(WhiteBalance.metered()) })._tag).toBe(
      'Passes',
    );
  });

  it('draws through passes to grade its colours with a look', () => {
    expect(Viewport.drawingOf({ look: Option.some(Look.punchy) })._tag).toBe('Passes');
  });

  it('draws through passes for bloom', () => {
    expect(Viewport.drawingOf({ bloom: Option.some(Viewport.bloom()) })._tag).toBe('Passes');
  });

  it('draws through passes for motion blur', () => {
    expect(Viewport.drawingOf({ motionBlur: Option.some(Viewport.motionBlur()) })).toEqual({
      _tag: 'Passes',
      occlusion: Option.none(),
      rayTracing: Option.none(),
      motionBlur: Option.some(Viewport.motionBlur()),
      bloom: Option.none(),
      antialiasing: Antialiasing.none,
      exposure: Option.none(),
      whiteBalance: Option.none(),
      look: Option.none(),
    });
  });

  it('draws straight to the screen when told, one sample a pixel unless told otherwise', () => {
    expect(
      Viewport.drawingOf({ output: 'Direct', antialiasing: Antialiasing.multisample }),
    ).toEqual({
      _tag: 'Direct',
      multisampled: true,
    });
    expect(Viewport.drawingOf({ output: 'Direct', antialiasing: Antialiasing.none })).toEqual({
      _tag: 'Direct',
      multisampled: false,
    });
  });
});

describe('Viewport.pixelRatioOf', () => {
  it('draws one pixel for each of the canvas’s unless told otherwise, as bare Three.js does', () => {
    expect(Viewport.pixelRatioOf({}, 2)).toBe(1);
  });

  it('draws as many as told, from the screen’s density', () => {
    expect(Viewport.pixelRatioOf({ pixelRatio: (screen) => Math.min(screen, 1.5) }, 2)).toBe(1.5);
  });
});

describe('Viewport.painted', () => {
  it.live(
    'is done once the page has shown what it was told, or a short while on where no frame comes',
    () =>
      Effect.gen(function* () {
        expect(yield* Viewport.painted).toBeUndefined();
      }),
  );
});

describe('Viewport.sharp', () => {
  it('is multisampled, a pixel for each of the screen’s, and spreads into options', () => {
    const options: Viewport.Options = {
      ...Viewport.sharp,
      occlusion: Option.some(Viewport.occlusion()),
    };
    expect(Viewport.pixelRatioOf(Viewport.sharp, 2)).toBe(2);
    expect(Viewport.drawingOf(Viewport.sharp)).toEqual({ _tag: 'Alone', multisampled: true });
    expect(Viewport.drawingOf(options)._tag).toBe('Passes');
  });
});

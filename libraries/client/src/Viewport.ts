import { Data, Deferred, Effect, Option, PubSub, Queue, type Scope, Stream } from 'effect';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom as bloomOf } from 'three/addons/tsl/display/BloomNode.js';
import { motionBlur as blurredBy } from 'three/addons/tsl/display/MotionBlur.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import SSAAPassNode from 'three/addons/tsl/display/SSAAPassNode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import {
  Fn,
  Loop,
  builtinAOContext,
  diffuseColor,
  dot,
  exp,
  float,
  ivec2,
  log2,
  max,
  renderOutput,
  texture,
  toneMappingExposure,
  uniform,
  vec3,
  int,
  metalness,
  roughness,
  unpackRGBToNormal,
  packNormalToRGB,
  mrt,
  normalView,
  output,
  pass,
  rtt,
  sample,
  screenUV,
  vec4,
  vec2,
  velocity,
} from 'three/tsl';
import * as Three from 'three/webgpu';
import * as Antialiasing from '#src/Antialiasing.ts';
import * as Exposure from '#src/Exposure.ts';
import * as Look from '#src/Look.ts';
import type * as RayTracing from '#src/RayTracing.ts';
import * as SceneTracer from '#src/SceneTracer.ts';
import * as WhiteBalance from '#src/WhiteBalance.ts';

/**
 * A game's state drawn onto a canvas by a `WebGPURenderer`: a scene to put views' objects in, a camera, and a loop that runs at every frame the display shows. It lives in the browser only.
 *
 * Time comes from the display: each frame is told the time between the moments the display showed this frame and the one before, never when code happens to run.
 *
 * The renderer, the scene, and the camera are Three.js's own, as bare Three.js has them: what a viewport does not do, such as drawing another camera's picture into a texture, is done with them as Three.js does it.
 */
export interface Viewport {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: Three.WebGPURenderer;
  readonly scene: Three.Scene;
  readonly camera: Three.PerspectiveCamera;
  /** The white balance the picture is shown with now, as a matrix turning each linear colour before it is mapped to the screen's, which a photograph takes as it starts: none unless metered. */
  readonly balance: Three.Matrix3;
  /** The look the picture is graded with within AgX, if any, which a photograph is graded with too: none unless told. */
  readonly look: Option.Option<Look.Look>;
  /** Every click on the canvas from now on, as a point of the screen, from -1 to 1 across it and up it. */
  readonly clicks: Stream.Stream<{ readonly x: number; readonly y: number }>;
  /** Every time from now on the canvas is fitted anew, to a new size or a screen of another density: blank after it until drawn again, so a frame that leaves the picture as it was, such as one paused, draws it once more. */
  readonly fitted: Stream.Stream<void>;
  /** Draws the scene as it is now, from the camera; nothing once the graphics device is lost. */
  readonly render: Effect.Effect<void>;
  /** Waits until the graphics device is lost, such as when a driver resets or the browser takes it back, and is why: nothing is drawn after it. */
  readonly lost: Effect.Effect<{ readonly reason: string }>;
  /** Draws the scene as it is now, or as `draw` draws it, such as a photograph being developed, and takes a shot of it: a PNG, as base64, at most `width` pixels across if given, and its size; for showing a tool what a person sees. */
  readonly capture: (
    width: Option.Option<number>,
    draw?: Effect.Effect<void>,
  ) => Effect.Effect<
    { readonly png: string; readonly width: number; readonly height: number },
    ViewportError
  >;
  /** How many frames `loop` drew within the last second: as many as the display shows while every frame is drawn in time, fewer as frames are skipped, and none while nothing is drawn, as in a tab in the background. */
  readonly framesPerSecond: Effect.Effect<number>;
  /** Runs `frame` with the seconds since the frame before, at every frame the display shows, until the scope closes. A frame draws with `render` when there is something to draw, as a frame of bare Three.js's draws itself: one paused can leave the picture as it was. */
  readonly loop: <R>(
    frame: (seconds: number) => Effect.Effect<void, never, R>,
  ) => Effect.Effect<void, never, R | Scope.Scope>;
}

export class ViewportError extends Data.TaggedError('ViewportError')<{
  readonly reason: string;
}> {}

/** The longest a frame is told passed: a tab in the background comes back to a short step, not a leap. */
const LONGEST_FRAME = 0.25;

/** The seconds between the display's moment for the frame before, if there was one, and for this one: never less than none, never more than a short step. */
export const secondsBetween = (previous: Option.Option<number>, now: number): number =>
  Option.match(previous, {
    onNone: () => 0,
    onSome: (then) => Math.min(Math.max((now - then) / 1000, 0), LONGEST_FRAME),
  });

/** How many of the frames drawn at the display's moments `drawn`, in milliseconds, were drawn within the second before `now`. */
export const framesPerSecond = (drawn: ReadonlyArray<number>, now: number): number =>
  drawn.filter((at) => at > now - 1000 && at <= now).length;

/** The longest a page is waited on to show what it was told, where no frame comes, as for a tab in the background. */
const PAINTED_AT_LATEST = 200;

/** Done once the page has shown what it was just told, two frames of the display on, or a short while on where no frame comes: for a page about to hold the browser up, such as while its shaders are made, to say so first. */
export const painted: Effect.Effect<void> = Effect.callback<void>((resume) => {
  const finish = () => resume(Effect.void);
  const timer = setTimeout(finish, PAINTED_AT_LATEST);
  const frames = { first: 0, second: 0 };
  frames.first = requestAnimationFrame(() => {
    frames.second = requestAnimationFrame(finish);
  });
  return Effect.sync(() => {
    clearTimeout(timer);
    cancelAnimationFrame(frames.first);
    cancelAnimationFrame(frames.second);
  });
});

/** A shot of what `canvas` holds now, as a PNG in base64, at most `width` pixels across if given, over the canvas's own background as the page styles it. A canvas holds what was drawn only until the task that drew it ends, so a shot is taken in the same task as the drawing: for a page that draws with a renderer of its own rather than a viewport. */
export const shot = (
  canvas: HTMLCanvasElement,
  width: Option.Option<number>,
): Effect.Effect<
  { readonly png: string; readonly width: number; readonly height: number },
  ViewportError
> =>
  Effect.suspend(() => {
    const scale = Option.match(width, {
      onNone: () => 1,
      onSome: (most) => Math.min(1, most / Math.max(canvas.width, 1)),
    });
    const taken = document.createElement('canvas');
    taken.width = Math.max(1, Math.round(canvas.width * scale));
    taken.height = Math.max(1, Math.round(canvas.height * scale));
    const drawing = taken.getContext('2d');
    if (drawing === null) {
      return Effect.fail(new ViewportError({ reason: 'A shot cannot be drawn here.' }));
    }
    // What shows through where nothing is drawn is the canvas's own background, as the page styles it.
    drawing.fillStyle = getComputedStyle(canvas).backgroundColor;
    drawing.fillRect(0, 0, taken.width, taken.height);
    drawing.drawImage(canvas, 0, 0, taken.width, taken.height);
    const url = taken.toDataURL('image/png');
    return Effect.succeed({
      png: url.slice(url.indexOf(',') + 1),
      width: taken.width,
      height: taken.height,
    });
  });

/** Ambient occlusion: the ambient light darkened where surfaces close in on each other, in creases, corners, and beneath what stands on the ground, which grounds objects in the scene. Only the ambient light is darkened; direct light and its shadows are left as they are. */
export interface Occlusion {
  /** How far, in the scene's units, a surface darkens the ambient light reaching what lies near it. */
  readonly radius: number;
  /** How dark it makes it: 0 not at all, 1 as dark as it works out, and more darker still. */
  readonly strength: number;
  /** The share of the canvas's resolution it is worked out at, from a tenth to all of it: half is enough for most scenes, at a quarter of the cost. */
  readonly resolution: number;
}

/** Ambient occlusion as told, the rest as most scenes want it: shading what lies within half a unit, at full strength, worked out at half the resolution. */
export const occlusion = (told: Partial<Occlusion> = {}): Occlusion => ({
  radius: Math.max(told.radius ?? 0.5, 0),
  strength: Math.max(told.strength ?? 1, 0),
  resolution: Math.min(Math.max(told.resolution ?? 0.5, 0.1), 1),
});

/** Motion blur: what moves across the screen while a frame is shown is smeared along its way, as a camera's shutter smears it, so motion reads smooth at any rate of frames: the shutter open for `shutter` of a frame's time, from none of it to all of it, and the smear sampled `samples` times along the way. */
export interface MotionBlur {
  readonly shutter: number;
  readonly samples: number;
}

/** Motion blur as told, the rest as most scenes want it: the shutter open half a frame, as a film camera's at its usual angle, sampled twelve times along the way, from two to thirty-two. */
export const motionBlur = (told: Partial<MotionBlur> = {}): MotionBlur => ({
  shutter: Math.min(Math.max(told.shutter ?? 0.5, 0), 1),
  samples: Math.min(Math.max(Math.round(told.samples ?? 12), 2), 32),
});

/** Bloom: what is brighter than `threshold`, white being one, glows about itself, as light scattered in a lens and an eye glows about a bright light: as strong as `strength`, from none, and spreading as far as `radius`, from none to all it may. */
export interface Bloom {
  readonly strength: number;
  readonly radius: number;
  readonly threshold: number;
}

/** Bloom as told, the rest as a lens glows: a tenth as strong as what glows, about what is brighter than white, half as far as it may spread. */
export const bloom = (told: Partial<Bloom> = {}): Bloom => ({
  strength: Math.max(told.strength ?? 0.1, 0),
  radius: Math.min(Math.max(told.radius ?? 0.5, 0), 1),
  threshold: Math.max(told.threshold ?? 1, 0),
});

/** A viewport drawing into a picture, from which the screen's is made at the end: with ambient occlusion, ray tracing, bloom, and motion blur, if given, antialiased as told, not at all unless told otherwise, exposed as Three.js's exposure says unless metered, as `Exposure` meters it, Three.js's exposure then set as the metering comes to, its white unbalanced unless balanced as `WhiteBalance` balances it, on a grey card about the middle of the frame, and its colours mapped to the screen's as Three.js's tone mapping maps them, unless graded by a look, when they are mapped by AgX graded so, as `Look` maps them. What blends over what is behind it blends in the picture's linear colours. */
export interface Pictured {
  readonly output?: 'Picture';
  readonly occlusion?: Option.Option<Occlusion>;
  readonly rayTracing?: Option.Option<RayTracing.RayTracing>;
  readonly motionBlur?: Option.Option<MotionBlur>;
  readonly bloom?: Option.Option<Bloom>;
  readonly antialiasing?: Antialiasing.Antialiasing;
  readonly exposure?: Option.Option<Exposure.Metered>;
  readonly whiteBalance?: Option.Option<WhiteBalance.Metered>;
  readonly look?: Option.Option<Look.Look>;
}

/** A viewport drawing straight onto the screen, each shader putting its colours in the screen's as it draws, with no picture in between: cheaper, and what blends over what is behind it blends in the screen's colours, as WebGL's renderer has it. With no picture, nothing is drawn through passes after it: it is antialiased by the renderer alone, if told to. */
export interface Direct {
  readonly output: 'Direct';
  readonly antialiasing?: Antialiasing.Alone;
}

/** How a viewport draws: into a picture unless told to draw straight onto the screen, with as many pixels for each of the canvas's as `pixelRatio` makes of the screen's density, one unless told otherwise. It is asked again whenever the canvas changes its size or moves to a screen of another density. Unless told otherwise, a viewport draws as bare Three.js does; what more it should do is asked for, one thing at a time or through a preset such as `sharp`. */
export type Options = {
  readonly pixelRatio?: (screen: number) => number;
} & (Pictured | Direct);

/** How a viewport draws, as its options come to: the renderer alone, multisampled or not; straight onto the screen, multisampled or not; or through passes. */
export type Drawing =
  | { readonly _tag: 'Alone'; readonly multisampled: boolean }
  | { readonly _tag: 'Direct'; readonly multisampled: boolean }
  | {
      readonly _tag: 'Passes';
      readonly occlusion: Option.Option<Occlusion>;
      readonly rayTracing: Option.Option<RayTracing.RayTracing>;
      readonly motionBlur: Option.Option<MotionBlur>;
      readonly bloom: Option.Option<Bloom>;
      readonly antialiasing: Antialiasing.Antialiasing;
      readonly exposure: Option.Option<Exposure.Metered>;
      readonly whiteBalance: Option.Option<WhiteBalance.Metered>;
      readonly look: Option.Option<Look.Look>;
    };

/** How a viewport told `options` draws: the renderer draws alone unless ambient occlusion, ray tracing, motion blur, bloom, antialiasing, metering its exposure or white balance, or a look needs a pass. */
export const drawingOf = (options: Options): Drawing => {
  if (options.output === 'Direct') {
    const antialiasing = options.antialiasing ?? Antialiasing.none;
    return { _tag: 'Direct', multisampled: Antialiasing.multisampled(antialiasing) };
  }
  const occlusion = options.occlusion ?? Option.none();
  const rayTracing = options.rayTracing ?? Option.none();
  const motionBlur = options.motionBlur ?? Option.none();
  const bloomed = options.bloom ?? Option.none();
  const antialiasing = options.antialiasing ?? Antialiasing.none;
  const exposure = options.exposure ?? Option.none();
  const whiteBalance = options.whiteBalance ?? Option.none();
  const look = options.look ?? Option.none();
  return Option.isNone(occlusion) &&
    Option.isNone(rayTracing) &&
    Option.isNone(motionBlur) &&
    Option.isNone(bloomed) &&
    Option.isNone(exposure) &&
    Option.isNone(whiteBalance) &&
    Option.isNone(look) &&
    (antialiasing._tag === 'None' || antialiasing._tag === 'Multisample')
    ? { _tag: 'Alone', multisampled: Antialiasing.multisampled(antialiasing) }
    : {
        _tag: 'Passes',
        occlusion,
        rayTracing,
        motionBlur,
        bloom: bloomed,
        antialiasing,
        exposure,
        whiteBalance,
        look,
      };
};

/** How many pixels a viewport told `options` draws for each of a screen of `screen` pixels a point. */
export const pixelRatioOf = (options: Options, screen: number): number =>
  (options.pixelRatio ?? (() => 1))(screen);

/** A pixel drawn for each of the screen's, however dense, the screen's own density. */
export const screenDensity = (screen: number) => screen;

/** Sharp: multisampled, and a pixel drawn for each of the screen's. A preset to spread into options and change as needed, such as `{ ...Viewport.sharp, output: 'Direct' }`. */
export const sharp: {
  readonly antialiasing: Antialiasing.Multisample;
  readonly pixelRatio: (screen: number) => number;
} = { antialiasing: Antialiasing.multisample, pixelRatio: screenDensity };

/** Something drawn with that holds resources on the graphics device until it is let go of. */
interface Held {
  readonly dispose: () => void;
}

/** The ambient occlusion of `scene` seen from `camera`, as `told`, worked out at `resolution`, a share of the canvas's, and blended over the frames when `temporal`: first the scene's depth and its normals alone, from which the occlusion is worked out and then smoothed: a picture of how much of the ambient light reaches each surface, in red. Everything it is drawn with is given to `hold`. */
const occlusionOf = (
  scene: Three.Scene,
  camera: Three.PerspectiveCamera,
  told: Occlusion,
  drawing: { readonly resolution: number; readonly temporal: boolean },
  hold: <A extends Held>(held: A) => A,
) => {
  // One sample a pixel: the occlusion reads the depth as it is, which it cannot from a smoothed one.
  const shapes = hold(pass(scene, camera, { samples: 0 }));
  shapes.transparent = false;
  shapes.setResolutionScale(drawing.resolution);
  shapes.setMRT(mrt({ output: packNormalToRGB(normalView) }));
  // Normals need no more than a byte each.
  shapes.getTexture('output').type = Three.UnsignedByteType;
  const normals = sample((uv) => unpackRGBToNormal(shapes.getTextureNode().sample(uv)));
  const shade = hold(ao(shapes.getTextureNode('depth'), normals, camera));
  shade.resolutionScale = told.resolution;
  shade.radius.value = told.radius;
  shade.scale.value = told.strength;
  // Blended over the frames, each frame's samples are turned aside from the last's, so together they see more.
  shade.useTemporalFiltering = drawing.temporal;
  // Worked out from a few samples a pixel, at a share of the resolution, the occlusion is noisy and coarse: it is smoothed and brought to the whole resolution along the surfaces it lies on, never across an edge between them, once a frame.
  const smoothed = hold(
    denoise(shade.getTextureNode(), shapes.getTextureNode('depth'), normals, camera),
  );
  return hold(rtt(smoothed));
};

/** A supersampling pass that draws with its context, as every other pass does, which Three's leaves out: the ambient occlusion among it. */
class Supersampled extends SSAAPassNode {
  override updateBefore(frame: Three.NodeFrame) {
    const { renderer } = frame;
    const drawnWith = this.contextNode;
    if (renderer === null || drawnWith === null) {
      return super.updateBefore(frame);
    }
    const before = renderer.contextNode;
    renderer.contextNode = drawnWith;
    try {
      return super.updateBefore(frame);
    } finally {
      renderer.contextNode = before;
    }
  }
}

/** The scene drawn `samples` times a frame, each a fraction of a pixel aside, and averaged. */
const supersampled = (scene: Three.Scene, camera: Three.PerspectiveCamera, samples: number) => {
  const drawn = new Supersampled(scene, camera);
  drawn.sampleLevel = Math.log2(samples);
  return drawn;
};

/** How far Three's screen-space indirect light, which sums what each of its steps finds, is scaled for a strength of 1: as bright as the scene's own tracing finds it. */
const SCREEN_LIGHT = 4;

/** The indirect light and reflections of `scene` from `camera`, traced by `renderer` as `told`, from what `drawn` drew, and what is done each frame before the passes draw. Everything it is drawn with is given to `hold`. */
const tracedOf = (
  renderer: Three.WebGPURenderer,
  scene: Three.Scene,
  camera: Three.PerspectiveCamera,
  told: RayTracing.RayTracing,
  drawn: Three.PassNode,
  kept: (at: Three.Node<'vec2'>) => Three.Node<'float'>,
  temporal: boolean,
  hold: <A extends Held>(held: A) => A,
): {
  readonly light: Option.Option<{
    readonly gi: Three.Node<'vec3'>;
    readonly reaching: Three.Node<'float'>;
  }>;
  readonly reflections: Option.Option<Three.Node<'vec4'>>;
  readonly shadows: Option.Option<Three.Node<'vec4'>>;
  readonly before: () => void;
} => {
  const picture = drawn.getTextureNode('output');
  const depth = drawn.getTextureNode('depth');
  const normals = drawn.getTextureNode('normal');
  const normal = (at: Three.Node<'vec2'>) =>
    unpackRGBToNormal(normals.sample(at).level(int(0)).rgb);
  const surfaces = sample((at) => unpackRGBToNormal(normals.sample(at).rgb));
  const diffuse = drawn.getTextureNode('diffuse');
  if (told._tag === 'Screen') {
    return {
      light: Option.map(told.light, ({ strength, occlusion, radius }) => {
        const traced = hold(ssgi(picture, depth, surfaces, camera));
        // The radius in the scene's units, as the scene's tracing takes it, rather than a share of the screen.
        traced.useScreenSpaceSampling.value = false;
        traced.radius.value = radius;
        traced.giIntensity.value = strength * SCREEN_LIGHT;
        traced.aoIntensity.value = occlusion;
        traced.useTemporalFiltering = temporal;
        return { gi: traced.getGINode().rgb, reaching: traced.getAONode().r };
      }),
      reflections: Option.map(told.reflections, ({ strength, distance }) => {
        const traced = hold(
          ssr(picture, depth, surfaces, {
            metalnessNode: diffuse.a,
            roughnessNode: normals.a,
            camera,
          }),
        );
        traced.maxDistance.value = distance;
        traced.intensity.value = strength;
        traced.resolutionScale = told.resolution;
        return traced;
      }),
      shadows: Option.none(),
      before: () => {},
    };
  }
  const tracing = SceneTracer.tracing(
    renderer,
    scene,
    camera,
    {
      picture,
      depth,
      normal,
      surfaces: normals,
      diffuse,
      velocity: drawn.getTextureNode('velocity'),
      kept,
    },
    told,
  );
  hold(tracing);
  return {
    // Traced through the scene, the light comes steadied over the frames and smoothed.
    light: Option.map(tracing.light, (traced) => {
      const steady = traced.getTextureNode();
      return { gi: steady.rgb, reaching: steady.a };
    }),
    reflections: tracing.reflections,
    shadows: tracing.shadows,
    before: tracing.sync,
  };
};

/** Whether ray tracing `rayTracing` follows where each pixel moved since the frame before: tracing through the scene does, to steady its light over the frames. */
const tracedOverTime = (rayTracing: Option.Option<RayTracing.RayTracing>) =>
  Option.exists(rayTracing, (told) => told._tag === 'Scene');

/** How many texels across and up a frame is added up in for its metering, before they are added up to one. */
const METERED = 64;

/** How many points across and up each of those texels reads of the frame. */
const READ = 4;

/**
 * What `integrand` comes to added up over the middle `reach` of the frame, a share of it across and up, each time `add` is asked: the graphics device reads it at many points, `READ` × `READ` in each of `METERED` × `METERED` texels, adds them into those texels and then into one, and tells the four numbers it comes to without the frame waiting on it; one telling at a time, none while one is under way.
 */
const summingOf = (
  renderer: Three.WebGPURenderer,
  reach: number,
  integrand: (at: Three.Node<'vec2'>) => Three.Node<'vec4'>,
) => {
  const options = {
    type: Three.FloatType,
    depthBuffer: false,
    minFilter: Three.NearestFilter,
    magFilter: Three.NearestFilter,
  };
  const texels = new Three.RenderTarget(METERED, METERED, options);
  const whole = new Three.RenderTarget(1, 1, options);
  const across = reach / (METERED * READ);
  const adding = new Three.NodeMaterial();
  adding.fragmentNode = Fn(() => {
    const middle = screenUV.sub(0.5).mul(reach).add(0.5);
    const sums = vec4(0).toVar();
    for (let column = 0; column < READ; column++) {
      for (let row = 0; row < READ; row++) {
        sums.addAssign(
          integrand(
            middle.add(vec2((column - (READ - 1) / 2) * across, (row - (READ - 1) / 2) * across)),
          ),
        );
      }
    }
    return sums;
  })();
  const added = texture(texels.texture);
  const total = new Three.NodeMaterial();
  total.fragmentNode = Fn(() => {
    const sums = vec4(0).toVar();
    Loop(METERED * METERED, ({ i }) => {
      sums.addAssign(added.load(ivec2(i.mod(METERED), i.div(METERED))));
    });
    return sums;
  })();
  for (const material of [adding, total]) {
    material.depthTest = false;
    material.depthWrite = false;
    material.toneMapped = false;
  }
  const quad = new Three.QuadMesh(adding);
  // What the renderer is set to while the frame is added up, kept to set it back after.
  const state = Three.RendererUtils.saveRendererState(renderer);
  const busy = { reading: false };
  return {
    add: (told: (sums: readonly [number, number, number, number]) => void) => {
      if (busy.reading) {
        return;
      }
      busy.reading = true;
      Three.RendererUtils.resetRendererState(renderer, state);
      renderer.setRenderTarget(texels);
      quad.material = adding;
      quad.render(renderer);
      renderer.setRenderTarget(whole);
      quad.material = total;
      quad.render(renderer);
      Three.RendererUtils.restoreRendererState(renderer, state);
      void renderer.readRenderTargetPixelsAsync(whole, 0, 0, 1, 1).then(
        (read) => {
          busy.reading = false;
          told([read[0] ?? 0, read[1] ?? 0, read[2] ?? 0, read[3] ?? 0]);
        },
        () => {
          busy.reading = false;
        },
      );
    },
    dispose: () => {
      texels.dispose();
      whole.dispose();
      adding.dispose();
      total.dispose();
    },
  };
};

/** How long ago `before` was, in seconds, as `performance.now` tells it. */
const secondsSince = (before: number) => (performance.now() - before) / 1000;

/**
 * The exposure of what `picture` shows metered as `told`, each time `measure` is asked once a frame: the whole frame added up, each point's brightness in stops weighed as `Exposure.weightAt` weighs it, before the frame's colours are mapped to the screen's, so the exposure never meters itself; and as the graphics device tells what it added up, the exposure comes nearer what `Exposure.targetOf` aims for, as `Exposure.adapted` brings it, and is set as Three.js's exposure, which its tone mapping and a photograph read. The first telling sets it at once.
 */
const exposureOf = (
  renderer: Three.WebGPURenderer,
  picture: Three.TextureNode,
  told: Exposure.Metered,
) => {
  const shown = texture(picture.value);
  const summing = summingOf(renderer, 1, (at) => {
    const brightness = max(
      dot(shown.sample(at).level(int(0)).rgb, vec3(0.2126, 0.7152, 0.0722)),
      Exposure.FLOOR,
    );
    const away = at.sub(0.5);
    const weight = float(Exposure.EDGE).add(
      exp(
        dot(away, away)
          .negate()
          .div(Exposure.SPREAD ** 2),
      ),
    );
    return vec4(weight.mul(log2(brightness)), weight, 0, 0);
  });
  const kept: { stops: Option.Option<{ readonly stops: number; readonly at: number }> } = {
    stops: Option.none(),
  };
  return {
    measure: () =>
      summing.add(([stops, weights]) => {
        const target = Exposure.targetOf(Exposure.averageOf({ stops, weights }), told);
        const now = Option.match(kept.stops, {
          onNone: () => target,
          onSome: (before) => Exposure.adapted(before.stops, target, secondsSince(before.at), told),
        });
        kept.stops = Option.some({ stops: now, at: performance.now() });
        renderer.toneMappingExposure = 2 ** now;
      }),
    dispose: summing.dispose,
  };
};

/**
 * The white balance of what `picture` shows, its surfaces as `albedo` paints them, as `told`, set into `balance` each time `measure` is asked once a frame: about the middle of the frame, as a grey card held there, the light falling on what is there is read as what it shows over what it is painted, each weighed most in the middle, before the frame's colours are mapped to the screen's; and as the graphics device tells what it read, the balance comes nearer what `WhiteBalance.balanceOf` aims for, as `WhiteBalance.adapted` brings it. Where nothing painted is there, such as the sky, nothing is read. The first telling sets it at once.
 */
const whiteBalanceOf = (
  renderer: Three.WebGPURenderer,
  picture: Three.TextureNode,
  albedo: Three.TextureNode,
  told: WhiteBalance.Metered,
  balance: Three.Matrix3,
) => {
  const shown = texture(picture.value);
  const painted = texture(albedo.value);
  const weightAt = (at: Three.Node<'vec2'>) => {
    const away = at.sub(0.5);
    return exp(
      dot(away, away)
        .negate()
        .div(told.spot ** 2),
    );
  };
  const reach = Math.min(told.spot * 4, 1);
  const lit = summingOf(renderer, reach, (at) =>
    vec4(shown.sample(at).level(int(0)).rgb.mul(weightAt(at)), 0),
  );
  const paint = summingOf(renderer, reach, (at) =>
    vec4(painted.sample(at).level(int(0)).rgb.mul(weightAt(at)), 0),
  );
  const kept: {
    balance: Option.Option<{ readonly balance: WhiteBalance.Balance; readonly at: number }>;
    shown: Option.Option<readonly [number, number, number, number]>;
  } = { balance: Option.none(), shown: Option.none() };
  const settle = (painting: readonly [number, number, number, number]) =>
    Option.map(kept.shown, (seen) => {
      kept.shown = Option.none();
      if (Math.min(painting[0], painting[1], painting[2]) <= 1e-6) {
        return;
      }
      const light: WhiteBalance.Colour = [
        seen[0] / painting[0],
        seen[1] / painting[1],
        seen[2] / painting[2],
      ];
      const target = WhiteBalance.balanceOf(light, told);
      const now = Option.match(kept.balance, {
        onNone: () => target,
        onSome: (before) =>
          WhiteBalance.adapted(before.balance, target, secondsSince(before.at), told),
      });
      kept.balance = Option.some({ balance: now, at: performance.now() });
      const [m0 = 1, m1 = 0, m2 = 0, m3 = 0, m4 = 1, m5 = 0, m6 = 0, m7 = 0, m8 = 1] =
        WhiteBalance.matrixOf(now);
      balance.set(m0, m1, m2, m3, m4, m5, m6, m7, m8);
    });
  return {
    measure: () => {
      lit.add((sums) => {
        kept.shown = Option.some(sums);
      });
      paint.add(settle);
    },
    dispose: () => {
      lit.dispose();
      paint.dispose();
    },
  };
};

/** The passes `scene` is drawn through from `camera`, with ambient occlusion, ray tracing, bloom, and motion blur if given, antialiased as `antialiasing` asks, and its exposure metered if told; let go of with the scope. */
const pipelineOf = (
  renderer: Three.WebGPURenderer,
  scene: Three.Scene,
  camera: Three.PerspectiveCamera,
  occlusion: Option.Option<Occlusion>,
  rayTracing: Option.Option<RayTracing.RayTracing>,
  motionBlur: Option.Option<MotionBlur>,
  glow: Option.Option<Bloom>,
  antialiasing: Antialiasing.Antialiasing,
  exposure: Option.Option<Exposure.Metered>,
  whiteBalance: Option.Option<WhiteBalance.Metered>,
  balance: Three.Matrix3,
  look: Option.Option<Look.Look>,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const held = new Array<Held>();
      const hold = <A extends Held>(resource: A): A => {
        held.push(resource);
        return resource;
      };
      const drawing = {
        resolution: antialiasing._tag === 'Temporal' ? antialiasing.resolution : 1,
        temporal: antialiasing._tag === 'Temporal',
      };
      // Multisampled, the scene is drawn four times along the edges of geometry into the picture, as the renderer would draw it onto the screen.
      const drawn = hold(
        antialiasing._tag === 'Supersample'
          ? supersampled(scene, camera, antialiasing.samples)
          : pass(scene, camera, { samples: Antialiasing.multisampled(antialiasing) ? 4 : 0 }),
      );
      drawn.setResolutionScale(drawing.resolution);
      // Ray tracing reads which way each surface faces, its colour, and how metal and rough it is; blending a frame into the ones before, adding the light traced through the scene up over the frames, and smearing what moves, follow where each pixel moved since.
      drawn.setMRT(
        mrt({
          output,
          ...(drawing.temporal || Option.isSome(motionBlur) || tracedOverTime(rayTracing)
            ? { velocity }
            : {}),
          // Two pictures a byte a part: which way each surface faces and how rough it is, and its colour and how metal it is, within what every device lets a pixel write; its colour too for balancing its white, which reads the light on it.
          ...(Option.isSome(rayTracing)
            ? { normal: vec4(packNormalToRGB(normalView), roughness) }
            : {}),
          ...(Option.isSome(rayTracing) || Option.isSome(whiteBalance)
            ? { diffuse: vec4(diffuseColor.rgb, metalness) }
            : {}),
        }),
      );
      for (const name of [
        ...(Option.isSome(rayTracing) ? ['normal'] : []),
        ...(Option.isSome(rayTracing) || Option.isSome(whiteBalance) ? ['diffuse'] : []),
      ]) {
        drawn.getTexture(name).type = Three.UnsignedByteType;
      }
      // How much of the ambient light reaches each surface drawn, as its occlusion keeps it.
      const occluded = Option.map(occlusion, (told) =>
        occlusionOf(scene, camera, told, drawing, hold),
      );
      if (Option.isSome(occluded)) {
        drawn.contextNode = builtinAOContext(occluded.value.sample(screenUV).r);
      }
      const kept = (at: Three.Node<'vec2'>): Three.Node<'float'> =>
        Option.match(occluded, {
          onNone: () => float(1),
          onSome: (shade) => shade.sample(at).level(int(0)).r,
        });
      const traced = Option.map(rayTracing, (told) =>
        tracedOf(renderer, scene, camera, told, drawn, kept, drawing.temporal, hold),
      );
      const picture = drawn.getTextureNode('output');
      // Shadowed from the direct light, lit by what the surfaces cast on one another, the ambient light kept from where it does not reach, and then what they reflect laid over it.
      const lit: Three.TextureNode = Option.match(traced, {
        onNone: () => picture,
        onSome: ({ light, reflections, shadows }) => {
          // The direct light a shadow keeps from a surface is taken from what it shows, first.
          const shaded = Option.match(shadows, {
            onNone: () => picture,
            onSome: (kept) => vec4(picture.rgb.sub(kept.rgb).max(0), picture.a),
          });
          const withLight = Option.match(light, {
            onNone: () => shaded,
            // What surfaces cast on one another replaces the sky all round they were lit by, so where they are darker it takes from what is shown, never below none.
            onSome: ({ gi, reaching }) =>
              vec4(
                shaded.rgb.mul(reaching).add(drawn.getTextureNode('diffuse').rgb.mul(gi)).max(0),
                shaded.a,
              ),
          });
          // What a surface reflects comes already weighed by how strongly it does, and is added to what it shows.
          return hold(
            rtt(
              Option.match(reflections, {
                onNone: () => withLight,
                onSome: (reflected) => vec4(withLight.rgb.add(reflected.rgb).max(0), withLight.a),
              }),
            ),
          );
        },
      });
      const shown = (() => {
        switch (antialiasing._tag) {
          case 'None':
          case 'Multisample':
          case 'Supersample':
            return lit;
          case 'Morphological':
            return hold(smaa(lit));
          case 'Temporal': {
            const resolve = antialiasing.resolution < 1 ? taau : traa;
            return hold(
              resolve(lit, drawn.getTextureNode('depth'), drawn.getTextureNode('velocity'), camera),
            );
          }
        }
      })();
      // Glowing about what is brighter than white, once the picture is whole and smooth, before its colours are mapped to the screen's.
      const glowing = Option.match(glow, {
        onNone: () => shown,
        onSome: ({ strength, radius, threshold }) => {
          const whole = shown === lit ? lit : hold(rtt(shown));
          return whole.add(hold(bloomOf(whole, strength, radius, threshold)));
        },
      });
      // Smeared last, once the picture is whole and smooth, along where each pixel moved while the shutter was open: half of how far it moved across the screen, as the screen runs two units across, sampled about where it is now.
      const blurred = Option.match(motionBlur, {
        onNone: () => glowing,
        onSome: ({ shutter, samples }) =>
          blurredBy(
            glowing === lit ? lit : hold(rtt(glowing)),
            drawn.getTextureNode('velocity').xy.mul(vec2(0.5, -0.5).mul(shutter)),
            int(samples),
          ),
      });
      // Its white balanced last, as a camera balances it, before its colours are mapped to the screen's.
      const balanced = Option.match(whiteBalance, {
        onNone: () => blurred,
        onSome: () => {
          const whole = new Three.ConvertNode<'vec4'>(blurred, 'vec4');
          return vec4(uniform(balance).mul(whole.rgb), whole.a);
        },
      });
      const pipeline = hold(new Three.RenderPipeline(renderer, balanced));
      // Graded by a look, its colours are mapped to the screen's by AgX graded so, as Three.js's exposure says, and then put out in the screen's colour space, as Three.js puts out the rest.
      Option.map(look, (graded) => {
        const whole = new Three.ConvertNode<'vec4'>(balanced, 'vec4');
        pipeline.outputNode = renderOutput(
          vec4(
            Look.agxNode(
              whole.rgb,
              new Three.ConvertNode<'float'>(toneMappingExposure, 'float'),
              graded,
            ),
            whole.a,
          ),
          Three.NoToneMapping,
        );
        pipeline.outputColorTransform = false;
      });
      const before = Option.match(traced, { onNone: () => () => {}, onSome: (it) => it.before });
      // Metered on the picture as lit, before it glows, smears, or is mapped to the screen's colours.
      const metering = [
        ...Option.toArray(Option.map(exposure, (told) => hold(exposureOf(renderer, lit, told)))),
        ...Option.toArray(
          Option.map(whiteBalance, (told) =>
            hold(whiteBalanceOf(renderer, lit, drawn.getTextureNode('diffuse'), told, balance)),
          ),
        ),
      ];
      return {
        render: () => {
          before();
          pipeline.render();
          for (const { measure } of metering) {
            measure();
          }
        },
        held,
      };
    }),
    ({ held }) =>
      Effect.sync(() => {
        for (const resource of held) resource.dispose();
      }),
  );

const startRenderer = (canvas: HTMLCanvasElement, antialias: boolean) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const renderer = new Three.WebGPURenderer({ canvas, antialias });
        await renderer.init();
        return renderer;
      },
      catch: (cause) =>
        new ViewportError({
          reason: cause instanceof Error ? cause.message : 'The renderer failed to start.',
        }),
    }),
    (renderer) => Effect.promise(() => renderer.dispose()),
  );

/** Where a pointer at `pointer` is on a canvas at `canvas`, from -1 to 1 across it and up it, as Three.js's normalized device coordinates run. */
export const pointOf = (
  pointer: { readonly clientX: number; readonly clientY: number },
  canvas: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
) => ({
  x: ((pointer.clientX - canvas.left) / canvas.width) * 2 - 1,
  y: 1 - ((pointer.clientY - canvas.top) / canvas.height) * 2,
});

/** A viewport drawing onto `canvas`, as `options` tell it to, and as bare Three.js does unless told otherwise: into a picture, with no ambient occlusion and no antialiasing, a pixel for each of the canvas's. */
export const make = (
  canvas: HTMLCanvasElement,
  options: Options = {},
): Effect.Effect<Viewport, ViewportError, Scope.Scope> =>
  Effect.gen(function* () {
    const drawing = drawingOf(options);
    const renderer = yield* startRenderer(
      canvas,
      drawing._tag !== 'Passes' && drawing.multisampled,
    );
    const scene = new Three.Scene();
    const camera = new Three.PerspectiveCamera();
    const balance = new Three.Matrix3();
    const draw = yield* (() => {
      switch (drawing._tag) {
        case 'Alone':
          return Effect.succeed(() => renderer.render(scene, camera));
        case 'Direct':
          return Effect.map(
            Effect.acquireRelease(
              Effect.sync(() => new Three.DirectRenderPipeline(renderer)),
              (direct) => Effect.sync(() => direct.dispose()),
            ),
            (direct) => () => direct.render(scene, camera),
          );
        case 'Passes':
          return Effect.map(
            pipelineOf(
              renderer,
              scene,
              camera,
              drawing.occlusion,
              drawing.rayTracing,
              drawing.motionBlur,
              drawing.bloom,
              drawing.antialiasing,
              drawing.exposure,
              drawing.whiteBalance,
              balance,
              drawing.look,
            ),
            (pipeline) => pipeline.render,
          );
      }
    })();

    // The graphics device lost is never had again: nothing is drawn on it.
    const lost = yield* Deferred.make<{ readonly reason: string }>();
    const tell = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => {
      tell.call(renderer, info);
      Deferred.doneUnsafe(lost, Effect.succeed({ reason: info.message }));
    };
    // Whether a frame has been drawn yet, before which a shot would show nothing of the state.
    const drawn = { once: false };
    const drawNow = () => {
      if (Deferred.isDoneUnsafe(lost)) return;
      draw();
      drawn.once = true;
    };

    const refits = yield* PubSub.unbounded<void>();
    const fit = () => {
      const width = Math.max(canvas.clientWidth, 1);
      const height = Math.max(canvas.clientHeight, 1);
      renderer.setPixelRatio(pixelRatioOf(options, window.devicePixelRatio));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      PubSub.publishUnsafe(refits, undefined);
    };
    fit();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver(fit);
        observer.observe(canvas);
        return observer;
      }),
      (observer) => Effect.sync(() => observer.disconnect()),
    );

    // Moved to a screen of another density, the canvas changes no size: the density is watched on its own, afresh after every change.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const density = { query: matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`) };
        const changed = () => {
          density.query.removeEventListener('change', changed);
          fit();
          density.query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
          density.query.addEventListener('change', changed);
        };
        density.query.addEventListener('change', changed);
        return () => density.query.removeEventListener('change', changed);
      }),
      (stop) => Effect.sync(stop),
    );

    const render = Effect.sync(drawNow);

    // The display's moments of the frames the loop drew lately, as `requestAnimationFrame` and `performance.now` tell time.
    const recent: { times: ReadonlyArray<number> } = { times: [] };

    const loop = <R>(frame: (seconds: number) => Effect.Effect<void, never, R>) =>
      Effect.gen(function* () {
        // The display's moment for each frame, newest only: a frame not yet drawn when the next comes is skipped.
        const shown = yield* Queue.sliding<number>(1);
        yield* Effect.acquireRelease(
          Effect.promise(() =>
            renderer.setAnimationLoop((time) => {
              Queue.offerUnsafe(shown, time);
            }),
          ),
          () => Effect.promise(() => renderer.setAnimationLoop(null)),
        );
        const clock = { previous: Option.none<number>() };
        yield* Effect.gen(function* () {
          const now = yield* Queue.take(shown);
          const seconds = secondsBetween(clock.previous, now);
          clock.previous = Option.some(now);
          yield* frame(seconds);
          // Kept for the last second only.
          recent.times = [...recent.times.filter((at) => at > now - 1000), now];
        }).pipe(Effect.forever, Effect.forkScoped);
      });

    // A click is a press of the primary button, or a touch, on the canvas.
    const clicks = Stream.callback<{ readonly x: number; readonly y: number }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (event: PointerEvent) => {
            if (event.button === 0) {
              Queue.offerUnsafe(queue, pointOf(event, canvas.getBoundingClientRect()));
            }
          };
          canvas.addEventListener('pointerdown', listener);
          return listener;
        }),
        (listener) => Effect.sync(() => canvas.removeEventListener('pointerdown', listener)),
      ),
    );

    // The canvas holds what was drawn only until the task that drew it ends, so the shot is taken in the same task.
    const capture = (width: Option.Option<number>, draw?: Effect.Effect<void>) =>
      Effect.suspend(() => {
        if (Deferred.isDoneUnsafe(lost)) {
          return Effect.fail(new ViewportError({ reason: 'The graphics device was lost.' }));
        }
        if (!drawn.once) {
          return Effect.fail(
            new ViewportError({
              reason: 'Nothing has been drawn yet: the page is still starting.',
            }),
          );
        }
        return Effect.andThen(draw ?? Effect.sync(drawNow), shot(canvas, width));
      });

    return {
      canvas,
      renderer,
      scene,
      camera,
      balance,
      look: drawing._tag === 'Passes' ? drawing.look : Option.none(),
      clicks,
      fitted: Stream.fromPubSub(refits),
      render,
      lost: Deferred.await(lost),
      capture,
      loop,
      framesPerSecond: Effect.sync(() => framesPerSecond(recent.times, performance.now())),
    };
  });

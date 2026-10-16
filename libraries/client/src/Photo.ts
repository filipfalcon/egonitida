import { Effect, Option, type Scope } from 'effect';
import { bloom as bloomOf } from 'three/addons/tsl/display/BloomNode.js';
import {
  Break,
  Fn,
  If,
  Loop,
  PI,
  clamp,
  cos,
  cross,
  dot,
  equirectUV,
  float,
  instanceIndex,
  int,
  max,
  min,
  mix,
  normalize,
  pow,
  rtt,
  screenUV,
  select,
  sin,
  sqrt,
  storage,
  texture,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as Three from 'three/webgpu';
import * as Denoiser from '#src/Denoiser.ts';
import * as HairTracer from '#src/HairTracer.ts';
import * as Look from '#src/Look.ts';
import * as PathTracer from '#src/PathTracer.ts';
import * as Poser from '#src/Poser.ts';
import * as SceneTracer from '#src/SceneTracer.ts';
import * as SheenTracer from '#src/SheenTracer.ts';
import * as Subsurface from '#src/Subsurface.ts';
import * as SubsurfaceTracer from '#src/SubsurfaceTracer.ts';
import * as SurfaceTracer from '#src/SurfaceTracer.ts';
import * as TracedScene from '#src/TracedScene.ts';
import type * as Viewport from '#src/Viewport.ts';

/**
 * A photograph of what a viewport shows, path traced: the scene gathered for rays as it is when the photograph is taken, and lit as it is lit then, and a path followed from the camera through every pixel, as `PathTracer.radiance` follows one, the paths averaged, so the picture grows finer the longer it is developed. Each time it is developed, the graphics device follows paths through the next rows of pixels, only once it has followed those before, and as many rows as it follows within its budget, so it never falls behind, with the work waiting on it piling up, nor keeps the page from drawing. The game may go on meanwhile: the photograph is of the moment it was taken.
 */

/** How many times a path bounces at most, as `PathTracer` has it, and from how many bounces on it may fade, as likely as it is dark; and how many suns light it at most. */
const BOUNCES = 32;
const FADING = 3;
const SUNS = 2;

/** How far from a surface a path leaves it, and how far a ray looks for what it meets. */
const AWAY = 1e-4;
const FAR = 1e6;

/** A photograph being developed: paths followed through the next rows of its pixels, once the graphics device has followed those before, added to them and drawn on the viewport's canvas, started anew from wherever its camera settles after it moves, the viewport drawn while it moves; and how many paths have been followed through every pixel so far. */
export interface Photo {
  readonly develop: Effect.Effect<void>;
  readonly samples: Effect.Effect<number>;
  /** Follows a single path, through its first pixel, smooths what it followed, and waits until the graphics device has: so its paths and its smoothing are made ready, the longest waits of a photograph, before it is shown. */
  readonly prepared: Effect.Effect<void>;
}

/** How long, in milliseconds, a camera stays still before a photograph starts anew from where it looks: while it moves, the viewport draws instead, and until the first pass from there is followed, what it drew last stays shown. */
export const SETTLING = 200;

/** Where `camera` looks from and how: its place and turn in the scene, as sixteen numbers, and its lens, how wide, how wide across to high, how near and far it sees, and how far it is zoomed; never how it is shifted less than a pixel, as temporal antialiasing shifts it every frame. */
export const viewOf = (camera: Three.PerspectiveCamera): ReadonlyArray<number> => [
  ...camera.matrixWorld.elements,
  camera.fov,
  camera.aspect,
  camera.near,
  camera.far,
  camera.zoom,
];

/** What turns a point of `camera`'s picture into one of its own space: the inverse of its projection as its lens makes it, never shifted. */
const unshiftedInverse = (camera: Three.PerspectiveCamera) => {
  const lens = camera.clone();
  lens.clearViewOffset();
  lens.updateProjectionMatrix();
  return lens.projectionMatrixInverse.clone();
};

/** How far apart two numbers of a view may be, as a share of the larger, and still be the same: a camera worked out anew to the same place differs only in its last bits. */
const SAME = 1e-12;

/** Whether a camera looks from `now` other than from `before`, as `viewOf` gives them. */
export const moved = (before: ReadonlyArray<number>, now: ReadonlyArray<number>): boolean =>
  before.length !== now.length ||
  before.some((value, index) => {
    const other = now[index] ?? Number.NaN;
    return !(Math.abs(value - other) <= SAME * Math.max(Math.abs(value), Math.abs(other), 1));
  });

/** How long, in milliseconds, the graphics device is given to follow each batch of paths: short enough that it never falls behind what it is asked, nor keeps the page from drawing. */
export const BUDGET = 25;

/** Which paths a photograph follows next: through every pixel how many times over so far, from which pixel, and through how many. */
export interface Batches {
  readonly pass: number;
  readonly first: number;
  readonly size: number;
}

/** The first batch of a photograph `width` pixels across: eight rows from the top. */
export const batchesOf = (width: number): Batches => ({ pass: 0, first: 0, size: width * 8 });

/** The batch after `batches`, which took `took` milliseconds, of a photograph `width` pixels across and `total` in all: from the pixel after it, the next pass begun after the last; as many more pixels as the budget gives time for, at most four times as many, whole rows of them, at least one and at most the photograph. */
export const batched = (
  batches: Batches,
  photograph: { readonly width: number; readonly total: number; readonly took: number },
): Batches => {
  const { width, total, took } = photograph;
  const next = batches.first + Math.min(batches.size, total - batches.first);
  const grown = batches.size * (took > 0 ? Math.min(BUDGET / took, 4) : 4);
  return {
    pass: next >= total ? batches.pass + 1 : batches.pass,
    first: next >= total ? 0 : next,
    size: Math.min(Math.max(Math.round(grown / width), 1) * width, total),
  };
};

/** How a photograph is developed: the curve its light is mapped to the screen's by, as Three's tone mappings name them, and how much it is exposed, the light times this before it is mapped; whether it is smoothed, how many paths through every pixel it follows before it is done, if any number, the lens it is taken through, if not a pinhole, how what is brighter than white glows, if it does, as a viewport's bloom, its white balance, a matrix turning each linear colour before it is mapped, as a viewport's, and the look it is graded with within AgX, if any, as a viewport's, which then maps it by AgX whatever its tone mapping says. */
export interface Developing {
  readonly toneMapping: Three.ToneMapping;
  readonly exposure: number;
  readonly denoised: boolean;
  readonly samples: Option.Option<number>;
  readonly lens: Option.Option<Lens>;
  readonly bloom: Option.Option<Viewport.Bloom>;
  readonly balance: Three.Matrix3;
  readonly look: Option.Option<Look.Look>;
}

/** A lens a photograph is taken through, rather than a pinhole: open as wide as its focal length, as the camera's own, over `fNumber`, and sharp only `focus` away along where the camera looks, as `focus` works it out for the camera as it is when the photograph starts, so what is nearer or farther blurs as a camera's does. */
export interface Lens {
  readonly fNumber: number;
  readonly focus: (camera: Three.PerspectiveCamera) => number;
}

/** How far from its middle a lens on `camera` opens at `fNumber`, in metres, a scene's units: half its focal length, in millimetres as Three keeps it, over the f-number. */
export const apertureOf = (camera: Three.PerspectiveCamera, fNumber: number) =>
  camera.getFocalLength() / fNumber / 2 / 1000;

/** How a photograph is told to be developed: as `Developing` says, every part of it unless told otherwise, its paths through every pixel as many as `samples`, if told, after which it is done, through `lens`, if told, else through a pinhole, sharp all through. */
export type Told = Partial<Omit<Developing, 'samples' | 'lens' | 'bloom' | 'balance' | 'look'>> & {
  readonly samples?: number;
  readonly lens?: Lens;
  readonly bloom?: Viewport.Bloom;
};

/** How a photograph is developed, as `told`, the rest as `renderer` puts out its frames, its white balanced as `balance` balances it now, none unless given, and graded by `look`, none unless given: so a photograph told nothing looks as the viewport does, and one told a curve keeps highlights the viewport clips. */
export const developingOf = (
  renderer: { readonly toneMapping: Three.ToneMapping; readonly toneMappingExposure: number },
  told: Told,
  balance: Three.Matrix3 = new Three.Matrix3(),
  look: Option.Option<Look.Look> = Option.none(),
): Developing => ({
  toneMapping: told.toneMapping ?? renderer.toneMapping,
  exposure: told.exposure ?? renderer.toneMappingExposure,
  denoised: told.denoised ?? false,
  samples: Option.fromNullishOr(told.samples),
  lens: Option.fromNullishOr(told.lens),
  bloom: Option.fromNullishOr(told.bloom),
  balance: balance.clone(),
  look,
});

/** Whether a photograph developed denoised is smoothed after its `pass`th pass: after a power of two of them, and after its last, if it has one, so it changes ever less often as it grows finer, and not at all once it is done. */
export const smoothsAfter = (pass: number, samples: Option.Option<number>): boolean =>
  (pass > 0 && (pass & (pass - 1)) === 0) || Option.contains(samples, pass);

/** How many numbers each picture's placing takes: the two rows of what moves a place in the picture to where its photograph samples it, four numbers each, the fourth nothing. */
export const PLACING = 8;

/** The most pixels across, and down, a picture is laid in a photograph's pictures: four times as many as the most a model is usually painted with, and well within what a graphics device holds. */
export const MOST_PICTURE = 4096;

/** How many pixels across, and down, every one of `pictures` is laid in a photograph's pictures, all alike, as layers of one texture are: as many as the largest of them has, so none is drawn smaller than it was made, up to `MOST_PICTURE`; one where there are none. */
export const sideOf = (pictures: ReadonlyArray<Three.Texture>): number =>
  pictures.reduce((most, picture) => {
    const width: unknown = Reflect.get(Object(picture.image), 'width');
    const height: unknown = Reflect.get(Object(picture.image), 'height');
    return Math.min(
      Math.max(
        most,
        typeof width === 'number' ? width : 1,
        typeof height === 'number' ? height : 1,
      ),
      MOST_PICTURE,
    );
  }, 1);

/**
 * Where a place in each of `pictures` lies in the layer the photograph lays it in, as Three samples it: moved by the picture's offset, repeat, and turn, and upside down where Three turns the picture so, the layer holding the picture top row first.
 */
export const placingsOf = (pictures: ReadonlyArray<Three.Texture>): Float32Array => {
  const placings = new Float32Array(Math.max(pictures.length, 1) * PLACING);
  pictures.forEach((picture, index) => {
    picture.updateMatrix();
    // Three keeps its matrices by columns.
    const e = picture.matrix.elements;
    const across = [e[0] ?? 0, e[3] ?? 0, e[6] ?? 0];
    const down = [e[1] ?? 0, e[4] ?? 0, e[7] ?? 0];
    const upright = picture.flipY ? [-(down[0] ?? 0), -(down[1] ?? 0), 1 - (down[2] ?? 0)] : down;
    placings.set([...across, 0, ...upright, 0], index * PLACING);
  });
  return placings;
};

/** Whether `image` is something a canvas can draw. */
const isDrawable = (image: unknown): image is CanvasImageSource =>
  (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) ||
  (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) ||
  (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) ||
  (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas);

/** What of `image` a canvas can draw: itself, if it is a picture a canvas draws, or its bytes, four a texel, as a data texture holds them, drawn onto a canvas of its own. */
const drawableOf = (image: unknown): CanvasImageSource | undefined => {
  if (isDrawable(image)) {
    return image;
  }
  const data: unknown = Reflect.get(Object(image), 'data');
  const width: unknown = Reflect.get(Object(image), 'width');
  const height: unknown = Reflect.get(Object(image), 'height');
  if (
    !(data instanceof Uint8Array) ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    data.length !== width * height * 4
  ) {
    return undefined;
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (context === null) {
    return undefined;
  }
  context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return canvas;
};

/** `pictures` laid as the layers of one texture, read in `colourSpace`, each drawn to the same size, as `sideOf` sizes them, data textures of four bytes a texel too, white where a picture holds nothing a canvas can draw, so what it paints is left as it is; one white layer where there are none. */
const layersOf = (
  pictures: ReadonlyArray<Three.Texture>,
  colourSpace: Three.ColorSpace,
): Three.DataArrayTexture => {
  const count = Math.max(pictures.length, 1);
  const side = sideOf(pictures);
  const pixels = new Uint8Array(side * side * 4 * count).fill(255);
  const canvas = new OffscreenCanvas(side, side);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  pictures.forEach((picture, index) => {
    const image = drawableOf(picture.image);
    if (context === null || image === undefined) {
      return;
    }
    context.clearRect(0, 0, side, side);
    context.drawImage(image, 0, 0, side, side);
    pixels.set(context.getImageData(0, 0, side, side).data, index * side * side * 4);
  });
  const layers = new Three.DataArrayTexture(pixels, side, side, count);
  layers.colorSpace = colourSpace;
  layers.wrapS = Three.RepeatWrapping;
  layers.wrapT = Three.RepeatWrapping;
  layers.magFilter = Three.LinearFilter;
  layers.minFilter = Three.LinearFilter;
  layers.generateMipmaps = false;
  layers.needsUpdate = true;
  return layers;
};

/** A number from a number, mixed as PCG mixes it: a stream of them, one from the last, as random as the graphics device has. */
const mixed = (value: Three.Node<'uint'>) => {
  const state = value.mul(747796405).add(2891336453);
  const word = state.shiftRight(state.shiftRight(28).add(4)).bitXor(state).mul(277803737);
  return word.shiftRight(22).bitXor(word);
};

/** Each scene's shapes gathered for rays, kept while the scene is: what does not change from one photograph to the next, such as a pitch and its grass, is laid out once, and only what moved is laid out anew. */
const gatherings = new WeakMap<Three.Scene, TracedScene.Gathering>();

/** The gathering of `scene` for a photograph, her hair too, every strand where it is drawn now; what is see-through, such as her corneas, clear, and her eyelashes, blended; and what bones and morphs bend laid at rest, posed by the device as it is bent now, so the photograph is taken at once: kept from the photographs before. */
const gatheringOf = (scene: Three.Scene): TracedScene.Gathering => {
  const known = gatherings.get(scene);
  if (known !== undefined) {
    return known;
  }
  const made = TracedScene.gathering({
    strands: true,
    posing: 'OnDevice',
    seeThrough: true,
  });
  gatherings.set(scene, made);
  return made;
};

/**
 * A photograph of what `viewport` shows now, path traced: its scene gathered for rays and its lights taken as they are now, and nothing followed yet, developed as `told`, the rest as the viewport's renderer puts out its frames, its white balanced and graded as the viewport's are now. Let go of with the scope.
 */
export const take = (
  viewport: {
    readonly renderer: Three.WebGPURenderer;
    readonly scene: Three.Scene;
    readonly camera: Three.PerspectiveCamera;
    readonly balance: Three.Matrix3;
    readonly look: Option.Option<Look.Look>;
    readonly render: Effect.Effect<void>;
  },
  told: Told = {},
): Effect.Effect<Photo, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { renderer, scene, camera } = viewport;
    const developing = developingOf(renderer, told, viewport.balance, viewport.look);
    const device = SceneTracer.onDevice();
    const flat = gatheringOf(scene).gather(scene, camera);
    device.write(flat);
    Poser.make(renderer, device).pose(flat);
    const lighting = PathTracer.lightingOf(scene);
    // Pictures of colours, kept as the colours they show; and finishes, how rough and how metal, kept as the numbers they hold.
    const layers = layersOf(flat.pictures, Three.SRGBColorSpace);
    const finishLayers = layersOf(flat.finishes, Three.NoColorSpace);
    // Where places lie in each, the pictures' first and the finishes' after them, in one buffer: a shader may read only so many.
    const everyPicture = [...flat.pictures, ...flat.finishes];
    const placings = storage(
      new Three.StorageBufferAttribute(placingsOf(everyPicture), 4),
      'vec4',
      Math.max(everyPicture.length, 1) * (PLACING / 4),
    ).toReadOnly();
    const sheenAlbedos = SheenTracer.albedosOf();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        layers.dispose();
        finishLayers.dispose();
        sheenAlbedos.dispose();
      }),
    );

    const size = renderer.getDrawingBufferSize(new Three.Vector2());
    const width = Math.max(Math.floor(size.x), 1);
    const height = Math.max(Math.floor(size.y), 1);
    // Every pixel's light added up and how many paths, and, after them all, what the last batch wrote last.
    const count = width * height;
    const sums = new Three.StorageBufferAttribute(new Float32Array((count + 1) * 4), 4);
    const summing = storage(sums, 'vec4', count + 1);
    const reading = storage(sums, 'vec4', count + 1).toReadOnly();
    const guides = new Three.StorageBufferAttribute(new Uint32Array(count * Denoiser.GUIDES), 4);
    const guiding = storage(guides, 'uvec4', count);

    camera.updateMatrixWorld();
    const cameraWorld = uniform(camera.matrixWorld.clone());
    const projectionInverse = uniform(unshiftedInverse(camera));
    const frame = uniform(0, 'uint');
    const firstPixel = uniform(0, 'uint');
    // How far from its middle the lens opens, nothing for a pinhole, and how far along where the camera looks it is sharp.
    const aperture = uniform(0);
    const focus = uniform(1);
    // What lights it, as uniforms rather than numbers written into its paths, so its paths are made ready once for every photograph, whatever lights it.
    const up = uniform(new Three.Vector3(...lighting.up));
    const down = uniform(new Three.Vector3(...lighting.down));
    const aroundIntensity = uniform(scene.environmentIntensity);
    // What the scene's environment shows the way a path leaves it, as `PathTracer.skyAt` reads it.
    const environment = scene.environment;
    const shownAround = (way: Three.Node<'vec3'>): Three.Node<'vec3'> =>
      Option.isSome(lighting.environment) && environment instanceof Three.Texture
        ? texture(environment, equirectUV(way)).level(int(0)).xyz.mul(aroundIntensity)
        : vec3(0);
    const suns = Array.from({ length: SUNS }, (_, index) => {
      const sun = lighting.suns[index];
      return {
        toward: uniform(new Three.Vector3(...(sun?.toward ?? [0, 1, 0]))),
        irradiance: uniform(new Three.Vector3(...(sun?.irradiance ?? [0, 0, 0]))),
      };
    });

    // How large it is, as uniforms, so its paths are made ready once for every photograph of a canvas so large.
    const wide = uniform(width, 'uint');
    const wideness = uniform(width);
    const highness = uniform(height);
    const pixels = uniform(count, 'uint');
    const pictureCount = uniform(flat.pictures.length, 'int');
    const follow = Fn(() => {
      const pixel = instanceIndex.add(firstPixel);
      const x = pixel.mod(wide);
      const y = pixel.div(wide);
      const seed = mixed(pixel.add(frame.mul(9781)).add(1)).toVar();
      // A stream of numbers as PCG draws them: the state stepped on as a linear congruential generator steps it, and each number its state permuted, never fed back into it, so no number is a fixed function of the one before. Each kept as it is drawn: the state is one variable, which a number read later would read as it is by then.
      const next = () => {
        seed.assign(seed.mul(uint(747796405)).add(uint(2891336453)));
        const word = seed
          .shiftRight(seed.shiftRight(uint(28)).add(uint(4)))
          .bitXor(seed)
          .mul(uint(277803737))
          .toVar();
        return float(word.shiftRight(uint(22)).bitXor(word))
          .div(4294967296)
          .toVar();
      };
      /** Where `uv` lies in the picture placed `at` among them all, as `placingsOf` placed it. */
      const placedAt = (at: Three.Node<'int'>, uv: Three.Node<'vec2'>) => {
        const place = vec3(uv, float(1));
        return vec2(
          dot(placings.element(at.mul(PLACING / 4)).xyz, place),
          dot(placings.element(at.mul(PLACING / 4).add(1)).xyz, place),
        );
      };
      // What pictures cut away, as alpha does: how opaque the picture painting what a ray meets is there, a whole where none paints it, and a chance drawn from the pixel's stream for what is blended.
      const cutting: SceneTracer.Cutting = {
        alphaAt: (placed, uv) => {
          const painting = device.placed.node.element(placed.mul(TracedScene.PLACED / 4).add(6));
          const layer = int(painting.y);
          return select(
            painting.x.greaterThan(0.5),
            texture(layers, placedAt(layer, uv)).depth(layer).level(int(0)).w,
            float(1),
          );
        },
        chance: next,
      };
      // Through a point of the pixel chosen anew each time, so its edges are averaged too.
      const sideways = float(x).add(next()).div(wideness).mul(2).sub(1);
      const upward = float(1).sub(float(y).add(next()).div(highness).mul(2));
      const seen = projectionInverse.mul(vec4(sideways, upward, 1, 1));
      const from = cameraWorld.mul(vec4(0, 0, 0, 1)).xyz.toVar();
      const way = normalize(cameraWorld.mul(vec4(seen.xyz.div(seen.w), 0)).xyz).toVar();
      // Through a point of the lens chosen anew each time, toward where the way through its middle is sharp: what lies nearer or farther blurs.
      const ahead = normalize(cameraWorld.mul(vec4(0, 0, -1, 0)).xyz);
      const sharp = from.add(way.mul(focus.div(max(dot(way, ahead), 1e-6)))).toVar();
      const lensTurn = next().mul(2 * Math.PI);
      const lensOut = sqrt(next()).mul(aperture);
      from.addAssign(
        cameraWorld.mul(vec4(cos(lensTurn).mul(lensOut), sin(lensTurn).mul(lensOut), 0, 0)).xyz,
      );
      way.assign(normalize(sharp.sub(from)));
      const light = vec3(0).toVar();
      const carried = vec3(1).toVar();
      // What the camera first met: its colour, which way it faces, and how far it lies, nothing where it met nothing.
      const firstColour = vec3(1).toVar();
      const firstFacing = vec3(0, 0, 1).toVar();
      const firstLying = float(0).toVar();
      // Whether it has met a surface not clear on a way gone straight through all that is, whether its way is straight so far, and how far it has gone.
      const found = float(0).toVar();
      const straight = float(1).toVar();
      const travelled = float(0).toVar();
      Loop(BOUNCES, ({ i }) => {
        // Each sun seen this bounce from a point of its disc chosen anew, as `PathTracer.towardSun` chooses it.
        const litBy = suns.map((sun) => {
          const cosine = float(1).sub(next().mul(1 - Math.cos(PathTracer.SUN_RADIUS)));
          const sine = sqrt(max(float(1).sub(cosine.mul(cosine)), 0));
          const turn = next().mul(2 * Math.PI);
          const helper = select(sun.toward.x.abs().greaterThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
          const first = normalize(cross(helper, sun.toward));
          const second = cross(sun.toward, first);
          return {
            toward: normalize(
              first
                .mul(sine.mul(cos(turn)))
                .add(second.mul(sine.mul(sin(turn))))
                .add(sun.toward.mul(cosine)),
            ).toVar(),
            irradiance: sun.irradiance,
          };
        });
        const {
          met,
          normal,
          uv,
          along,
          across,
          down: downward,
        } = SceneTracer.traceFacing(device, from, way, float(FAR), TracedScene.NEAREST, cutting);
        const placed = int(met.y).toVar();
        If(placed.lessThan(0), () => {
          light.addAssign(
            carried.mul(mix(down, up, way.y.mul(0.5).add(0.5)).add(shownAround(way))),
          );
          Break();
        });
        const base = placed.mul(TracedScene.PLACED / 4);
        const painting = device.placed.node.element(base.add(6)).toVar();
        // Its colour, times its picture's where a picture paints a surface; hair keeps how much light it takes in there instead.
        const finish = device.placed.node.element(base.add(5)).toVar();
        // A shining surface 0, hair 1, something matte 2, skin 3, or clear 4.
        const shining = finish.x.lessThan(0.5);
        const skin = finish.x.greaterThan(2.5).and(finish.x.lessThan(3.5));
        const clear = finish.x.greaterThan(3.5);
        // Skin and what is clear shine as a surface not metal does, and let in or through the rest.
        const shinesAndLets = skin.or(clear);
        const surface = finish.x.sub(1).abs().greaterThan(0.5);
        /** Where the uv met lies in the picture placed `at` among them all. */
        const placedIn = (at: Three.Node<'int'>) => placedAt(at, uv);
        const layer = int(painting.y);
        const painted = texture(layers, placedIn(layer)).depth(layer).level(int(0)).xyz;
        // How rough and how metal a surface is, times its finish's green and blue where a finish paints them.
        const finishLayer = int(painting.w);
        const finished = texture(finishLayers, placedIn(finishLayer.add(pictureCount)))
          .depth(finishLayer)
          .level(int(0));
        // Which way a surface faces where a relief tilts it, as Three's normal map does: across and down its picture, and out of it.
        const relief = device.placed.node.element(base.add(7)).toVar();
        const reliefLayer = int(relief.y);
        const tilt = texture(finishLayers, placedIn(reliefLayer.add(pictureCount)))
          .depth(reliefLayer)
          .level(int(0))
          .xyz.mul(2)
          .sub(1);
        const tilted = vec3(tilt.xy.mul(relief.zw), tilt.z);
        const acrossFlat = normalize(across.sub(normal.mul(dot(normal, across))));
        const downFlat = normalize(downward.sub(normal.mul(dot(normal, downward))));
        const reliefNormal = normalize(
          acrossFlat.mul(tilted.x).add(downFlat.mul(tilted.y)).add(normal.mul(tilted.z)),
        ).toVar();
        // Never tilted away from where it is seen from, which no surface seen could face.
        const shadingNormal = select(
          relief.x
            .greaterThan(0.5)
            .and(dot(across, across).greaterThan(0.5))
            .and(dot(reliefNormal, way).lessThan(0)),
          reliefNormal,
          normal,
        );
        const roughBy = select(painting.z.mod(2).greaterThan(0.5), finished.y, float(1));
        const metalBy = select(painting.z.greaterThan(1.5), finished.z, float(1));
        const colour = device.placed.node
          .element(base.add(3))
          .xyz.mul(select(surface.and(painting.x.greaterThan(0.5)), painted, vec3(1)))
          .toVar();
        // The light it gives off, times its picture's where a picture paints it, as Three's emissive map does.
        const glowing = device.placed.node.element(base.add(8)).toVar();
        // The sheen over it, its colour and how rough, as `Sheen` has it: no colour where it has none.
        const sheen = device.placed.node.element(base.add(9)).toVar();
        // The clear coat over that, how much and how rough, as `Clearcoat` has it: none where it has none.
        const coat = device.placed.node.element(base.add(10)).toVar();
        // A sheen tinted as the surface is painted: its colour a share of the surface's own here.
        const sheenColour = select(
          coat.z.greaterThan(0.5),
          sheen.xyz.mul(colour),
          sheen.xyz,
        ).toVar();
        const glowLayer = int(glowing.y);
        const glowPainted = texture(layers, placedIn(glowLayer)).depth(glowLayer).level(int(0)).xyz;
        const glow = device.placed.node
          .element(base.add(4))
          .xyz.mul(select(glowing.x.greaterThan(0.5), glowPainted, vec3(1)));
        light.addAssign(carried.mul(glow));
        const point = from.add(way.mul(met.x)).toVar();
        travelled.addAssign(met.x);
        // For a denoiser, what the camera first met: through what is clear, such as a cornea, what lies behind it, as the way goes straight through it, so an iris keeps its colour; what is clear itself only where the way turned off it.
        If(found.lessThan(0.5).and(straight.greaterThan(0.5)), () => {
          firstColour.assign(colour);
          firstFacing.assign(select(surface, shadingNormal, normal));
          firstLying.assign(travelled);
          If(clear.not(), () => {
            found.assign(1);
          });
        });
        If(surface.not().and(dot(along, along).greaterThan(0.5)), () => {
          // Hair, as `HairScattering` scatters light: in the strand's own frame, along it, across it, and toward where it is seen from.
          const material = device.placed.node.element(base.add(5));
          const taking = device.placed.node.element(base.add(6));
          const seenWorld = way.negate();
          const acrossRaw = seenWorld.sub(along.mul(dot(seenWorld, along)));
          const toward = select(
            dot(acrossRaw, acrossRaw).greaterThan(1e-12),
            normalize(acrossRaw),
            normal,
          ).toVar();
          const side = cross(toward, along).toVar();
          const local = (world: Three.Node<'vec3'>) =>
            vec3(dot(world, along), dot(world, side), dot(world, toward));
          const shape = vec4(clamp(dot(normal, side), -1, 1), material.w, material.y, material.z);
          const seenHere = local(seenWorld).toVar();
          for (const sun of litBy) {
            // Light goes through a strand: it is lit from wherever a sun is not hidden.
            const hidden = SceneTracer.trace(
              device,
              point,
              sun.toward,
              float(FAR),
              'Opaque',
              TracedScene.NEAREST,
              cutting,
            );
            If(hidden.y.lessThan(0), () => {
              light.addAssign(
                carried
                  .mul(HairTracer.scattered(seenHere, local(sun.toward), shape, taking))
                  .mul(sun.irradiance),
              );
            });
          }
          const chosenHere = HairTracer.chosen(
            seenHere,
            vec4(next(), next(), next(), next()),
            shape,
            taking,
          ).toVar();
          const likely = HairTracer.likelihood(seenHere, chosenHere, shape, taking);
          carried.mulAssign(
            select(
              likely.greaterThan(0),
              HairTracer.scattered(seenHere, chosenHere, shape, taking).div(likely),
              vec3(0),
            ),
          );
          // On from where it met the strand, through it or away from it.
          from.assign(point);
          way.assign(
            normalize(
              along.mul(chosenHere.x).add(side.mul(chosenHere.y)).add(toward.mul(chosenHere.z)),
            ),
          );
        }).Else(() => {
          const facing = shadingNormal.toVar();
          const at = point.add(normal.mul(AWAY)).toVar();
          // The surface's own frame: two ways square to the way it faces, and that way.
          const helper = select(facing.x.abs().greaterThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
          const first = normalize(cross(helper, facing)).toVar();
          const second = cross(facing, first).toVar();
          const local = (world: Three.Node<'vec3'>) =>
            vec3(dot(world, first), dot(world, second), dot(world, facing));
          const seenHere = local(way.negate()).toVar();
          // Skin shines as a surface not metal does, its colour under its shine.
          const rough = vec2(
            finish.y.mul(roughBy),
            select(shinesAndLets, float(0), finish.z.mul(metalBy)),
          ).toVar();
          const shineColour = select(shinesAndLets, vec3(0), colour).toVar();
          // A clear coat over a surface or something matte, as `Clearcoat` has it: its shine, as a surface not metal with no matte part shines, and how much of the light it reflects where it is seen, by which what is under it is dimmed.
          const coating = select(shinesAndLets, float(0), coat.x).toVar();
          const coatFinish = vec2(coat.y, float(0));
          const coatReflects = float(0.04)
            .add(float(0.96).mul(pow(float(1).sub(clamp(seenHere.z, 0, 1)), 5)))
            .toVar();
          for (const sun of litBy) {
            const lit = dot(facing, sun.toward).toVar();
            If(lit.greaterThan(0), () => {
              // In a photograph whatever stands between a surface and a sun shades it, whether or not a game asked it to cast a shadow, but for what is clear, which lets the sun through.
              const hidden = SceneTracer.trace(
                device,
                at,
                sun.toward,
                float(FAR),
                'Opaque',
                TracedScene.NEAREST,
                cutting,
              );
              If(hidden.y.lessThan(0), () => {
                // A shining surface as `SurfaceScattering` has it, skin's shine alike; something matte as Lambert has it.
                const sent = SheenTracer.layered(
                  select(
                    shining.or(shinesAndLets),
                    SurfaceTracer.scattered(seenHere, local(sun.toward), shineColour, rough),
                    colour.mul(lit).div(PI),
                  ),
                  sheenColour,
                  sheen.w,
                  seenHere,
                  local(sun.toward),
                  sheenAlbedos,
                );
                const coated = sent
                  .mul(float(1).sub(coating.mul(coatReflects)))
                  .add(
                    SurfaceTracer.scattered(seenHere, local(sun.toward), vec3(0), coatFinish).mul(
                      coating,
                    ),
                  );
                light.addAssign(carried.mul(coated).mul(sun.irradiance));
              });
            });
          }
          from.assign(at);
          // Off its coat, as often as the coat reflects where it is seen, so what is under it, followed the rest of the time, carries what it would bare.
          const offCoat = next().lessThan(coating.mul(coatReflects)).toVar();
          // Skin shines back or lets in, each as likely as the other, each carrying twice as much for it; what is clear shines back as often as its shine sends back where it is seen, and lets through the rest of the time.
          const clearReflects = float(0.04)
            .add(float(0.96).mul(pow(float(1).sub(clamp(seenHere.z, 0, 1)), 5)))
            .toVar();
          const shone = shining
            .or(skin.and(next().lessThan(0.5)))
            .or(clear.and(next().lessThan(clearReflects)))
            .toVar();
          If(offCoat, () => {
            const chosenHere = SurfaceTracer.chosen(
              seenHere,
              vec3(next(), next(), next()),
              vec3(0),
              coatFinish,
            ).toVar();
            const likely = SurfaceTracer.likelihood(seenHere, chosenHere, vec3(0), coatFinish);
            carried.mulAssign(
              select(
                likely.greaterThan(0),
                SurfaceTracer.scattered(seenHere, chosenHere, vec3(0), coatFinish)
                  .div(likely)
                  .div(coatReflects),
                vec3(0),
              ),
            );
            way.assign(
              normalize(
                first.mul(chosenHere.x).add(second.mul(chosenHere.y)).add(facing.mul(chosenHere.z)),
              ),
            );
          })
            .ElseIf(shone, () => {
              // Off what is clear, the way turns: what lies behind it is not what the camera first met.
              If(clear, () => {
                straight.assign(0);
              });
              const chosenHere = SurfaceTracer.chosen(
                seenHere,
                vec3(next(), next(), next()),
                shineColour,
                rough,
              ).toVar();
              const likely = SurfaceTracer.likelihood(seenHere, chosenHere, shineColour, rough);
              carried.mulAssign(
                select(
                  likely.greaterThan(0),
                  SheenTracer.layered(
                    SurfaceTracer.scattered(seenHere, chosenHere, shineColour, rough),
                    sheenColour,
                    sheen.w,
                    seenHere,
                    chosenHere,
                    sheenAlbedos,
                  )
                    .div(likely)
                    .mul(
                      select(skin, float(2), select(clear, float(1).div(clearReflects), float(1))),
                    ),
                  vec3(0),
                ),
              );
              way.assign(
                normalize(
                  first
                    .mul(chosenHere.x)
                    .add(second.mul(chosenHere.y))
                    .add(facing.mul(chosenHere.z)),
                ),
              );
            })
            .ElseIf(clear, () => {
              // Through it, as much as its shine does not send back over how likely it was let through, which is as much: tinted by its colour, on the way it came, as through a thin pane.
              carried.mulAssign(colour);
              from.assign(point.sub(normal.mul(AWAY)));
            })
            .ElseIf(skin, () => {
              // In through the surface, as much as its shine does not send back, and walked under it as `Subsurface` walks it, as far as the skin says each colour goes.
              const medium = SubsurfaceTracer.mediumOf(colour, vec3(finish.z, finish.w, glowing.z));
              const facingSeen = clamp(seenHere.z, 0, 1);
              const shine = float(0.04).add(float(0.96).mul(pow(float(1).sub(facingSeen), 5)));
              // What the walk carries, as `PathTracer` keeps it, apart from what the path carried before it.
              const walked = vec3(float(2).mul(float(1).sub(shine))).toVar();
              const inside = point.sub(normal.mul(AWAY)).toVar();
              const angle = next().mul(2 * Math.PI);
              const rise = next();
              const out = sqrt(float(1).sub(rise));
              // In about the surface as it is, not as a relief tilts it, as `PathTracer` lets it in.
              const inHelper = select(
                normal.x.abs().greaterThan(0.9),
                vec3(0, 1, 0),
                vec3(1, 0, 0),
              );
              const inFirst = normalize(cross(inHelper, normal));
              const inSecond = cross(normal, inFirst);
              const walking = normalize(
                inFirst
                  .mul(cos(angle).mul(out))
                  .add(inSecond.mul(sin(angle).mul(out)))
                  .sub(normal.mul(sqrt(rise))),
              ).toVar();
              const left = float(0).toVar();
              const lastAlong = float(0).toVar();
              Loop(Subsurface.STEPS, () => {
                const along = SubsurfaceTracer.distanceOf(medium, walked, next(), next()).toVar();
                const met = SceneTracer.trace(
                  device,
                  inside,
                  walking,
                  along,
                  'Anything',
                  Subsurface.NEAREST,
                ).toVar();
                If(met.y.greaterThanEqual(0), () => {
                  walked.mulAssign(SubsurfaceTracer.leaving(medium, walked, met.x));
                  lastAlong.assign(met.x);
                  left.assign(1);
                  Break();
                });
                inside.addAssign(walking.mul(along));
                walked.mulAssign(SubsurfaceTracer.scatteredAt(medium, walked, along));
                walking.assign(SubsurfaceTracer.anyWay(next(), next()));
              });
              carried.mulAssign(walked);
              If(left.lessThan(0.5), () => {
                // Given up under the skin: nothing comes of it.
                carried.assign(vec3(0));
              }).Else(() => {
                // Out through the surface it met, which faces back in, where the walk came from; lit there by each sun it sees, as a matte surface lets light out.
                const exit = SceneTracer.traceFacing(
                  device,
                  inside,
                  walking,
                  lastAlong.add(AWAY),
                  Subsurface.NEAREST,
                );
                const outward = exit.normal.negate().toVar();
                const leftAt = inside.add(walking.mul(lastAlong)).add(outward.mul(AWAY)).toVar();
                for (const sun of litBy) {
                  const lit = dot(outward, sun.toward).toVar();
                  If(lit.greaterThan(0), () => {
                    const hidden = SceneTracer.trace(
                      device,
                      leftAt,
                      sun.toward,
                      float(FAR),
                      'Opaque',
                      TracedScene.NEAREST,
                      cutting,
                    );
                    If(hidden.y.lessThan(0), () => {
                      light.addAssign(carried.mul(lit.div(PI)).mul(sun.irradiance));
                    });
                  });
                }
                const outHelper = select(
                  outward.x.abs().greaterThan(0.9),
                  vec3(0, 1, 0),
                  vec3(1, 0, 0),
                );
                const outFirst = normalize(cross(outHelper, outward));
                const outSecond = cross(outward, outFirst);
                const outAngle = next().mul(2 * Math.PI);
                const outRise = next();
                const outRound = sqrt(float(1).sub(outRise));
                from.assign(leftAt);
                way.assign(
                  normalize(
                    outFirst
                      .mul(cos(outAngle).mul(outRound))
                      .add(outSecond.mul(sin(outAngle).mul(outRound)))
                      .add(outward.mul(sqrt(outRise))),
                  ),
                );
              });
            })
            .Else(() => {
              // The next way as likely as its cosine to the surface, as a matte surface scatters light: its cosine and the chance of choosing it cancel, leaving its colour, and under a sheen, what the sheen makes of it.
              const angle = next().mul(2 * Math.PI);
              const rise = next();
              const out = sqrt(float(1).sub(rise));
              const chosenHere = vec3(cos(angle).mul(out), sin(angle).mul(out), sqrt(rise)).toVar();
              const likely = chosenHere.z.div(PI);
              carried.mulAssign(
                select(
                  likely.greaterThan(0),
                  SheenTracer.layered(
                    colour.mul(likely),
                    sheenColour,
                    sheen.w,
                    seenHere,
                    chosenHere,
                    sheenAlbedos,
                  ).div(likely),
                  colour,
                ),
              );
              way.assign(
                normalize(
                  first
                    .mul(chosenHere.x)
                    .add(second.mul(chosenHere.y))
                    .add(facing.mul(chosenHere.z)),
                ),
              );
            });
        });
        // From the fourth bounce a path fades as likely as it is dark, what remains of it carried on as much brighter, so no light is lost on average.
        If(int(i).greaterThanEqual(FADING), () => {
          const keep = clamp(max(carried.x, max(carried.y, carried.z)), 0, 1).toVar();
          If(next().greaterThanEqual(keep), () => {
            Break();
          });
          carried.divAssign(keep);
        });
      });
      const before = summing.element(pixel);
      // How many paths through the pixel, this one among them.
      const paths = select(frame.equal(0), float(1), before.w.add(1)).toVar();
      before.assign(select(frame.equal(0), vec4(light, 1), before.add(vec4(light, 1))));
      // For a denoiser: what the camera first met, and how bright the path came back, averaged with the paths before it.
      const guide = guiding.element(pixel);
      guide.assign(
        Denoiser.guided(
          guide,
          {
            colour: min(firstColour, vec3(1)),
            facing: firstFacing,
            lying: firstLying,
            bright: light.dot(vec3(0.2126, 0.7152, 0.0722)),
          },
          paths,
        ),
      );
      If(instanceIndex.equal(0), () => {
        summing.element(pixels).assign(vec4(float(frame.add(1))));
      });
    })().compute(count);
    const denoiser = Denoiser.make(renderer, { width, height, sums, guides });
    // Shown smoothed once a whole pass has been followed, if the photograph is developed so.
    const smoothed = uniform(0, 'uint');

    // The paths so far averaged, for each pixel of the canvas.
    const developed = new Three.MeshBasicNodeMaterial();
    const pixelAt = uint(screenUV.y.mul(height).floor())
      .mul(width)
      .add(uint(screenUV.x.mul(width).floor()));
    const sum = reading.element(pixelAt);
    const developedColour = select(
      smoothed.equal(1),
      denoiser.developed(pixelAt),
      sum.xyz.div(max(sum.w, 1)),
    );
    // Its white balanced as the viewport's was as it was taken, before its colours are mapped to the screen's.
    const balancedColour = uniform(developing.balance).mul(developedColour);
    // Graded by a look, its colours are mapped by AgX graded so, as exposed as it is developed, before they are put out as the screen's.
    const exposed = uniform(developing.exposure);
    const finished = (linear: Three.Node<'vec3'>) =>
      Option.match(developing.look, {
        onNone: () => linear,
        onSome: (graded) => Look.agxNode(linear, exposed, graded),
      });
    developed.colorNode = finished(balancedColour);
    const quad = new Three.QuadMesh(developed);
    yield* Effect.addFinalizer(() => Effect.sync(() => developed.dispose()));
    // Glowing about what is brighter than white, if told to, as a viewport's bloom glows: the photograph drawn into a picture first, and its glow added.
    const glowing = yield* Option.match(developing.bloom, {
      onNone: () => Effect.succeed(Option.none<Three.RenderPipeline>()),
      onSome: ({ strength, radius, threshold }) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const picture = rtt(balancedColour);
            const glow = bloomOf(picture, strength, radius, threshold);
            const pipeline = new Three.RenderPipeline(
              renderer,
              finished(new Three.ConvertNode<'vec3'>(picture.add(glow), 'vec3')),
            );
            return { picture, glow, pipeline };
          }),
          ({ picture, glow, pipeline }) =>
            Effect.sync(() => {
              pipeline.dispose();
              glow.dispose();
              picture.dispose();
            }),
        ).pipe(Effect.map(({ pipeline }) => Option.some(pipeline))),
    });

    // The batch to follow next, and whether the graphics device is still following the last.
    const total = count;
    // Which view it is developed from: started anew, every batch before it is let go of.
    /** How far `camera`'s lens opens and how far along where it looks it is sharp, as it is now: nothing and one through a pinhole. */
    const lensViewOf = (lensed: Three.PerspectiveCamera): ReadonlyArray<number> =>
      Option.match(developing.lens, {
        onNone: () => [0, 1],
        onSome: (lens) => [apertureOf(lensed, lens.fNumber), lens.focus(lensed)],
      });
    /** Opens the lens and sets where it is sharp, as `view` ends with them. */
    const aimLens = (view: ReadonlyArray<number>) => {
      const [opening = 0, sharpAt = 1] = view.slice(-2);
      aperture.value = opening;
      focus.value = Math.max(sharpAt, 1e-3);
    };
    const kept: {
      batches: Batches;
      following: boolean;
      smoothing: boolean;
      view: ReadonlyArray<number>;
      stillSince: number;
      started: number;
    } = {
      batches: batchesOf(width),
      following: false,
      smoothing: false,
      view: [...viewOf(camera), ...lensViewOf(camera)],
      stillSince: Number.NEGATIVE_INFINITY,
      started: 0,
    };
    aimLens(kept.view);
    /** Starts the photograph anew from where `camera` looks now, through its lens as `view` ends with it. */
    const lookAnew = (view: ReadonlyArray<number>) => {
      kept.view = view;
      aimLens(view);
      kept.stillSince = performance.now();
      kept.started += 1;
      kept.batches = batchesOf(width);
      kept.smoothing = false;
      smoothed.value = 0;
      cameraWorld.value.copy(camera.matrixWorld);
      projectionInverse.value.copy(unshiftedInverse(camera));
    };
    /** Follows the next batch, once the last is followed, and draws the photograph, once a whole pass is: whether it drew it. */
    const developOnce = Effect.sync(() => {
      // Smoothed after every whole pass, before the next batch follows.
      if (!kept.following && kept.smoothing) {
        kept.smoothing = false;
        denoiser.run();
        smoothed.value = 1;
      }
      // Done once it has followed as many passes as it was told to.
      const done = Option.exists(developing.samples, (samples) => kept.batches.pass >= samples);
      if (!kept.following && !done) {
        const { batches } = kept;
        frame.value = batches.pass;
        firstPixel.value = batches.first;
        kept.following = true;
        const started = performance.now();
        const view = kept.started;
        // The renderer is ready, so it computes at once and gives back no promise.
        void renderer.compute(follow, Math.min(batches.size, total - batches.first));
        void renderer.getArrayBufferAsync(sums, null, count * 16, 16).then(
          () => {
            // A batch of a view looked away from counts for nothing.
            if (view === kept.started) {
              kept.batches = batched(batches, {
                width,
                total,
                took: performance.now() - started,
              });
              kept.smoothing =
                developing.denoised &&
                kept.batches.pass > batches.pass &&
                smoothsAfter(kept.batches.pass, developing.samples);
            }
            kept.following = false;
          },
          () => {
            kept.following = false;
          },
        );
      }
      if (kept.batches.pass === 0) {
        return false;
      }
      // Put out as the photograph is developed, the renderer left as it puts out the viewport's frames.
      const { toneMapping, toneMappingExposure } = renderer;
      renderer.toneMapping = Option.isSome(developing.look)
        ? Three.NoToneMapping
        : developing.toneMapping;
      renderer.toneMappingExposure = developing.exposure;
      Option.match(glowing, {
        onNone: () => quad.render(renderer),
        onSome: (pipeline) => pipeline.render(),
      });
      renderer.toneMapping = toneMapping;
      renderer.toneMappingExposure = toneMappingExposure;
      return true;
    });
    return {
      develop: Effect.suspend(() => {
        camera.updateMatrixWorld();
        const view = [...viewOf(camera), ...lensViewOf(camera)];
        if (moved(kept.view, view)) {
          lookAnew(view);
        }
        // Moving, nothing is followed, and the viewport is drawn instead; until a whole pass is followed from where it settled, the canvas keeps what the viewport drew last, from there, and nothing else is drawn, so the graphics device follows paths alone and its batches grow as fast as they can.
        if (performance.now() - kept.stillSince < SETTLING) {
          return viewport.render;
        }
        return Effect.asVoid(developOnce);
      }),
      samples: Effect.sync(() => kept.batches.pass),
      prepared: Effect.promise(() => {
        frame.value = 0;
        firstPixel.value = 0;
        void renderer.compute(follow, 1);
        // Smoothed once too, so its smoothing is made ready as well.
        denoiser.run();
        return renderer.getArrayBufferAsync(sums, null, 0, 16);
      }),
    };
  });

/** Makes a photograph of what `viewport` shows ready before one is taken: its paths made ready to follow on the graphics device, and its scene gathered for rays, each kept for the photographs after it, so the first is shown as soon as the next ones are. Worth doing as the page settles, its scene whole: done meanwhile, nothing is drawn of it. */
export const warm = (viewport: Parameters<typeof take>[0]): Effect.Effect<void> =>
  Effect.scoped(Effect.flatMap(take(viewport), (photo) => photo.prepared));

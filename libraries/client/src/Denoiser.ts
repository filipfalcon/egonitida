import {
  Fn,
  If,
  abs,
  dot,
  exp,
  float,
  instanceIndex,
  int,
  max,
  min,
  mix,
  normalize,
  packHalf2x16,
  pow,
  select,
  sqrt,
  storage,
  uint,
  unpackHalf2x16,
  uvec2,
  uvec4,
  vec2,
  vec3,
} from 'three/tsl';
import * as Three from 'three/webgpu';
import * as Denoising from '#src/Denoising.ts';

/**
 * A photograph's noise smoothed away on the graphics device, as `Denoising.denoised` smooths it: from the paths a photograph has followed so far and what its camera first met in each pixel, the light alone prepared, then blurred five times over, each time twice as far apart, between two buffers in turn, at half precision, so a photograph as large as the screen keeps its memory. What it comes to is read where the photograph is drawn.
 */

/** What the camera first met in each pixel, as a photograph writes it, averaged over every path it followed through the pixel, as the light is, so a pixel a strand or an eyelash covers only in part is guided as much by it as its light is made of it: its colour, which way it faces, how far it lies, nothing where it met nothing, and its paths' brightness squared, so how far a pixel may stray is known; each at half precision, packed two to a number. Four whole numbers a pixel. */
export const GUIDES = 4;

/** What a path met first, for the guides: the colour of what the camera met, which way it faces, how far it lies, nothing where it met nothing, and how bright the path came back. */
export interface Met {
  readonly colour: Three.Node<'vec3'>;
  readonly facing: Three.Node<'vec3'>;
  readonly lying: Three.Node<'float'>;
  readonly bright: Three.Node<'float'>;
}

/** The most a guide at half precision holds. */
const MOST_HALF = 65504;

const brightness = (colour: Three.Node<'vec3'>) => colour.dot(vec3(0.2126, 0.7152, 0.0722));

// Packed and unpacked as their types are: Three's own types of them say less.
const halfPacked = (pair: Three.Node<'vec2'>) =>
  new Three.ConvertNode<'uint'>(packHalf2x16(pair), 'uint');
const halfUnpacked = (packed: Three.Node<'uint'>) =>
  new Three.ConvertNode<'vec2'>(unpackHalf2x16(packed), 'vec2');

/** The guides `packed` holds, as `guided` packs them. */
const unpacked = (packed: Three.Node<'uvec4'>) => {
  const first = halfUnpacked(packed.x);
  const second = halfUnpacked(packed.y);
  const third = halfUnpacked(packed.z);
  const fourth = halfUnpacked(packed.w);
  return {
    colour: vec3(first, second.x),
    lying: second.y,
    facing: vec3(third, fourth.x),
    squared: fourth.y,
  };
};

/** The guides `before` holds, averaged over `paths` paths, the last of them `met`: what it met taken in as one path of them all. */
export const guided = (
  before: Three.Node<'uvec4'>,
  met: Met,
  paths: Three.Node<'float'>,
): Three.Node<'uvec4'> => {
  // The first path takes nothing from before it, whatever a photograph before left there.
  const first = paths.lessThanEqual(1);
  const kept = unpacked(before);
  const share = float(1).div(max(paths, 1));
  const colour = select(first, met.colour, mix(kept.colour, met.colour, share)).toVar();
  const facing = select(first, met.facing, mix(kept.facing, met.facing, share)).toVar();
  const lying = min(select(first, met.lying, mix(kept.lying, met.lying, share)), MOST_HALF).toVar();
  const brightSquared = met.bright.mul(met.bright);
  const squared = min(
    select(first, brightSquared, mix(kept.squared, brightSquared, share)),
    MOST_HALF,
  ).toVar();
  return uvec4(
    halfPacked(colour.xy),
    halfPacked(vec2(colour.z, lying)),
    halfPacked(facing.xy),
    halfPacked(vec2(facing.z, squared)),
  );
};

/** Which way the guides `packed` face on average, of length one, or toward the camera where they face every way alike. */
const facingOf = (packed: Three.Node<'uvec4'>) => {
  const { facing } = unpacked(packed);
  return select(dot(facing, facing).greaterThan(1e-12), normalize(facing), vec3(0, 0, 1));
};

/** A denoiser for a photograph `width` by `height` pixels: `run` smooths what the photograph has followed so far, and `developed` is what it came to at a pixel. */
export interface Denoiser {
  readonly run: () => void;
  readonly developed: (pixel: Three.Node<'uint'>) => Three.Node<'vec3'>;
}

/** A denoiser over the sums `sums`, four numbers a pixel, its light added up and how many paths, and the guides `guides` of a photograph `width` by `height` pixels. */
export const make = (
  renderer: Three.WebGPURenderer,
  photograph: {
    readonly width: number;
    readonly height: number;
    readonly sums: Three.StorageBufferAttribute;
    readonly guides: Three.StorageBufferAttribute;
  },
): Denoiser => {
  const { width, height } = photograph;
  const count = width * height;
  const sums = storage(photograph.sums, 'vec4', count).toReadOnly();
  const guides = storage(photograph.guides, 'uvec4', count).toReadOnly();
  // The light alone and how far it may stray, at half precision, two whole numbers a pixel, in two buffers in turn.
  const buffers = [0, 1].map(() => new Three.StorageBufferAttribute(new Uint32Array(count * 2), 2));
  const reading = buffers.map((buffer) => storage(buffer, 'uvec2', count).toReadOnly());
  const writing = buffers.map((buffer) => storage(buffer, 'uvec2', count));

  const colourAt = (pixel: Three.Node<'uint'>) =>
    max(unpacked(guides.element(pixel)).colour, vec3(Denoising.LEAST));
  const depthAt = (pixel: Three.Node<'uint'>) => unpacked(guides.element(pixel)).lying;
  const meanAt = (pixel: Three.Node<'uint'>) => {
    const sum = sums.element(pixel);
    return sum.xyz.div(max(sum.w, 1));
  };

  // The light alone, the colour of what it fell on divided out, and how far its brightness may stray from the average.
  const prepare = Fn(() => {
    const pixel = instanceIndex;
    const sum = sums.element(pixel);
    const paths = max(sum.w, 1);
    const mean = sum.xyz.div(paths).toVar();
    const squared = unpacked(guides.element(pixel)).squared;
    const variance = max(squared.sub(brightness(mean).mul(brightness(mean))), 0).div(paths);
    const colour = colourAt(pixel);
    const shade = brightness(colour);
    const light = mean.div(colour);
    writing[0]
      ?.element(pixel)
      .assign(
        uvec2(halfPacked(light.xy), halfPacked(vec2(light.z, variance.div(shade.mul(shade))))),
      );
  })().compute(count);

  /** One blur, `step` pixels apart, from the buffer `from` into the other. */
  const blur = (step: number, from: number) =>
    Fn(() => {
      const pixel = instanceIndex;
      const into = writing[1 - from];
      const source = reading[from];
      if (into === undefined || source === undefined) {
        return;
      }
      const lightAt = (at: Three.Node<'uint'>) => {
        const packed = source.element(at);
        const first = halfUnpacked(packed.x);
        const second = halfUnpacked(packed.y);
        return { light: vec3(first, second.x), straying: second.y };
      };
      const here = lightAt(pixel);
      const lying = depthAt(pixel).toVar();
      const facing = facingOf(guides.element(pixel)).toVar();
      const bright = brightness(here.light).toVar();
      const x = int(pixel.mod(width));
      const y = int(pixel.div(width));
      // How far it may stray, smoothed over the pixels about it that met something, as `Denoising.PREFILTER` weighs them.
      const around = float(0).toVar();
      const weighed = float(0).toVar();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const qx = x.add(dx);
          const qy = y.add(dy);
          If(
            qx
              .greaterThanEqual(0)
              .and(qy.greaterThanEqual(0))
              .and(qx.lessThan(width))
              .and(qy.lessThan(height)),
            () => {
              const other = uint(qy.mul(width).add(qx));
              If(depthAt(other).greaterThan(0), () => {
                const weight =
                  (Denoising.PREFILTER[dx + 1] ?? 0) * (Denoising.PREFILTER[dy + 1] ?? 0);
                around.addAssign(lightAt(other).straying.mul(weight));
                weighed.addAssign(weight);
              });
            },
          );
        }
      }
      const deviation = sqrt(max(around.div(max(weighed, 1e-12)), 0)).toVar();
      const total = float(0).toVar();
      const strayed = float(0).toVar();
      const sum = vec3(0).toVar();
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const qx = x.add(dx * step);
          const qy = y.add(dy * step);
          If(
            qx
              .greaterThanEqual(0)
              .and(qy.greaterThanEqual(0))
              .and(qx.lessThan(width))
              .and(qy.lessThan(height)),
            () => {
              const other = uint(qy.mul(width).add(qx));
              const otherLying = depthAt(other);
              If(otherLying.greaterThan(0), () => {
                const there = lightAt(other);
                const alike = max(facing.dot(facingOf(guides.element(other))), 0);
                const weight = float(
                  (Denoising.KERNEL[dx + 2] ?? 0) * (Denoising.KERNEL[dy + 2] ?? 0),
                )
                  .mul(pow(alike, Denoising.FACING))
                  .mul(
                    exp(
                      abs(lying.sub(otherLying))
                        .negate()
                        .div(lying.mul(Denoising.LYING * Math.hypot(dx, dy) * step).add(1e-6)),
                    ),
                  )
                  .mul(
                    exp(
                      abs(bright.sub(brightness(there.light)))
                        .negate()
                        .div(deviation.mul(Denoising.BRIGHTNESS).add(1e-6)),
                    ),
                  )
                  .toVar();
                total.addAssign(weight);
                strayed.addAssign(weight.mul(weight).mul(there.straying));
                sum.addAssign(there.light.mul(weight));
              });
            },
          );
        }
      }
      const smooth = select(lying.greaterThan(0), sum.div(max(total, 1e-12)), here.light);
      const straying = select(
        lying.greaterThan(0),
        strayed.div(max(total.mul(total), 1e-24)),
        here.straying,
      );
      into
        .element(pixel)
        .assign(uvec2(halfPacked(smooth.xy), halfPacked(vec2(smooth.z, straying))));
    })().compute(count);

  const blurs = Array.from({ length: Denoising.ITERATIONS }, (_, iteration) =>
    blur(1 << iteration, iteration % 2),
  );
  // After an odd number of blurs, the last is in the second buffer.
  const last = reading[Denoising.ITERATIONS % 2];

  return {
    run: () => {
      // The renderer is ready, so it computes at once and gives back no promise.
      void renderer.compute([prepare, ...blurs]);
    },
    developed: (pixel) => {
      const packed = last?.element(pixel);
      const smooth =
        packed === undefined
          ? meanAt(pixel)
          : vec3(halfUnpacked(packed.x), halfUnpacked(packed.y).x);
      return select(depthAt(pixel).greaterThan(0), smooth.mul(colourAt(pixel)), meanAt(pixel));
    },
  };
};

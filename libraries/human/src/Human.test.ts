import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from '@effect/vitest';
import { Shape } from '@egonitida/core';
import { Bones, Clips, Joints, Strands, Touches } from '@egonitida/vite-plugin';
import { Option, Result, Schema } from 'effect';
import * as Human from '#src/Human';

/**
 * The human's files as `blender/export.py` writes them, read by the engine's own readers, as a project reads them: its bones, joints, touch points, hair as strands and clips, and every name this package gives. The files are built or fetched, never committed, so files not there are passed over; `HUMAN_MODELS` names another folder that holds them.
 */

/** Where the files are. */
const FOLDER = pathToFileURL(
  `${process.env['HUMAN_MODELS'] ?? new URL('../models', import.meta.url).pathname}/`,
);

/** The file `name`, if it is there. */
const built = (name: string) => {
  const file = new URL(name, FOLDER);
  return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
};

/** The bones a body is moved by: the trunk, the limbs, the feet down to the toes, the jaw and the eyes. */
const MOVED = [
  'pelvis',
  'spine_01',
  'spine_02',
  'spine_03',
  'spine_04',
  'neck_01',
  'neck_02',
  'head',
  'jaw',
  ...['l', 'r'].flatMap((side) =>
    [
      'thigh',
      'calf',
      'foot',
      'subtalar',
      'ball',
      'clavicle',
      'scapula',
      'upperarm',
      'lowerarm',
      'hand',
      'eye',
    ].map((bone) => `${bone}_${side}`),
  ),
];

/** The parts of a glTF's JSON the names are read from. */
const Gltf = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ name: Schema.optional(Schema.String) })),
  meshes: Schema.Array(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      extras: Schema.optional(
        Schema.Struct({
          targetNames: Schema.optional(Schema.Array(Schema.String)),
          correctives: Schema.optional(Schema.Array(Schema.Struct({ target: Schema.String }))),
        }),
      ),
      primitives: Schema.Array(
        Schema.Struct({ attributes: Schema.Record(Schema.String, Schema.Int) }),
      ),
    }),
  ),
});

/** The names in the binary glTF `bytes`. */
const namesOf = (bytes: Uint8Array) =>
  Schema.decodeUnknownSync(Gltf)(Result.getOrThrow(Bones.chunksOf(bytes)).json);

/** The keys of the mesh `name` in `bytes`. */
const keysOf = (bytes: Uint8Array, name: string) =>
  new Set(namesOf(bytes).meshes.find((mesh) => mesh.name === name)?.extras?.targetNames);

describe('the files', () => {
  it('are named by sex, level, cut and style', () => {
    expect(Human.figure('woman')).toBe('woman.glb');
    expect(Human.figure('man', 2)).toBe('man-lod2.glb');
    expect(Human.hair('woman', 'long', 1)).toBe('woman-hair-long-lod1.glb');
    expect(Human.pubic('man', 'natural')).toBe('man-pubic-natural.glb');
  });

  it('have eighteen touch points', () => {
    expect(new Set(Human.TOUCHES).size).toBe(18);
  });
});

for (const sex of Human.SEXES) {
  const model = built(Human.figure(sex));
  describe.skipIf(model === undefined)(`the ${sex}`, () => {
    const bytes = model ?? new Uint8Array();

    it('is read by every reader of the engine but the strands reader, its hair being files of its own', () => {
      expect(Result.isSuccess(Bones.read(bytes))).toBe(true);
      expect(Result.getOrThrow(Joints.read(bytes)).length).toBeGreaterThan(70);
      expect(Result.getOrThrow(Touches.read(bytes)).length).toBe(Human.TOUCHES.length);
      expect(Result.isSuccess(Clips.read(bytes))).toBe(true);
      expect(Result.isFailure(Strands.read(bytes))).toBe(true);
      expect(namesOf(bytes).meshes.some(({ name }) => name?.startsWith('Hair'))).toBe(false);
    });

    it('has a joint for every bone a body is moved by', () => {
      const joints = new Set(Result.getOrThrow(Joints.read(bytes)).map(({ name }) => name));
      for (const bone of MOVED) {
        expect(joints.has(bone), bone).toBe(true);
      }
    });

    it('carries its keys, its corrective shapes and its fields on the body, and its keys on the penis', () => {
      const body = namesOf(bytes).meshes.find(({ name }) => name === 'Body');
      const targets = keysOf(bytes, 'Body');
      const shapes = [
        ...Human.SHAPES,
        ...(sex === 'woman' ? Human.WOMAN_SHAPES : []),
        ...Human.FACE_UNITS.map((unit) => `face-${unit}`),
      ];
      for (const shape of shapes) {
        expect(targets.has(shape), shape).toBe(true);
      }
      for (const { target } of body?.extras?.correctives ?? []) {
        expect(targets.has(target), target).toBe(true);
      }
      expect(body?.extras?.correctives?.length).toBeGreaterThan(15);
      for (const field of Human.FIELDS) {
        expect(body?.primitives[0]?.attributes[field], field).toBeDefined();
      }
      const penis = keysOf(bytes, 'Penis');
      for (const shape of Human.PENIS_SHAPES) {
        expect(penis.has(shape), shape).toBe(true);
      }
    });

    it('has a mesh for each part shown or hidden, and a node for each thing worn', () => {
      const { meshes, nodes } = namesOf(bytes);
      const named = new Set(meshes.map(({ name }) => name));
      for (const part of Human.PARTS) {
        expect(named.has(part), part).toBe(true);
      }
      const hung = new Set(nodes.map(({ name }) => name));
      for (const node of [...Human.WORN, ...Human.TOUCHES]) {
        expect(hung.has(node), node).toBe(true);
      }
    });

    it.each([1, 2] as const)('is read at its level of detail %s', (level) => {
      const lower = built(Human.figure(sex, level));
      expect(lower).toBeDefined();
      const read = lower ?? new Uint8Array();
      expect(Result.getOrThrow(Bones.read(read)).length).toBe(
        Result.getOrThrow(Bones.read(bytes)).length,
      );
      expect(Result.isSuccess(Joints.read(read))).toBe(true);
      expect(Result.getOrThrow(Touches.read(read)).length).toBe(Human.TOUCHES.length);
    });

    /** Where her bone `name` stands, her proportions turned as `turned` says and the rest as made. */
    const at = (name: string, turned: Partial<Human.Proportions> = {}) => {
      const made: Shape.Bones = Object.fromEntries(
        Result.getOrThrow(Bones.read(bytes)).map(({ name: bone, ...rest }) => [bone, rest]),
      );
      const placed = Shape.standing(Human.PROPORTIONS, made, { ...Human.AS_MADE, ...turned })[name];
      if (placed === undefined) {
        throw new Error(`no bone ${name}`);
      }
      return placed;
    };

    /** How far apart her bones `a` and `b` stand, proportioned as `turned` says. */
    const apart = (a: string, b: string, turned: Partial<Human.Proportions> = {}) => {
      const from = at(a, turned);
      const to = at(b, turned);
      return Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    };

    it('has every bone its proportions turn', () => {
      const named = new Set(Result.getOrThrow(Bones.read(bytes)).map(({ name }) => name));
      for (const dial of Object.values(Human.PROPORTIONS.dials)) {
        const raised = dial._tag === 'Lengthen' ? Option.toArray(dial.raises) : [];
        for (const bone of [...dial.bones, ...raised]) {
          expect(named.has(bone), bone).toBe(true);
        }
      }
    });

    it.each([1, -1])('stands on the ground with her legs turned %s, as much taller', (legs) => {
      expect(at('ball_l', { legs }).y).toBeCloseTo(at('ball_l').y, 2);
      expect((at('head', { legs }).y - at('head').y) * legs).toBeGreaterThan(0.05);
    });

    it('is taller by her trunk and her neck, standing where she stood', () => {
      expect(at('neck_01', { torso: 1 }).y).toBeGreaterThan(at('neck_01').y + 0.03);
      expect(at('pelvis', { torso: 1 }).y).toBeCloseTo(at('pelvis').y, 3);
      expect(at('head', { neck: 1 }).y).toBeGreaterThan(at('head').y + 0.005);
      expect(at('neck_01', { neck: 1 }).y).toBeCloseTo(at('neck_01').y, 3);
    });

    it('reaches further by her arms, and holds more by her hands', () => {
      expect(apart('upperarm_l', 'hand_l', { arms: 1 })).toBeCloseTo(
        apart('upperarm_l', 'hand_l') * 1.08,
        2,
      );
      expect(apart('hand_r', 'middle_01_r', { hands: 1 })).toBeCloseTo(
        apart('hand_r', 'middle_01_r') * 1.08,
        3,
      );
    });

    it('is broader by her shoulders and her pelvis, alike on both sides', () => {
      const across = (side: string, turned: Partial<Human.Proportions> = {}) =>
        at(`${side}_l`, turned).x - at(`${side}_r`, turned).x;

      expect(across('upperarm', { shoulders: 1 })).toBeGreaterThan(across('upperarm') + 0.02);
      expect(across('upperarm', { shoulders: -1 })).toBeLessThan(across('upperarm') - 0.02);
      expect(at('upperarm_l', { shoulders: 1 }).x).toBeCloseTo(
        -at('upperarm_r', { shoulders: 1 }).x,
        3,
      );
      expect(across('thigh', { pelvis: 1 })).toBeGreaterThan(across('thigh') + 0.015);
      expect(across('calf', { pelvis: 1 })).toBeGreaterThan(across('calf') + 0.015);
    });

    it.each([
      ...Human.CUTS.flatMap((cut) => Human.LEVELS.map((level) => Human.hair(sex, cut, level))),
      ...Human.PUBIC_STYLES.map((style) => Human.pubic(sex, style)),
    ])('has %s as strands on the same skeleton', (file) => {
      const strands = built(file);
      expect(strands).toBeDefined();
      const read = strands ?? new Uint8Array();
      const hairRead = Result.getOrThrow(Strands.read(read));
      expect(hairRead.drawn.scalp + hairRead.drawn.ponytail).toBeGreaterThan(1000);
      expect(Result.getOrThrow(Bones.read(read)).map(({ name }) => name)).toEqual(
        Result.getOrThrow(Bones.read(bytes)).map(({ name }) => name),
      );
    });
  });
}

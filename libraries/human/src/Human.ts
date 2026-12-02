import { Shape } from '@egonitida/core';

/**
 * The human: a photorealistic woman and man for any project on the engine, built in Blender with MPFB from MakeHuman's CC0 base mesh by `blender/human.py`, and delivered as binary glTF files. This module names what those files hold, so a project turns its own parameters into the model's keys, bones, fields and nodes, checked by type rather than by string; the package's `README.md` says what each does.
 */

/** Who the model is. A woman and a man are files of their own, as their skeletons differ, but are made from one base mesh, so their vertices and keys match. */
export type Sex = 'woman' | 'man';

/** Both sexes, in the order they are built. */
export const SEXES: ReadonlyArray<Sex> = ['woman', 'man'];

/** How much a file holds: 0 the body subdivided once, for close up; 1 MakeHuman's base mesh; 2 its low proxy, for far off. A hair file at 1 keeps a quarter of its strands, at 2 a sixteenth. */
export type Level = 0 | 1 | 2;

/** The levels of detail, nearest first. */
export const LEVELS: ReadonlyArray<Level> = [0, 1, 2];

/** The hair cuts built by default, each a file of its own on the figure's skeleton. */
export const CUTS = ['long', 'bob', 'ponytail', 'short', 'cropped'] as const;

/** A hair cut built by default. */
export type Cut = (typeof CUTS)[number];

/** The pubic hair styles built by default, each a file of its own on the figure's skeleton. */
export const PUBIC_STYLES = ['strip', 'trimmed', 'natural'] as const;

/** A pubic hair style built by default. */
export type PubicStyle = (typeof PUBIC_STYLES)[number];

/** The suffix a file of `level` carries. */
const levelled = (level: Level) => (level === 0 ? '' : `-lod${level}`);

/** The file of the figure of `sex` at `level`, every part but its hair. */
export const figure = (sex: Sex, level: Level = 0): string => `${sex}${levelled(level)}.glb`;

/** The file of the hair `cut` of `sex` at `level`, as strands on the figure's skeleton. */
export const hair = (sex: Sex, cut: Cut, level: Level = 0): string =>
  `${sex}-hair-${cut}${levelled(level)}.glb`;

/** The file of the pubic hair `style` of `sex`, as strands on the figure's skeleton. */
export const pubic = (sex: Sex, style: PubicStyle): string => `${sex}-pubic-${style}.glb`;

/** The meshes of a figure, each shown or hidden on its own: which genitals are shown is whether `Penis` is. */
export const PARTS = [
  'Body',
  'Eyes',
  'Cornea',
  'Brows',
  'Lashes',
  'Teeth',
  'Tongue',
  'Penis',
] as const;

/** A mesh of a figure. */
export type Part = (typeof PARTS)[number];

/** The body's skin materials, which scatter light under the skin: the trunk, the face and neck, and the limbs. */
export const SKIN = ['SkinBody', 'SkinFace', 'SkinLimbs'] as const;

/** The material of the eyeballs under the corneas, carrying the iris and the sclera, as MakeHuman names it. */
export const EYEBALL = 'Human.high-poly';

/** The clear material of the corneas over the eyeballs. */
export const CORNEA = 'Cornea';

/** The keys on `Body` of both sexes, each at 0 as made; parts the body moves carry the same keys. */
export const SHAPES = [
  'build-decr',
  'build-incr',
  'fit-decr',
  'fit-incr',
  'build-decr-fit-decr',
  'build-decr-fit-incr',
  'build-incr-fit-decr',
  'build-incr-fit-incr',
  'age-incr',
  'pregnant',
  'breasts-incr',
  'implants',
  'nipples-decr',
  'nipples-incr',
] as const;

/** The key on the woman's `Body` alone: the man's chest is as flat as made. */
export const WOMAN_SHAPES = ['breasts-decr'] as const;

/** The keys on the woman's `Body` when she is built from the anatomy's figures (`figures` in the settings): slim, slim and full in the hips, and curvy. */
export const FIGURES = ['figure-slim', 'figure-thick', 'figure-curvy'] as const;

/** The keys on `Penis`. */
export const PENIS_SHAPES = ['penis-decr', 'penis-incr'] as const;

/** MakeHuman's expression units, each a key `face-<unit>` on `Body`; visemes and expressions are recipes of them in `<sex>.keys.json`. */
export const FACE_UNITS = [
  'eye-left-closure',
  'eye-right-closure',
  'eye-left-opened-up',
  'eye-right-opened-up',
  'eye-left-slit',
  'eye-right-slit',
  'eyebrows-left-down',
  'eyebrows-right-down',
  'eyebrows-left-up',
  'eyebrows-right-up',
  'eyebrows-left-inner-up',
  'eyebrows-right-inner-up',
  'eyebrows-left-extern-up',
  'eyebrows-right-extern-up',
  'mouth-open',
  'mouth-compression',
  'mouth-corner-puller',
  'mouth-depression',
  'mouth-depression-retraction',
  'mouth-elevation',
  'mouth-eversion',
  'mouth-parling',
  'mouth-part-later',
  'mouth-protusion',
  'mouth-pursing',
  'mouth-retraction',
  'mouth-upward-retraction',
  'neck-platysma',
  'nose-compression',
  'nose-depression',
  'nose-left-dilatation',
  'nose-right-dilatation',
  'nose-left-elevation',
  'nose-right-elevation',
] as const;

/** A key a project turns: of the body, of the woman's body, of the penis, or of the face. Corrective shapes are not among them: `Posing` weighs those. */
export type Key =
  | (typeof SHAPES)[number]
  | (typeof WOMAN_SHAPES)[number]
  | (typeof FIGURES)[number]
  | (typeof PENIS_SHAPES)[number]
  | `face-${(typeof FACE_UNITS)[number]}`;

/** The bones `names` on both sides. */
const sided = (...names: ReadonlyArray<string>) =>
  names.flatMap((name) => [`${name}_l`, `${name}_r`]);

/**
 * How the human is proportioned, as the engine's `Shape` dials on the bones of both sexes, each nothing as made, from -1 to 1: her legs, thighs and shins, which raise her pelvis, so she stands on the ground; her arms, upper and fore; her trunk from her pelvis to the base of her neck; her neck; her shoulders, as broad as her collarbones are long; her pelvis, as far apart as her hip joints stand; and her hands, grown whole. A project shapes the model by them with `Shaping`, and stands her bones by them with `Shape.standing`.
 */
export const PROPORTIONS = Shape.make({
  legs: Shape.lengthen(sided('calf', 'foot'), { by: 0.08, raises: 'pelvis' }),
  arms: Shape.lengthen(sided('lowerarm', 'hand', 'lowerarm_twist_01', 'lowerarm_twist_02'), {
    by: 0.08,
  }),
  torso: Shape.lengthen(['spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01'], { by: 0.08 }),
  neck: Shape.lengthen(['neck_02', 'head'], { by: 0.15 }),
  shoulders: Shape.lengthen(sided('scapula'), { by: 0.12 }),
  pelvis: Shape.lengthen(sided('thigh'), { by: 0.1 }),
  hands: Shape.grow(sided('hand'), { by: 0.08 }),
});

/** How far each of the human's proportions is turned. */
export type Proportions = Shape.Values<typeof PROPORTIONS.dials>;

/** The human proportioned as made. */
export const AS_MADE: Proportions = {
  legs: 0,
  arms: 0,
  torso: 0,
  neck: 0,
  shoulders: 0,
  pelvis: 0,
  hands: 0,
};

/** The float attributes on `Body` that say where a garment's edge falls, as glTF names them; Three.js's loader lowercases them. `_ARM` and `_LEG` run 0 at the shoulder or hip joint, 0.5 at the elbow or knee and 1 at the wrist or ankle, -1 off the limb; the others are metres below the waist, below the base of the neck, and from the pit of the throat. */
export const FIELDS = ['_ARM', '_LEG', '_WAIST_DOWN', '_NECK_DOWN', '_THROAT'] as const;

/** The nodes what is worn hangs from, each below the bone that carries it. */
export const WORN = [
  'attach-glasses',
  'attach-earring_l',
  'attach-earring_r',
  'attach-headwear',
  'attach-necklace',
  'attach-bag-back',
  'attach-bag-shoulder_l',
  'attach-bag-shoulder_r',
  'attach-bag-hand_l',
  'attach-bag-hand_r',
  'attach-watch',
] as const;

/** A node what is worn hangs from. */
export type Worn = (typeof WORN)[number];

/** The touch points the engine's `Touches` reads: the head, the chest, and each side's toe, heel, inside, instep, outside, sole, knee and thigh. */
export const TOUCHES = [
  'touch-head',
  'touch-chest',
  ...(['l', 'r'] as const).flatMap((side) =>
    (['toe', 'heel', 'inside', 'instep', 'outside', 'sole', 'knee', 'thigh'] as const).map(
      (part) => `touch-${part}_${side}` as const,
    ),
  ),
];

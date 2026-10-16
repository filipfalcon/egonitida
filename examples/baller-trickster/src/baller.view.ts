import {
  ClearShading,
  ClothShading,
  Hairing,
  Posing,
  Ragdolling,
  SkinShading,
  View,
} from '@egonitida/client';
import { Ball, Chain, Quaternion, type State, Strands } from '@egonitida/core';
import { Effect, Option } from 'effect';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import * as Three from 'three/webgpu';
import * as Panels from '#src/ball.ts';
import * as Baller from '#src/baller.ts';
import * as Body from '#src/body.ts';
import * as Camera from '#src/camera.ts';

/**
 * The baller drawn as her model, posed every frame as her client last posed her, after the step, from where her feet are headed, so she is drawn where the simulation decides what touches the ball; her eyes, and her head after them, on the ball, which only the drawing needs; her ponytail swinging as her client steps it, and her hair drawn as strands after the guides it swings; the ball; and the camera, about her where the player turns it. Her model is loaded by the page and given to the views, so a test gives one of its own.
 */

/** How her ponytail's bones are aimed at the points it swings as: each at the next. */
const hair = Ragdolling.make({
  ponytail_01: { toward: 'ponytail_02' },
  ponytail_02: { toward: 'ponytail_03' },
  ponytail_03: { toward: 'ponytail_04' },
  ponytail_04: { toward: 'ponytail_05' },
});

/** Her hair as cards, as her model has it, which her strands are drawn instead of: over her scalp, and down her ponytail. */
const CARDS = ['HairCards', 'ponytail'];

/** The material her model paints her skin with. */
const SKIN = 'Human.body';

/** The material her model paints her eyes with, under her corneas. */
const EYES = 'Human.high-poly';

/** The material her model's corneas are made of. */
const CORNEA = 'EyeCornea';

/** The materials her model paints her kit with, and the sheen of its polyester. */
const KIT = ['KitJersey', 'KitShorts', 'KitSocks'];
const KIT_SHEEN: ClothShading.Told = {
  sheen: 0.2,
  colour: 'Painted',
  roughness: 0.5,
};

/** A baller as drawn: her model, how it is posed, how her ponytail is, and her hair as strands. */
class Drawn extends Three.Group {
  readonly posed: Posing.Posed;
  readonly hair: Ragdolling.Ragdolled;
  readonly strands: Hairing.Haired;

  constructor(posed: Posing.Posed, hairs: Ragdolling.Ragdolled, strands: Hairing.Haired) {
    super();
    this.posed = posed;
    this.hair = hairs;
    this.strands = strands;
    this.add(posed.model);
  }
}

/** A ball as drawn: its sphere, and which ball it is, so it is drawn turned as that ball has spun. Its panels under a smooth clear coat, as a match ball's polyurethane shines over its print. */
class DrawnBall extends Three.Mesh<Three.SphereGeometry, Three.MeshPhysicalNodeMaterial> {
  readonly entity: State.Entity;

  constructor(entity: State.Entity, pictures: ReturnType<typeof Panels.picturesOf>) {
    super(
      new Three.SphereGeometry(Ball.football.radius, 64, 32),
      new Three.MeshPhysicalNodeMaterial({
        ...pictures,
        roughness: 0.45,
        clearcoat: 1,
        clearcoatRoughness: 0.15,
      }),
    );
    this.entity = entity;
    this.castShadow = true;
  }
}

/** Every ball, a classic football as round as one, its panels painted and stitched, where it is and turned as her client has spun it, not turned before it has, casting its shadow. */
export const balls = View.each([Baller.Ball], {
  acquire: (_held, _frame, entity) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const pictures = Panels.picturesOf(Panels.panels());
        return { ball: new DrawnBall(entity, pictures), pictures };
      }),
      ({ ball, pictures }) =>
        Effect.sync(() => {
          ball.geometry.dispose();
          ball.material.dispose();
          pictures.map.dispose();
          pictures.normalMap.dispose();
        }),
    ).pipe(Effect.map(({ ball }) => ball)),
  draw: (ball, held, frame) => {
    const { x, y, z } = held(Baller.Ball).at;
    const turn = Option.getOrElse(
      frame.get(ball.entity, Baller.BallTurn),
      () => Quaternion.identity,
    );
    ball.position.set(x, y, z);
    ball.quaternion.set(turn.x, turn.y, turn.z, turn.w);
  },
});

/** Where the camera looks: about her middle, a little ahead, where her feet work the ball; and how far it stands from there. */
export const LOOKS_AT = { x: 0, y: 0.75, z: 0.3 };
export const DISTANCE = 2.6;

/** The camera, about the player's baller where the player turned it, following her as she walks: behind her as it starts, around to her left as it turns that way, and up as it rises, always looking at where her feet work the ball, through a lens as wide as a camera's to begin with; or, as a photograph is taken, floating where the player floats it, looking as they turn it, through the lens they zoom. */
export const camera = View.rig(
  [Baller.Spot],
  (looking, held, _frame, _drawn, viewpoint: Camera.Viewpoint) => {
    const lens = viewpoint._tag === 'Floating' ? viewpoint.floating.lens : Camera.LENS;
    if (looking instanceof Three.PerspectiveCamera && looking.fov !== lens) {
      looking.fov = lens;
      looking.updateProjectionMatrix();
    }
    if (viewpoint._tag === 'Floating') {
      const { at } = viewpoint.floating;
      const way = Camera.lookingOf(viewpoint.floating);
      looking.position.set(at.x, at.y, at.z);
      looking.lookAt(at.x + way.x, at.y + way.y, at.z + way.z);
      return;
    }
    const { orbit } = viewpoint;
    const spot = held(Baller.Spot);
    const at = { x: LOOKS_AT.x + spot.x, y: LOOKS_AT.y, z: LOOKS_AT.z + spot.z };
    const level = Math.cos(orbit.up) * DISTANCE;
    looking.position.set(
      at.x + Math.sin(orbit.around) * level,
      at.y + Math.sin(orbit.up) * DISTANCE,
      at.z - Math.cos(orbit.around) * level,
    );
    looking.lookAt(at.x, at.y, at.z);
  },
);

/**
 * The views: every baller drawn as the model `model` gives, a copy of her own, posed by her joints as her client last posed her, her ponytail swinging, her hair drawn as strands, every one of them unless `strands` says every how many to draw; every ball; and the camera. A model that cannot be loaded, or lacks a bone her joints turn, is a fault in what the game was built with.
 */
export const make = <E>(model: Effect.Effect<Three.Object3D, E>, strands = 1) => {
  const ballers = View.each([Baller.Posture, Baller.Hair], {
    acquire: () =>
      Effect.gen(function* () {
        const copy = clone(yield* model);
        // Her body casts its shadow, and takes the shadows on it; and is drawn wherever she walks, as its bones, not its bounds as made, place it, which Three's culling would read where she was made.
        copy.traverse((part) => {
          if (part instanceof Three.Mesh) {
            part.castShadow = true;
            part.receiveShadow = true;
            part.frustumCulled = false;
          }
          // Her eyes are lit only by what falls on them, as eyes are, so they keep the shade under her brows: her model's makers lit them from within.
          if (
            part instanceof Three.Mesh &&
            part.material instanceof Three.MeshStandardMaterial &&
            part.material.name === EYES
          ) {
            part.material.emissive.setScalar(0);
            part.material.emissiveMap = null;
          }
        });
        // Her skin scatters the light under it, as skin does; her kit's fibres catch light at a glance, as cloth does.
        yield* SkinShading.fit(copy, (material) => material.name === SKIN);
        yield* ClothShading.fit(copy, (material) => KIT.includes(material.name), KIT_SHEEN);
        // Her corneas catch the sun, shining over her irises, as an eye does.
        yield* ClearShading.fit(copy, (material) => material.name === CORNEA);
        return new Drawn(
          yield* Posing.fit(copy, Body.joints),
          yield* Ragdolling.fit(copy, hair),
          yield* Hairing.fit(copy, Body.hair, { cards: CARDS, every: strands }),
        );
      }).pipe(Effect.orDie),
    draw: (drawn, held) => {
      // Her body as her client posed it, her eyes on the ball, as her hair swings from it.
      const looked = held(Baller.Posture);
      drawn.posed.pose(looked);
      const swung = held(Baller.Hair);
      drawn.hair.pose(Chain.points(Baller.ponytail, swung.body), 1);
      drawn.strands.draw(
        swung.guides.now,
        Strands.turnsOf(Body.hair.guides, Body.bones, Baller.hairPlacing(looked, swung.body)),
      );
    },
  });
  return { ballers, views: [ballers, balls, camera] };
};

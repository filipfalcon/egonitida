import { describe, expect, it } from '@effect/vitest';
import { Scene } from '@egonitida/client';
import { Game, Pose, State, Story } from '@egonitida/core';
import { Effect, Option } from 'effect';
import * as Three from 'three/webgpu';
import * as Baller from '#src/baller.ts';
import * as BallerView from '#src/baller.view.ts';
import * as Camera from '#src/camera.ts';
import * as Body from '#src/body.ts';

/** A stand-in for her model: a bone for each of her bones, standing and turned as she was made, with no skin. */
const standIn = () => {
  const model = new Three.Group();
  const made = new Map<string, Three.Bone>();
  const worlds = new Map<string, Three.Matrix4>();
  const place = (name: string): Three.Bone => {
    const known = made.get(name);
    const bone = Body.bones[name];
    if (known !== undefined || bone === undefined) {
      return known ?? new Three.Bone();
    }
    const created = new Three.Bone();
    created.name = name;
    const world = new Three.Matrix4().compose(
      new Three.Vector3(bone.at.x, bone.at.y, bone.at.z),
      new Three.Quaternion(bone.turn.x, bone.turn.y, bone.turn.z, bone.turn.w),
      new Three.Vector3(1, 1, 1),
    );
    worlds.set(name, world);
    const parent = Option.getOrUndefined(bone.parent);
    const above = parent === undefined ? model : place(parent);
    const local =
      parent === undefined
        ? world.clone()
        : (worlds.get(parent) ?? new Three.Matrix4()).clone().invert().multiply(world);
    local.decompose(created.position, created.quaternion, created.scale);
    above.add(created);
    made.set(name, created);
    return created;
  };
  for (const name of Object.keys(Body.bones)) {
    place(name);
  }
  // Her strands, as many as her model has, each on the root of a guide in turn.
  const { guides, drawn } = Body.hair;
  const strands = drawn.scalp + drawn.ponytail;
  const at = new Float32Array(strands * drawn.points * 3);
  for (let strand = 0; strand < strands; strand++) {
    const guide =
      strand < drawn.scalp ? strand % guides.scalp : guides.scalp + (strand % guides.ponytail);
    for (let point = 0; point < drawn.points; point++) {
      for (let axis = 0; axis < 3; axis++) {
        at[(strand * drawn.points + point) * 3 + axis] =
          guides.at[guide * guides.points * 3 + axis] ?? 0;
      }
    }
  }
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.BufferAttribute(at, 3));
  const lines = new Three.LineSegments(geometry, new Three.LineBasicMaterial());
  lines.name = 'HairStrands';
  model.add(lines);
  // Her eyes, lit from within as her model's makers made them.
  const eyes = new Three.Mesh(
    new Three.SphereGeometry(0.012),
    new Three.MeshStandardMaterial({
      name: 'Human.high-poly',
      emissive: 0x333333,
      emissiveMap: new Three.Texture(),
    }),
  );
  eyes.name = 'high-poly';
  model.add(eyes);
  return model;
};

const views = BallerView.make(Effect.sync(standIn));

/** Where the bone `name` of `drawn` stands, in the scene. */
const drawnAt = (drawn: Three.Object3D, name: string) => {
  drawn.updateMatrixWorld(true);
  return Option.map(Option.fromNullishOr(drawn.getObjectByName(name)), (bone) =>
    bone.getWorldPosition(new Three.Vector3()),
  );
};

describe('the baller drawn', () => {
  it.effect('draws her foot where her pose places it, her stick sending it ahead and up', () =>
    Effect.gen(function* () {
      const [joined, baller] = Baller.join(Baller.state);
      const kicked = Story.story(
        Baller.game,
        Story.given(joined, { baller }),
        Story.demand('baller', Baller.Feet, {
          left: { x: 0, y: 1, lift: 0.5 },
          right: Baller.idle.right,
        }),
        Story.seconds(0.5),
      );
      const scene = yield* Scene.make(views.views, Option.some(baller), () => Camera.looking);

      // Her ponytail as her client steps it, after the step.
      yield* scene.show(Game.stepLocal(Baller.game, kicked.state, { tick: kicked.state.tick }));

      const aim = Option.getOrThrow(State.get(kicked.state, baller, Baller.Aim));
      // Her feet are not what she looks with, so the look moves them not.
      const placed = Pose.place(Body.bones, Body.joints, Baller.poseOf(aim))['foot_l'];
      const foot = Option.flatMap(scene.find(views.ballers, baller), (drawn) =>
        drawnAt(drawn, 'foot_l'),
      );
      expect(
        Option.map(foot, (at) =>
          placed === undefined
            ? Infinity
            : at.distanceTo(new Three.Vector3(placed.at.x, placed.at.y, placed.at.z)),
        ),
      ).toEqual(Option.some(expect.closeTo(0, 5)));
    }),
  );

  it.effect('draws her body as her client last posed it, not working it out again', () =>
    Effect.gen(function* () {
      const [joined, baller] = Baller.join(Baller.state);
      const swung = Game.stepLocal(Baller.game, joined, { tick: 1 });
      // Her client posed her with her left foot far ahead of where her feet are headed now.
      const kicking = Baller.poseOf({
        left: { x: Body.standing.left.x, y: 0.3, z: 0.6 },
        right: Body.standing.right,
      });
      const draft = State.draft(swung);
      State.write(draft, baller, Baller.Posture, kicking);
      const scene = yield* Scene.make(views.views, Option.some(baller), () => Camera.looking);

      yield* scene.show(State.finish(draft));

      const placed = Pose.place(Body.bones, Body.joints, kicking)['foot_l']?.at;
      const foot = Option.flatMap(scene.find(views.ballers, baller), (drawn) =>
        drawnAt(drawn, 'foot_l'),
      );
      expect(
        Option.map(foot, (at) =>
          placed === undefined
            ? Infinity
            : at.distanceTo(new Three.Vector3(placed.x, placed.y, placed.z)),
        ),
      ).toEqual(Option.some(expect.closeTo(0, 5)));
    }),
  );

  it.effect(
    'draws her eyes lit only by the light that falls on them, giving off none of their own',
    () =>
      Effect.gen(function* () {
        const [joined, baller] = Baller.join(Baller.state);
        const scene = yield* Scene.make(views.views, Option.some(baller), () => Camera.looking);

        yield* scene.show(Game.stepLocal(Baller.game, joined, { tick: 1 }));

        const eyes = Option.flatMap(scene.find(views.ballers, baller), (drawn) =>
          Option.fromNullishOr(drawn.getObjectByName('high-poly')),
        );
        const glow = Option.flatMap(eyes, (found) =>
          found instanceof Three.Mesh && found.material instanceof Three.MeshStandardMaterial
            ? Option.some(
                found.material.emissive.getHex() + (found.material.emissiveMap === null ? 0 : 1),
              )
            : Option.none(),
        );
        expect(glow).toEqual(Option.some(0));
      }),
  );

  it.effect('draws her hair after her guides as her client swings them', () =>
    Effect.gen(function* () {
      const [joined, baller] = Baller.join(Baller.state);
      const scene = yield* Scene.make(views.views, Option.some(baller), () => Camera.looking);
      const swung = Game.stepLocal(Baller.game, Game.stepLocal(Baller.game, joined, { tick: 1 }), {
        tick: 2,
      });

      yield* scene.show(swung);

      const hair = Option.getOrThrow(State.get(swung, baller, Baller.Hair));
      const given = Option.map(scene.find(views.ballers, baller), (drawn) =>
        Array.from(drawn.strands.guidesNow()).filter((_, index) => index % 4 !== 3),
      );
      expect(given).toEqual(Option.some(hair.guides.now.map((value) => Math.fround(value))));
      expect(
        Option.map(
          scene.find(views.ballers, baller),
          (drawn) => drawn.getObjectByName('HairStrands')?.visible,
        ),
      ).toEqual(Option.some(true));
    }),
  );

  it.effect('draws the ball where it is', () =>
    Effect.gen(function* () {
      const scene = yield* Scene.make(views.views, Option.none(), () => Camera.looking);

      yield* scene.show(Baller.state);

      const ball = scene.find(BallerView.balls, Baller.ball);
      expect(Option.map(ball, ({ position }) => position.z)).toEqual(
        Option.some(expect.closeTo(Baller.BALL_START.z, 9)),
      );
    }),
  );

  it.effect('draws the ball under a clear coat, as a match ball’s polyurethane shines', () =>
    Effect.gen(function* () {
      const scene = yield* Scene.make(views.views, Option.none(), () => Camera.looking);

      yield* scene.show(Baller.state);

      const material = Option.map(
        scene.find(BallerView.balls, Baller.ball),
        (ball) => ball.material,
      );
      expect(Option.map(material, (coated) => coated.clearcoat)).toEqual(
        Option.some(expect.closeTo(1, 9)),
      );
      expect(
        Option.exists(material, (coated) => coated.clearcoatRoughness < coated.roughness),
      ).toBe(true);
    }),
  );

  it.effect(
    'looks at her from behind as it starts, and from her left as the player turns it there',
    () =>
      Effect.gen(function* () {
        const [joined, baller] = Baller.join(Baller.state);
        const orbit: { current: Camera.Viewpoint } = { current: Camera.looking };
        const scene = yield* Scene.make(views.views, Option.some(baller), () => orbit.current);

        yield* scene.show(joined);
        const behind = scene.camera.position.clone();
        orbit.current = { _tag: 'Orbiting', orbit: { ...Camera.start, around: Math.PI / 2 } };
        yield* scene.show(joined);
        const left = scene.camera.position.clone();

        expect(behind.z).toBeLessThan(BallerView.LOOKS_AT.z - 1);
        expect(left.x).toBeGreaterThan(BallerView.LOOKS_AT.x + 1);
        // Looking at where her feet work the ball, whichever side it stands.
        const ahead = new Three.Vector3();
        scene.camera.getWorldDirection(ahead);
        expect(ahead.x).toBeLessThan(0);
      }),
  );

  it.effect(
    'floats where the player floats it as a photograph is taken, looking as it is turned, through its lens',
    () =>
      Effect.gen(function* () {
        const [joined, baller] = Baller.join(Baller.state);
        const floating: Camera.Viewpoint = {
          _tag: 'Floating',
          floating: { at: { x: 1, y: 2, z: 3 }, heading: 0, pitch: 0, lens: 30 },
        };
        const viewpoint: { current: Camera.Viewpoint } = { current: floating };
        const scene = yield* Scene.make(views.views, Option.some(baller), () => viewpoint.current);

        yield* scene.show(joined);
        const at = scene.camera.position.clone();
        const ahead = scene.camera.getWorldDirection(new Three.Vector3());
        const lens = scene.camera instanceof Three.PerspectiveCamera ? scene.camera.fov : 0;
        viewpoint.current = Camera.looking;
        yield* scene.show(joined);
        const orbiting = scene.camera instanceof Three.PerspectiveCamera ? scene.camera.fov : 0;

        expect(at.distanceTo(new Three.Vector3(1, 2, 3))).toBeCloseTo(0, 6);
        expect(ahead.z).toBeCloseTo(1, 6);
        expect(lens).toBeCloseTo(30, 6);
        // Back about her, through the lens a camera has to begin with.
        expect(orbiting).toBeCloseTo(Camera.LENS, 6);
      }),
  );
});

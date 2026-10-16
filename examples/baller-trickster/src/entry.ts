import { BrowserWorker } from '@effect/platform-browser';
import {
  Controls,
  Drawing,
  Exposure,
  Hearing,
  Look,
  Photo,
  RayTracing,
  Sky,
  Tab,
  View,
  Viewport,
} from '@egonitida/client';
import { Client, type Component, WorkerTransport } from '@egonitida/core';
import { Bridge, Page } from '@egonitida/devtools';
import { Effect, Exit, Option, Scope } from 'effect';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import * as Three from 'three/webgpu';
import * as Baller from '#src/baller.ts';
import * as BallerView from '#src/baller.view.ts';
import * as Camera from '#src/camera.ts';
import * as BallerControls from '#src/controls.ts';
import * as Model from '#src/model.ts';
import * as Pitch from '#src/pitch.ts';

// The page: joins the local server in a worker as a baller, sends where the sticks place her feet every frame, puts the ball back at a press, and draws her and the ball at every frame the display shows, from where the player turns the camera about her; or, while a photograph of her is taken, holds that moment still and develops it instead, path traced, finer every frame, anew from wherever the player turns the camera.
/** The id the devtools know this page's host by, kept by the tab across reloads, and given to its worker as its name: so the page can say which host it draws, and the worker finds the state kept for the tab. */
const host = Tab.id('baller-trickster');

/** What the camera frames instead of following the play: a portrait of her, her feet and the ball before them, or her from behind, her hair shown. */
type Framing = 'Portrait' | 'Feet' | 'Back';

/** How the camera frames each shot of her. */
const SHOTS: Record<Framing, Camera.Shot> = {
  Portrait: Camera.PORTRAIT,
  Feet: Camera.FEET,
  Back: Camera.BACK,
};

/** Where she looks in each shot of her: far away for a portrait, at the ball at her feet, and over her left for her hair to be seen. */
const GAZES: Record<Framing, Component.ValueOf<typeof Baller.Gaze>> = {
  Portrait: Baller.faraway,
  Feet: Baller.onBall,
  Back: Baller.overHerLeft,
};

/** How many paths a photograph follows through every pixel before it is done: as many as a final render takes, however it is framed. */
const SAMPLES = 128;

/** How many grass blades grow in every square metre where she plays. */
const BLADES = 1500;

/** How hazy the air is, as many times as Bruneton's clean air: a usual clear day's. */
const HAZE = 20;

/** How far from the camera the sun casts shadows, in metres: past the goals from where she plays, about the middle of the pitch. */
const SHADOWED = 80;

/** How what is brighter than white glows, in the game and its photographs alike. */
const GLOW = Viewport.bloom();

/** How open the lens a photograph is taken through is, as its f-number. */
const F_NUMBER = 2.8;

/** The bone a photograph is sharp on: her chest. */
const CHEST = 'spine_04';

/** How far along where `camera` looks her chest is in `scene`, where a photograph of her is sharp; a few metres if she is not there. */
const focusOnHer =
  (scene: Three.Scene) =>
  (camera: Three.PerspectiveCamera): number => {
    const chest = scene.getObjectByName(CHEST);
    if (chest === undefined) {
      return 3;
    }
    const at = chest.getWorldPosition(new Three.Vector3());
    return at.sub(camera.position).dot(camera.getWorldDirection(new Three.Vector3()));
  };

const main = Effect.gen(function* () {
  const canvas = document.querySelector('canvas');
  const hud = document.querySelector('#hud');
  if (!(canvas instanceof HTMLCanvasElement) || !(hud instanceof HTMLElement)) {
    return yield* Effect.die('The page has no canvas or no HUD.');
  }
  const connection = yield* WorkerTransport.connect;
  const client = yield* Client.connect(connection, { game: Baller.game });
  const drawing = yield* Drawing.make(client, { keepSeconds: 1 });
  // Grounded as a photograph of her is: shaded where little of the sky reaches, such as under her feet and in her kit's folds; lit by what her body and the ground cast on each other, and the ball's shine reflecting them, traced through the scene as she is posed now; and what is brighter than white glowing, as through a lens.
  const viewport = yield* Viewport.make(canvas, {
    ...Viewport.sharp,
    occlusion: Option.some(Viewport.occlusion({ radius: 0.4 })),
    rayTracing: Option.some(RayTracing.scene({ resolution: 0.5 })),
    bloom: Option.some(GLOW),
    // Shot as a broadcast camera shoots a match: balanced for the sun, as the sky is, and exposed for the pitch as it meters about the middle of the frame, coming to it as the light changes; her face in the shade left as dark as the shade is.
    exposure: Option.some(Exposure.metered()),
    // Graded within AgX as Blender's Punchy look grades it: deeper darks and fuller colours.
    look: Option.some(Look.punchy),
  });
  const model = yield* Effect.cached(Model.load);
  // A photograph being developed, the scope it is let go of with, and the moment it is of, drawn still meanwhile so the camera can move about it, while one is.
  const photographing: {
    current: Option.Option<{
      readonly photo: Photo.Photo;
      readonly scope: Scope.Closeable;
      readonly moment: Drawing.Frame;
      readonly samples: number;
    }>;
  } = {
    current: Option.none(),
  };
  const drawn = Effect.suspend(() =>
    Option.match(photographing.current, {
      onNone: () => viewport.render,
      onSome: ({ photo }) => photo.develop,
    }),
  );

  const hearing = yield* Hearing.make(window, {});

  // Where the player looks at her from, played on from the sticks every frame.
  // In development, an agent asking through the development server can see what this page draws, and press its keys as the player.
  if (import.meta.env.DEV) {
    yield* Option.match(Bridge.vite, {
      onNone: () => Effect.void,
      onSome: (channel) =>
        Page.serve(channel, {
          host,
          capture: (width) =>
            viewport.capture(width, drawn).pipe(Effect.mapError(({ reason }) => reason)),
          press: (key, frames) => Effect.sync(() => hearing.press(key, frames)),
        }),
    });
  }
  // While a photograph is taken, or a shot of her framed, the camera floats free, and the controls float it rather than play her; framing a shot, the help is hidden, and framing a portrait, her eyes go far away.
  const played: {
    controls: BallerControls.Read;
    feet: typeof Baller.idle;
    orbit: Camera.Orbit;
    floating: Option.Option<Camera.Floating>;
    framed: Option.Option<Framing>;
  } = {
    controls: Controls.start(BallerControls.bindings),
    feet: Baller.idle,
    orbit: Camera.start,
    floating: Option.none(),
    framed: Option.none(),
  };
  const views = yield* View.make(
    // Every strand of her hair, as a photograph of her takes them all.
    BallerView.make(model).views,
    Option.some({ camera: viewport.camera, player: client.entity }),
    (): Camera.Viewpoint =>
      Option.match(played.floating, {
        onNone: () => ({ _tag: 'Orbiting', orbit: played.orbit }),
        onSome: (floating) => ({ _tag: 'Floating', floating }),
      }),
  );
  // The pitch reaches the horizon, as a field does from where she stands, its turf mown in stripes.
  const turf = Pitch.picturesOf(Pitch.turf(), Pitch.PITCH / Pitch.TILE);
  const ground = new Three.Mesh(
    new Three.PlaneGeometry(Pitch.PITCH, Pitch.PITCH),
    new Three.MeshStandardNodeMaterial({ ...turf, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  // Lit as a photograph of her is: by the sky all round, as the air scatters the sunlight, which what shines reflects and the photograph's paths leave for, and by the sun through the air, which casts her shadow; developed on Blender's AgX curve, so what lies in the shade keeps its colour, and what the sun lights brightest fades softly to white.
  const sunWay = new Three.Vector3(2, 4, -3);
  // The air as hazy as on a usual clear day, its haze taking a tenth of the light straight up, which whitens the sky and the light in the shade.
  const airOf = (way: Three.Vector3) =>
    Sky.atmosphere({ sun: way, haze: HAZE, ground: new Three.Color().setRGB(...Pitch.GRASS) });
  const air = airOf(sunWay);
  viewport.scene.environment = air.picture;
  viewport.scene.background = air.picture;
  // Marked out as the Laws of the Game would have it, a goal at each end; its grass growing in blades where she plays, so the ball and her boots stand in it.
  viewport.scene.add(
    views.root,
    ground,
    Pitch.blades(turf.map, BLADES),
    Pitch.markings(),
    Pitch.goals(),
  );
  viewport.renderer.toneMapping = Three.AgXToneMapping;
  viewport.renderer.shadowMap.enabled = true;
  viewport.renderer.shadowMap.type = Three.PCFShadowMap;
  const sun = new Three.DirectionalLight(air.sunlight.colour, air.sunlight.intensity);
  sun.position.copy(sunWay);
  sun.castShadow = true;
  // Shadows cast as far as the goals, in cascades along where the camera looks, as Three's cascaded shadow maps cast them: sharpest nearest the camera, each farther cascade as sharp as its share of the screen needs, blended into the next where they meet. Each reaches 20 m toward the sun beyond what the camera sees, for what stands between, and as deep as the pitch is long; its bias is a twentieth of a millimetre of that depth, each farther cascade's as many times more as it is far.
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 150;
  sun.shadow.bias = -0.00005;
  sun.shadow.normalBias = 0.02;
  const cascaded = new CSMShadowNode(sun, {
    cascades: 4,
    maxFar: SHADOWED,
    mode: 'practical',
    lightMargin: 20,
  });
  cascaded.fade = true;
  sun.shadow.shadowNode = cascaded;
  viewport.scene.add(sun);
  // The sun the way `way`, and the sky its air scatters, as a shot of her is lit or the game is again.
  const shine = (way: Three.Vector3) => {
    const lit = airOf(way);
    const before = viewport.scene.environment;
    viewport.scene.environment = lit.picture;
    viewport.scene.background = lit.picture;
    before?.dispose();
    sun.color.copy(lit.sunlight.colour);
    sun.intensity = lit.sunlight.intensity;
    sun.position.copy(way);
  };
  const help = [
    'left stick or WASD: left foot',
    'right stick or IJKL: right foot',
    'triggers or Q and U: lift them',
    'L3 or R3 held, or Shift: the stick turns the camera',
    'Triangle or R: the ball back',
    'Square or F: the ball dropped onto her foot',
    'directional pad or arrows: walk',
    'Create or P: a photograph, path traced, and back',
    'Options or G: a portrait of her, her eyes far away, without this help, and back',
    'Circle or H: her feet and the ball, from her knees down, without this help, and back',
    'Cross or B: her from behind, looking to her left, against the sun, without this help, and back',
    'in a photograph: left stick or WASD floats the camera, right stick or IJKL turns it,',
    '  triggers or Q and U lower and raise it, bumpers or - and + zoom it',
  ].join('\n');
  hud.textContent = help;
  // The help, and while a photograph is developed, how far it has come, written only as it changes.
  const shown = { text: help };
  const tell = (text: string) => {
    if (text !== shown.text) {
      shown.text = text;
      hud.textContent = text;
    }
  };

  // A photograph made ready meanwhile, as the page settles with her on the pitch: its paths compiled on the graphics device and the pitch gathered for rays, so the first one taken is shown as soon as the next ones are.
  yield* Effect.forkScoped(Effect.andThen(Effect.sleep('2 seconds'), Photo.warm(viewport)));

  yield* viewport.loop((seconds) =>
    Option.match(drawing.frame(seconds), {
      onNone: () => Effect.void,
      onSome: (frame) =>
        Effect.gen(function* () {
          played.controls = Controls.read(BallerControls.bindings, hearing.read(), played.controls);
          // A shot of her framed from before her, where she stands and faces now, or let go, or the other framed instead, unless a photograph is being taken: her feet framed about the middle between them and the ball.
          const asked: Option.Option<Framing> = BallerControls.portraited(played.controls)
            ? Option.some('Portrait')
            : BallerControls.feetFramed(played.controls)
              ? Option.some('Feet')
              : BallerControls.backFramed(played.controls)
                ? Option.some('Back')
                : Option.none();
          if (Option.isSome(asked) && Option.isNone(photographing.current)) {
            played.framed = Option.contains(played.framed, asked.value) ? Option.none() : asked;
            const heading = Option.getOrElse(frame.get(client.entity, Baller.Heading), () => 0);
            const spot = Option.getOrElse(frame.get(client.entity, Baller.Spot), () => ({
              x: 0,
              z: 0,
            }));
            const [ball] = frame.query(Baller.Ball);
            const between =
              ball === undefined
                ? spot
                : { x: (spot.x + ball[1].at.x) / 2, z: (spot.z + ball[1].at.z) / 2 };
            played.floating = Option.map(played.framed, (framing) =>
              Camera.shotOf(SHOTS[framing], framing === 'Feet' ? between : spot, heading),
            );
            // Lit from before her as the shot is, and as the game is lit again after.
            shine(
              Option.match(played.framed, {
                onNone: () => sunWay,
                onSome: (framing) => {
                  const way = Camera.sunOf(SHOTS[framing], heading);
                  return new Three.Vector3(way.x, way.y, way.z);
                },
              }),
            );
          }
          hud.hidden = Option.isSome(played.framed);
          const playing = Option.isNone(played.floating);
          if (playing) {
            played.feet = BallerControls.feetOf(played.controls, played.feet);
            played.orbit = Camera.orbit(played.controls, played.orbit, seconds);
          } else {
            played.floating = Option.map(played.floating, (floating) =>
              Camera.float(played.controls, floating, seconds),
            );
          }
          // Her feet held where they were, and her standing still, while the camera floats.
          yield* client.send([
            Baller.Feet.of(played.feet),
            Baller.Walk.of(
              playing
                ? BallerControls.walkOf(played.controls, played.orbit.around)
                : { x: 0, y: 0 },
            ),
            Baller.Gaze.of(
              Option.match(played.framed, {
                onNone: () => Baller.onBall,
                onSome: (framing) => GAZES[framing],
              }),
            ),
          ]);
          if (playing && BallerControls.replaced(played.controls)) {
            yield* client.act(Baller.ReplacedBall, {});
          }
          if (playing && BallerControls.dropped(played.controls)) {
            yield* client.act(Baller.DroppedBall, {});
          }
          yield* views.frame(
            Option.match(photographing.current, {
              onNone: () => frame,
              onSome: ({ moment }) => moment,
            }),
          );
          if (BallerControls.photographed(played.controls)) {
            photographing.current = yield* Option.match(photographing.current, {
              onNone: () =>
                Effect.gen(function* () {
                  const scope = yield* Scope.make();
                  // Developed as the game is drawn, its noise smoothed away, and done after so many samples; through a lens as open as a sports photographer's, sharp on her chest, the pitch behind her blurred.
                  const photo = yield* Scope.provide(
                    Photo.take(viewport, {
                      denoised: true,
                      samples: SAMPLES,
                      lens: { fNumber: F_NUMBER, focus: focusOnHer(viewport.scene) },
                      bloom: GLOW,
                    }),
                    scope,
                  );
                  // Floating from where the camera stands, looking where it looks.
                  const { camera } = viewport;
                  played.floating = Option.some(
                    Camera.floatingFrom(
                      camera.position,
                      camera.getWorldDirection(new Three.Vector3()),
                      camera.fov,
                    ),
                  );
                  return Option.some({ photo, scope, moment: frame, samples: SAMPLES });
                }),
              onSome: ({ scope }) =>
                Effect.as(
                  Effect.andThen(
                    Scope.close(scope, Exit.void),
                    Effect.sync(() => {
                      // Back to the shot of her, if one is framed, or to playing.
                      played.floating = Option.isSome(played.framed)
                        ? played.floating
                        : Option.none();
                    }),
                  ),
                  Option.none(),
                ),
            });
          }
        }),
    }).pipe(
      Effect.andThen(drawn),
      Effect.andThen(
        Option.match(photographing.current, {
          onNone: () => Effect.sync(() => tell(help)),
          onSome: ({ photo, samples: wanted }) =>
            Effect.map(photo.samples, (samples) =>
              tell(
                `${help}\n\nphotograph: ${Math.min(samples, wanted)} of ${wanted} samples${samples >= wanted ? ', done' : ''}`,
              ),
            ),
        }),
      ),
    ),
  );
  return yield* Effect.never;
}).pipe(
  Effect.provide(
    BrowserWorker.layer(
      () =>
        new Worker(new URL('./simulation.worker.ts', import.meta.url), {
          type: 'module',
          name: host,
        }),
    ),
  ),
  Effect.scoped,
);

Effect.runFork(main);

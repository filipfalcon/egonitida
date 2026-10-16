# Photorealism night — notes

Raw notes from the autonomous night of 2026-10-15/16. Nothing is committed; everything is in the
working tree. Screenshots of each step are in `docs/photorealism-progress/`.

## Done

0. Before the loop: real-time scene ray tracing with GPU posing (`Poser` in `SceneTracer`), its
   indirect light steadied over frames (`Steadying.ts` CPU reference + passes in `SceneTracer`),
   hits lit from the screen only where the drawn surface faces as the hit does, MSAA edge normals
   normalised. Baller has `RayTracing.scene({ resolution: 0.5 })` on.
1. `Sky.atmosphere`: Nishita single scattering + Hillaire multiple scattering, Bruneton's air
   (Rayleigh, Mie, ozone), transmittance table, ground below the horizon; gives the sunlight's
   colour and intensity from the same air. Baller lit by it; pitch stretched to 2 km so it meets
   the horizon. (`01-atmosphere-sky.png`)

2. Skin, real time: `Skin.ts` (d'Eon–Luebke sum of Gaussians, Penner pre-integration over a ring
   with the profile along a line, a 128×32 table) and `SkinShading.ts` (`SkinMaterial`, a standard
   node material whose `PhysicalLightingModel.direct` reads the table by N·L and the bend worked
   out from `fwidth` of the geometric normal over `fwidth` of the position). Baller fits it to the
   material `Human.body`.

3. Skin, photograph: `Subsurface.ts` (random walk as Chiang–Kutz–Burley 2016 / Cycles: Chiang's
   albedo inversion, one colour chosen per step, spectral MIS weights, isotropic scattering,
   64 steps) and `SubsurfaceTracer.ts` (the same in TSL); `TracedScene` gathers `SkinMaterial` as
   kind 3 with its radius (Jensen's 3.67 / 1.37 / 0.68 mm); `PathTracer` and `Photo` shine skin as
   a dielectric GGX or let it in (½ each), walk it, and let it out as a matte surface lit by the
   suns. Tested on the CPU: a deep slab gives back its colour; a skin cube's shaded side glows red.

4. Cloth sheen: `Sheen.ts` (Charlie + Neubelt as Three, the layer under it dimmed by the sheen's
   true albedo, a 16×32 table worked out numerically) and `SheenTracer.ts`; `TracedScene` reads
   Three's own `sheen`, `sheenColor`, `sheenRoughness` into a tenth group (`PLACED` 36 → 40);
   `PathTracer` and `Photo` lay it over surfaces; `ClothShading.fit` makes standard materials
   physical ones with a sheen. Baller's kit (`KitJersey`, `KitShorts`, `KitSocks`): sheen 0.5,
   white, roughness 0.5.

5. Depth of field in the photograph: `Photo.Lens { fNumber, focus(camera) }`, a thin lens whose
   aperture is the camera's own focal length (`getFocalLength`, mm) over the f-number, sharp
   `focus` along where the camera looks; restarts when the focus or aperture changes. Baller:
   f/2.8, sharp on her chest (`spine_04`).
6. Turf: `examples/baller-trickster/src/pitch.ts` makes a 10 m tile of grass (two mown stripes,
   blade, clump, and patch shades, a tilt) as a colour and a normal map, repeated over a 2 km
   pitch; `Photo.layersOf` now draws data textures of four bytes a texel too.

7. The sun as a disc in the photograph: each bounce sees each sun from a point of a disc 0.53°
   across (`PathTracer.SUN_RADIUS`, `towardSun`), so a shadow's edge blurs as far as it is cast.
8. Clear surfaces in the photograph: what is see-through, all but invisible (opacity ≤ 0.05) and
   unpainted, as her cornea is (`EyeCornea`, BLEND, opacity 0.02, ior 1.376), is gathered as
   kind 4, casting no shadow, shining as a dielectric GGX and letting the rest through as a thin
   pane; everything else see-through is still left out. Her eyes should now catch the sun.

9. Real-time tracing lit by the sky: what a ray meets off the screen is lit by the environment's
   mean radiance too (it was black under a sky with no ambient or hemisphere light), and a traced
   reflection replaces the sky the picture already reflects that way, rather than adding to it:
   reflections no longer count the sky twice, and are darker where something hides the sky.
   Compiled and drawn in the pane's page, no errors.

10. Bloom: `Viewport.bloom({ strength, radius, threshold })` (a tenth, half, white), Three's
    `BloomNode` added to the whole picture before its colours are mapped; Baller glows. Compiled
    and drawn in the pane's page, no errors.

11. Bloom in the photograph: `Photo.Told.bloom`, the developed photograph drawn into a picture and
    its glow added through a render pipeline, as the viewport's; Baller's photographs glow as its
    game does (`GLOW`). Compiled and developed in the pane's page, no errors.
12. The pitch marked out (`Pitch.markings`: the Laws of the Game's lines, 12 cm wide, as one mesh,
    3 mm above the turf) and its goals (`Pitch.goals`: posts and bar, 12 cm round), the halfway
    line through where she stands.

13. The ball: `examples/baller-trickster/src/ball.ts` paints a classic football (a truncated
    icosahedron blown round: 12 dark pentagons, 20 white hexagons, seams dipping in a normal
    map), laid as Three's sphere lays its picture; `BallTurn`, a local component the local system
    `turnBall` turns by the ball's `spin` every client step, turns it as drawn, so its panels roll.

14. Grass blades where she plays: `Pitch.blades` grows a square 6 m across about the middle,
    1500 blades a square metre (54 000 thin leaves, 1.6–3 cm, leaning, shortening to nothing at
    the square's edge), each painted by the turf's own picture where the pitch lays it beneath
    the blade, stripes and all; those growing on a line (`Pitch.paintedAt`) painted white, as a
    line is painted over the grass, so the halfway line under her is not hidden by green blades;
    two meshes, gathered for rays in ~120 ms. The square stays about the middle: if she walks far
    from it, she walks on the flat turf.
15. `Interpolate`'s `'turn'`, slerping quaternions between steps (see below).
16. Her eyes catch the sun in the game too: `ClearShading.ClearMaterial`, a physical material of
    no colour, its shine added whole (premultiplied alpha, with Three's own premultiplying left
    out) over what shows through as much as it is see-through; Baller fits it to `EyeCornea`.
    `TracedScene` now shows what is behind a clear surface as much as it is see-through,
    untinted (1 − opacity), as alpha blends it. Probe: a cornea's brightest pixel 354 against 267
    before; the iris through it 49 against 62 (no more 2 % of the cornea's own white).

17. Real-time tracing lights what is off the screen by its picture's mean colour too:
    `TracedScene.meanColourOf` (the bytes of a data texture, or a picture a canvas draws small,
    16×16, as linear light), laid in a 256-texel picture `SceneTracer` reads by the picture's
    index. Off the screen, the red jersey bounces red and the turf green, not white. Compiled and
    drawn in the pane's page, no errors.

18. A photograph no longer starts over right after it starts: `Photo.moved` takes two numbers
    of a view apart by at most a millionth of a millionth of the larger as the same, as a camera
    worked out anew to the same place is.

19. Thin skin lets a sun behind it through, in the game, as Jimenez and others work it out
    (2010): `SkinShading` reads how deep under its lit side a point lies from the sun's shadow
    map, a millimetre at a time by comparing, up to 8 mm, and lets through `Skin.transmitted` of
    that thickness, falling on its far side. It is a node of its own (`Through`), as Three makes
    the shadow map only while the light's shadow node is set up, in the same build: it sets that
    node up first, then reads the map. Skin is drawn into the shadow map with the side it is
    drawn with (`shadowSide = side`), where Three draws the other side, which put the point
    itself in the map and made every thickness zero. What it lets through is not dimmed by the
    lit side's Fresnel (the half vector of a light straight behind is no way at all, and dimmed
    it fortyfold). Probe, a slab of skin, sun of 3 straight behind: 2 mm thick gives red 65,
    green 1 (a standard slab lit from the front by 0.28, what 2 mm lets through, gives red 65);
    50 mm gives black; the lit side is as before (197, 174, 156). A skinned, double-sided skin
    with PCF shadows and three kinds of lights compiles without errors.

20. Baller's sun casts shadows as far as the goals, in cascades, as Three's `CSMShadowNode`
    casts them: four 2048² maps along where the camera looks, out to 80 m, split as Three's
    "practical" split has it, blended where they meet (`fade`). Before, one map covered ±4 m
    about the middle of the pitch, so she lost her shadow walking away and the goals had none.
    The shadow camera now reaches 150 m deep, so the bias is −0.00005 (as many millimetres as
    −0.0005 over 15 m was), each farther cascade's more, as CSM scales it. Skin's translucency
    reads the cascade nearest the camera (`CSMShadowNode.lights[0]`), through the shadow's own
    matrix. Probe: boxes 5 to 40 m from the camera all cast a shadow (84 of 228 lit); the skin
    slab under cascades gives the same as under one map (65, 1, 0; 50 mm black).

21. A clear coat, as Three's physical material lays one (`clearcoat`, `clearcoatRoughness`), now
    in the photograph too: `Clearcoat.ts` (a GGX shine with Schlick's Fresnel from 0.04, what is
    under it dimmed by 1 − coat·F(n·v), as Three dims it); `TracedScene` gathers it into an
    eleventh group (`PLACED` 40 → 44); `PathTracer` and `Photo` light it by each sun and follow it
    as often as it reflects where it is seen, so what is under it, followed the rest of the time,
    carries what it would bare. Tests: a sun mirrored off a black coated floor, nothing bare; a
    sky alike all round sends back 0.03–0.06 off a black coated floor head on, more at a glance,
    and about all of it off a white one. In the pane's page the photograph, one sample: a black
    coated ball's rim 143 against 70 bare; no errors. Baller's ball is coated (1, roughness 0.15
    over 0.45), as a match ball's polyurethane shines. (`04-game-cascaded-shadows.png`)

22. Baller is developed on AgX (`Three.AgXToneMapping`, Blender's), not Khronos PBR Neutral.
    Neutral takes off nearly all of the weakest channel in the darks (its toe: x − 6.25x² of
    the least channel, below 0.08), so skin in the shade lost its red: a face at (0.029, 0.05,
    0.038) linear came to (0.006, 0.03, 0.017), green. With AgX the face reads (40, 52, 38)
    against (10, 34, 7). (`06-game-face-backlit.png`, `07-game-front-agx.png`)

23. The sky worked out wavelength by wavelength (`Sky.WAVELENGTHS`, 17 from 390 to 710 nm), as
    Bruneton's reference does: Rayleigh as 1.24062e-6 λ⁻⁴, his ozone cross-sections and solar
    spectrum, shown through the CIE 1931 observer (`Sky.shown`) into linear sRGB, balanced to the
    noon sun as before. The ground's colour becomes a smooth reflectance of three bumps that
    shows that colour under the noon sun. Three wavelengths taken as red, green, and blue made
    the sky bluer than it shows. Costs ~1.3 s at load (from 0.22 s); the tables are read once a
    point into buffers.

24. Baller's air as hazy as a usual clear day (`haze: 20`, an aerosol optical depth of ~0.1):
    `haze: 1` is Bruneton's air, 0.005, as clean as high on a mountain. The sky lights a surface
    facing up (0.73, 1, 1.58) as shares of green, about daylight at 15,000 K, and about a quarter
    as much as the sun does. A wall facing away from the sun is lit (0.39, 1, 1.06), half by the
    sky and half by the sunlit turf; one facing the sun (0.61, 1, 1.05); one facing the turf
    below (0.25, 1, 0.24).

25. Real-time traced light no longer counts the sky all round twice. Three lights what is
    drawn by the environment already, the green sunlit ground below the horizon among it; the
    traced light added what the rays met on top, so the turf lit a face from below about twice.
    Now what the rays meet replaces the sky that way, as much of it as the drawing let reach:
    `(Σ met − reaching × kept × Σ sky) / rays`, where `kept` is the drawing's own ambient
    occlusion (`Drawn.kept`, GTAO's picture, or all where there is none), as traced reflections
    replace the sky too; the whole kept at or above none. A first try took away the whole sky,
    more than the occlusion had left of it, and turned the ball's shaded underside purple
    (40, 38, 56); now it is (34, 50, 46). What a ray meets off the screen is lit by the direct
    lights too, each through a ray toward it (`directFrom`, shared with traced shadows), where
    before it had only the ambient light: `SceneTracer.directLights` lays out lights a shadow
    map shadows as well, marked, so traced shadows still leave them to their maps. Probes, a
    grey board 1.6 m over the turf, occlusion off: traced (0.0273, 0.0865, 0.0467) against drawn
    alone (0.0273, 0.0887, 0.0482), where before it was (0.0273, 0.0953, 0.0497); a red glowing
    wall still reddens a board beside it (red 0.155 against 0.034).
    (`09-game-gi-replaces-sky.png`, `10-game-gi-as-much-sky-as-drawn.png`)

26. Exposure metered as a camera meters it (`Exposure.ts`, `Viewport`'s `exposure` option):
    the graphics device adds the lit picture up before it glows or is mapped to the screen's
    colours, each point's brightness in stops weighed toward the middle of the frame, into 64 ×
    64 texels and then one, read back once a frame without waiting; `Exposure.targetOf` aims to
    show that average as 18 % grey (ISO 2720), `Exposure.adapted` comes to it in about 0.7 s,
    the gap shrinking by e, however the frames cut the time, and the result is Three.js's own
    `toneMappingExposure`, which a photograph reads as it starts. Probes: a card of 0.09 fills
    the frame, exposure 2.001; 0.18, 1; compensated +1, 4.002; a bright patch in the middle of a
    dim card weighs more than its share. Baller meters with the defaults: her shaded face (34,
    41, 27) is now (68, 77, 56), the sunlit turf (89, 126, 84) now (112, 147, 105).
    (`11-game-metered.png`) Then a stop more (`compensation: 1`), as a photographer opens up
    for a face against the sun: face (85, 97, 78), turf (145, 178, 136), sky (201, 211, 219).
    (`12-game-metered-plus-one.png`)

27. White balanced as on a grey card held about the middle of the frame (`WhiteBalance.ts`,
    `Viewport`'s `whiteBalance` option): what the picture shows there over what its surfaces are
    painted (the `diffuse` picture, drawn for it too) is the light falling there, read in a spot
    a twentieth of the frame wide by the same summing as exposure; `WhiteBalance.balanceOf` finds
    the nearest black body's temperature (Krystek's locus, 2,000–15,000 K) and takes out its tint
    as far as a camera's does (0.02 in the CIE's 1960 chromaticity); `matrixOf` shows that light
    white by Bradford's chromatic adaptation, as bright as it was; it adapts in about a second,
    in mireds. The matrix turns the picture last, before its colours are mapped, and a
    photograph takes it as it starts (`Viewport.balance`, `Developing.balance`). Probes: a grey
    board under a 3,000 K light shows (0.552, 0.266, 0.084) unbalanced and (0.314, 0.314, 0.314)
    balanced; under 9,000 K, (0.314, 0.314, 0.314). Baller balances so: her shaded face (85, 97, 78) is now (87, 78, 60), skin; the sunlit turf, balanced for the shade, warms to (162, 173,
    133), as a photograph balanced for a face in the shade warms what is in the sun.
    (`13-game-white-balanced.png`)

28. A look within AgX (`Look.ts`, `Viewport`'s `look` option): AgX as Three.js's
    `agxToneMapping` maps light, written out again (`Look.agx` on the processor, `Look.agxNode`
    on the device), with an ASC CDL and a saturation graded in its laid-out stops after its
    curve, as the minimal reference AgX shaders grade theirs; `Look.punchy` (power 1.35,
    saturation 1.4) and `Look.golden`. With a look, the viewport puts its picture out itself
    (`outputColorTransform` off, `renderOutput` with no tone mapping after it); a photograph is
    graded so too (`Developing.look`). Probes: with no look, five colours come out byte for byte
    as Three's AgX does; with Punchy, byte for byte as `Look.agx` works them out: grey 0.18 at
    88 rather than 128, 0.03 at 14 rather than 50, a sunlit turf's (0.05, 0.2, 0.04) at
    (0, 94, 0) rather than (83, 129, 69). In Baller (`14-game-punchy.png`): the jersey full red
    (75, 22, 21), the shadow on the turf deep (14, 41, 11), the turf (128, 144, 77), her shaded
    face warm but ochre (63, 55, 28), the sky a little lavender (194, 187, 202).

29. Baller shot as a broadcast camera shoots a match: balanced for the sun (no white balance
    metered; the sky is balanced so already), exposed for the pitch as it meters about the
    middle of the frame with no compensation, graded Punchy. The first second after a reload,
    before the metering is read, showed it nearly so, and it read as a match does: a full green
    pitch, a blue sky, a deep red kit. Her face in the shade stays as dark and green as the
    shade is, as on a broadcast. Metered white balance and compensation stay in the engine for
    games that want a portrait's look.

30. The kit's sheen tinted as it is painted, and fainter (`ClothShading.Told.colour: 'Painted'`,
    0.2 rather than a white 0.5): a white sheen is velvet's, whose fuzz scatters white, and laid
    a milky pink veil over her red jersey, brightest where it is seen at a glance; a polyester
    knit's fibres scatter light their own colour. Three draws it with the material's colour and
    picture as its sheen's (`sheenColor`, `sheenColorMap`); a traced scene marks such a sheen
    (`Placed.sheenPainted`, in the eleventh group) and keeps its colour as a share of the
    surface's own, which `PathTracer` and `Photo` multiply by the colour where a ray meets it.

31. A photograph develops at once again. Until its first pass was followed, it drew the whole
    game every frame instead (traced scene, occlusion, bloom, metering), and its batches, sized
    by how long a batch took from being sent to being read back, counted that drawing too:
    they shrank to a single row and never grew, so the first pass of a 2048-wide canvas took
    minutes and the count stood at 0. Now nothing else is drawn while the first pass is
    followed; the canvas keeps what the viewport drew last, and it is drawn only while the
    camera moves. Besides: the photograph's kernel takes the scene's lights, the canvas's size,
    and its pictures' count as uniforms, so its code is the same for every photograph and the
    browser compiles it once (cold, it took ~20 s); `Photo.warm` follows a single path and
    smooths it as the page settles, so the kernel and the denoiser are compiled before the
    first photograph (Baller warms 2 s after it loads); and a scene's gathering is kept between
    photographs (`gatheringOf`), so the pitch and its grass are laid out once (1.6–2 s, then
    0.2–0.3 s). A pad's analogue buttons read nothing while they rest within 5 %
    (`Controls.button`'s `rests`), the rest of their travel stretched to a full press, as a
    stick's dead zone does: a trigger at half now reads 0.474.

32. A portrait for a final render (Baller's G, or Options): the help hidden, her gaze far away,
    up into the sky and aside (`Gaze` demand, `lookingAt`), the camera before her from a little
    to her left, from her waist to above her head through an 85 mm lens (`Camera.portraitOf`),
    and the sun turned onto her face from before her, a little from the camera's side, 35° up
    (`Camera.portraitSunOf`, the sky worked out anew); a portrait's photograph takes 256
    samples; every strand of her hair is drawn, in development too.

33. Eyes in a photograph keep their irises: the denoiser was guided by what the camera first
    met, a cornea, nearly white and smooth, and smoothed the iris's light under it and painted
    it the cornea's white, milky. Now it is guided by what lies behind what is clear, on a way
    gone straight through it. And what is clear reflects as often as Schlick's Fresnel says
    (4 % head on), and lets through the rest, on both tracers, rather than half and half.

## Found by a review and by probes, and fixed

A second agent reviewed the night's rendering code (read only); numeric probes in the pane's page
then compared the photograph on the graphics device against `PathTracer` on the processor.

- **The photograph's random numbers were not random enough — since before tonight.** `next()`
  assigned the seed and returned an expression that read it _where it was used_, so
  `vec3(next(), next(), next())` was three equal numbers (pixel jitter, GGX and hair sampling, the
  matte bounce, the lens, the sun's disc), and its numbers were each a hash of the one before.
  Now each number is kept as it is drawn (`toVar`), and drawn as PCG draws it (an LCG state,
  permuted for output, never fed back). Every photograph should converge truer, not only skin.
- **Skin came out green in the photograph**, then red-poor: the walk's spectral weights have a
  heavy tail (a walk now and then carried 350 times the mean red), which a picture's 255 cuts
  off. Each step's colour is now chosen as the walk still carries it, as Cycles does
  (`Subsurface.choosingOf`); on the CPU the red each walk carries spreads less than twice its
  mean. A skin sphere: photograph 198, 167, 143 against the CPU's 202, 169, 146.
- **Clear surfaces blocked the sun in the photograph** (the iris under a cornea got no sun):
  `TracedScene.Meets` gained `'Opaque'`, everything but what is clear, for the photograph's
  shadows.
- **The walk under skin could step out unnoticed**: hits nearer than 0.1 mm were passed by, as on
  any surface; inside the medium a walk starts on no surface, so it now meets any surface ahead
  however near (`Subsurface.NEAREST`, a `nearest` for `trace`, `traceFacing`, `TracedScene.trace`).
- **The ball's picture lay upside down and its seams' green tilted the wrong way**: `Ball.placeOf`
  now matches Three's sphere (tested against its own uvs), and its seams dip as the turf's do.
- **The game's tracing took clear surfaces for white walls**: what is clear is gathered only
  when asked (`GatheringOptions.clear`), as the photograph asks.
- Smaller: the walk's first step about the surface as it is, not as a relief tilts it; a
  picture's mean colour not kept before its image is at hand (an image still loading).

## How it was checked

Every step: a test written first and seen to fail, then passing; `vp check` clean; the whole
repository's tests passing (1229 at the last full run). The page was hidden from 23:00 on, so
nothing was looked at; instead:

A numeric probe of the game's skin (a white sphere 8 cm round lit from its side, a row of pixels
across the terminator): skin is redder just past the terminator than a standard material, as
little as physics says for so gentle a curve; the photograph's random walk carries it fully.

**Compiled and run on the graphics device, while the page was hidden** (23:29): in the browser
pane's page, the engine's own modules imported through Vite, a scene of a skin sphere, a cloth
sphere with a sheen, a clear pane, a turf floor (a data texture), lit by `Sky.atmosphere`:
the game's materials drawn, a photograph through a lens followed to 4 samples, and a viewport
with scene ray tracing drawn 6 frames — no WGSL or WebGPU error, and the photograph's samples
went up. Not looked at yet.

**A numeric probe of everything together** (sky, sun, turf, blades, lines, goals, the ball's
panels, a skin sphere, a cloth sphere with a sheen, a clear pane; MSAA, AO, scene ray tracing,
bloom; drawn into a canvas off the page's edge and read back as numbers, not as a picture):
no black and no blown pixels, no WebGPU errors; and the game and its photograph (8 samples,
through a lens, glowing) agree band by band:

| band       | game          | photograph    |
| ---------- | ------------- | ------------- |
| sky, top   | 110, 155, 180 | 111, 156, 181 |
| middle     | 49, 94, 41    | 47, 93, 40    |
| turf, foot | 37, 99, 41    | 39, 101, 44   |

## In the morning, in this order

1. Bring the browser pane up (or open the game in Chrome) and look: screenshot the game and a
   photograph into `docs/photorealism-progress/`, and walk the list below.
2. A Performance trace of the game with everything on (scene ray tracing, AO, bloom, blades).
3. Decide: AgX tone mapping (Blender's) against Neutral; `Sky.SUNLIGHT` and exposure now that
   the sky lights 10–20 % of what the sun does.
4. Then the rest of "To discuss" below.

Not done: contact-hardening shadows for the sun (PCSS). At Baller's scale the sun's penumbra
is about 1 cm per metre of distance, about two texels of its 2048² map, which Three's PCF
already blurs; it would show only on long shadows, so it waits until one is seen to be wrong.

## Waiting to be seen on screen

Everything from step 2 on: skin, sheen, depth of field, turf, the sun's soft shadows, clear
corneas, reflections without the sky twice, bloom, the pitch's lines and goals, the ball's panels
rolling, grass blades. The first thing to do in the morning is to look, and screenshot each into
`docs/photorealism-progress/`.

## To discuss in the morning

- **Own temporal accumulation instead of Three's `temporalReproject` + `recurrentDenoise`.**
  Three copies the pass's depth into a single-sampled texture for history; with MSAA the pass's
  depth is itself multisampled (`primarySamples = 4`), the copy is invalid in WebGPU, every
  history was rejected. Ours keeps its own depth in a half-float target, at the traced
  resolution, and works with any antialiasing. Velocity MRT is now on for any scene tracing.
- **Daylight white balance in `Sky.atmosphere`.** Sky and sun are divided by what the air lets
  through with the sun overhead, so a noon sun is white, as a camera set to daylight shows it.
  Unbalanced, a 60° sun is visibly yellow (b/r ≈ 0.78).
- **`Sky.SUNLIGHT = 4`** is an arbitrary scale (sunlight with the sun overhead, as a directional
  light's intensity), chosen to keep Baller's exposure near what it was. Physically the sky now
  lights ~10–20 % of what the sun does, so shadows are much darker than with the grey gradient.
- **Atmosphere costs ~220 ms on the main thread** at load (256×128 picture). Could move to a
  worker or be cached if a game changes the sun often.
- **The browser pane stops drawing when the display sleeps or the window is occluded**, even
  with the Mac awake (`document.visibilityState` turns `hidden`, one frame in 2 s). Overnight,
  steps are verified by tests and type checks; screenshots only while the page is visible.
- **Which material is skin is told by the game, by name** (`'Human.body'`), as
  `SkinShading.fit(model, isSkin)`. Hair is told by the model (`extras.hair`); skin could be too
  (`extras.skin` on the material, with its scattering radius), once the model is reworked.
- **Pre-integrated skin integrates the profile along a line** (1D Gaussians, `1/sqrt(2πv)`), as
  Penner's own code does; the 2D profile sliced along the ring gave almost no red at the
  terminator (0.002 instead of 0.013 for a nose 1 cm round, 5° past the terminator).
- **The photograph's sheen dims what is under it by the sheen's true albedo**, not Three's fit:
  with Neubelt's shadowing a smooth sheen sends back far more at a glance than Three's fit says
  (0.40 against 0.17 at roughness 0.3, 75°), so a white surface under it sent back 1.23 of what
  reached it. The game keeps Three's own (slightly too bright at a glance).
- **The order changed after cloth**: depth of field in the photograph and a pitch texture before
  steadied reflections; the scene has few smooth surfaces, so reflections show least.
- **Metres are assumed** where the engine turns millimetres into the scene's units: skin's
  scattering radius (`SkinShading`) and a lens's aperture (`Photo.apertureOf`).
- **What is clear is told by opacity**: a see-through material at most 0.05 opaque with no
  picture is traced as clear glass. Three's own `transmission` would say it better, but the
  model's cornea is alpha-blended, and drawing transmission costs the game a pass.
- **Aerial perspective skipped**: the air near the ground dims light by about 1.6·10⁻⁵ per metre,
  3 % over the 2 km pitch; the sky's ground below the horizon already has it.
- **A test changed with the physics**: with the sun a disc, the skin cube's plain side gets a
  little of the sun peeking over its edge (0.00026), so it is no longer exactly dark.
- **`Interpolate` gained `interpolate: 'turn'`**: a quaternion annotated so turns between two
  steps by slerp, of length one all the way (field by field it would not be). `BallTurn` uses it.
- **The grass blades do not follow her**: they grow in a fixed square about the middle, since a
  blade's colour comes from where the pitch lays its picture beneath it, and moving the square
  would slide the stripes with it. Following her would need the blades coloured where they stand
  in the shader (a world-space `colorNode`), which the photograph's gathering does not read.
- **Clear surfaces are told by the game** (`ClearShading.fit`), as skin and cloth are; the model
  could say it itself (an `extras` flag, or `KHR_materials_transmission`).
- **Not measured: what it all costs.** In the hidden page the graphics device's timings came out
  meaningless (scene ray tracing in under a millisecond at 1280×720), so the game's frame time
  with everything on wants a Performance trace from you, as before.
- **The real-time tracer's ambient units, fixed** (from before tonight): ambient and hemisphere
  lights lit what is off the screen by colour × intensity, where Three and `PathTracer` give back
  colour × intensity / π. Now over π too, so games lit by them (such as the horde) bounce π times
  less light off what is off the screen than they did, as much as Three draws it on the screen.
- **Skin casts its shadow with its lit side** (`shadowSide = side`) for its translucency to read
  the thickness. Three draws the other side to keep shadow acne off lit surfaces; Baller's sun
  has a bias (−0.0005) and a normal bias (0.02), so none showed in the probe, but it wants a look
  at the face in the game.
- **The grass blades were black in the game**: Three turns a double-sided surface's normal
  around on its back unless the material says how it faces; the blades now face as their
  geometry does (`normalNode = normalViewGeometry`), lit alike on both sides as a thin blade is.
- **`ColorManagement.toWorkingColorSpace` is now `colorSpaceToWorking`** in Three r186;
  `TracedScene.meanColourOf` uses the new name.
- **Four shadow maps instead of one.** Cascades cost four shadow passes of what casts a shadow
  (her, the ball, the goals; the blades cast none). Fewer cascades, or smaller maps for the far
  ones, if the trace says the shadows cost too much.
- **Tests time out under load.** With the machine busy (another session, the pane's probes),
  five slow tests (Baller's stories and scene, the sky's ground) once ran past their time; alone,
  and in the whole suite again, all pass.
- **The coat follows the surface's relief in the photograph.** Three lays its coat along the
  surface as its geometry faces (`clearcoatNormal`, without the base's normal map); the
  photograph lays it along the relief, as one frame serves both. On the ball the seams dip under
  the coat too, which a real ball's coat does as well; a second frame would match Three exactly.
- **The photograph is very slow in the pane's page with the game running**: one sample of a
  64×64 picture took 30 s while the game drew beside it (the machine's load was 24–30, Blender
  among it). It wants a trace with nothing else running before anything is changed.
- **Is AgX's paler look wanted?** AgX keeps the shade's colour but desaturates and lightens the
  whole picture against Neutral; Blender offers "Punchy" looks over it. Three has none; a look
  would be our own curve.
- **The atmosphere takes ~1.3 s at load.** It could be worked out in a worker, or kept, as the
  sun in Baller never moves.
- **Occlusion now darkens twice in tight corners.** The traced light already takes from what
  is shown where what a ray meets is darker than the sky; `occlusion` darkens near surfaces on
  top. Its default (1) may want lowering once the game is looked at.
- **Probes must let time pass between frames.** Rendering frames back to back in a probe never
  showed the traced light; with 50 ms between them it shows.
- **Skin in the shade reads olive, and that is the light, not a fault.** Her skin (the model's
  `SkinColour`, on average (0.308, 0.155, 0.095) linear) on a side facing away from the sun is
  lit (0.39, 1, 1.06), half sky and half sunlit turf, so it shows green above red under a camera
  balanced to the sun, as a probe without tone mapping confirms (0.023, 0.032, 0.023). What
  would show it as skin is a camera's own choice: white balance and exposure.
- **The whole picture reads pale.** AgX without a look, a stop of compensation, and the turf
  warmed by a balance for the shade add up to a hazy, low-contrast frame. A look over AgX (as
  Blender's "Punchy") or less compensation would bring contrast back; a decision for the eye.
- **Punchy over a balance for the shade.** Her face turns ochre (Punchy's saturation on skin
  already warmed by the balance) and the sky a little lavender (the balance takes the turf's
  green tint out of the light on her, and so adds magenta to the rest). Less saturation in the
  look (1.2), or less tint taken out by the balance (0.01), would temper both.
- **Masked and blended pictures are alpha-tested in the photograph now (not yet seen on
  screen).** `TracedScene` gathers a material's cut in the last number of a placed shape: a
  masked one (`alphaTest`) as the least its picture's alpha must be, its cutoff over its
  opacity; a blended one (`transparent` or `alphaHash`, asked for by `seeThrough`) as minus its
  opacity. `TracedScene.trace` and `SceneTracer.trace`/`traceFacing`, told of the pictures by a
  `Cutting`, pass a triangle by where its picture cuts it away: masked by its cutoff, blended
  by a chance, as hashed alpha does. The photograph cuts its camera's paths and its sun's
  shadows so; the walk under skin and the game's own traced light do not (the game has no
  pictures on the device; a masked card stays a solid sheet in its traced shadows and light).
  Open: the picture layers are drawn through a canvas, which drops a texel's colour where its
  alpha is nothing, so a mask's edge is filtered toward black; dilating the colour into the cut
  away texels would mend it. `PathTracer` (the CPU tracer) has no pictures and cuts nothing.
- **Her eyes glowed.** Her model's eye material (`Human.high-poly`) gives off 0.2 of its own
  picture, as MPFB exports it, so in the shade under her brows her eyes were lit from within:
  flat, milky grey sclera with no shadow of the lid. Baller's view now takes the glow out; her
  eyes are lit only by what falls on them.
- **The denoiser's guides were the last path's, not every path's.** A pixel a strand, an
  eyelash, or a blended surface covers in part was guided by whichever the last path met, and
  smoothed only with neighbours guided alike, so a 60 µm strand could come out a dark line two
  pixels wide. The guides (colour, facing, how far, brightness squared) are now averaged over
  every path, at half precision, four numbers a pixel as before, as OIDN and SVGF take theirs.
- **Open: a red, grainy band under her jaw in the portrait.** Likely walks under her skin from
  the shaded underside of her jaw that leave through her sunlit neck: right on average, but rare,
  so bright and grainy. To be looked at once a photograph with the averaged guides is seen.
- **Her hair came out a dark helmet with spikes in the photograph.** The shader met a strand by
  squares of how far the ray started from it, metres, against a hair's width squared, 9·10⁻¹⁴
  m²: in 32-bit floats the width was lost in rounding, so every 60 µm strand was met as if a
  millimetre thick, the hair an opaque shell lit only by the sky, and rays nearly along a strand
  met it far beyond its ends. A link is now met from where the ray passes its middle, so every
  number is as small as the link, on the device and in `TracedScene` alike.
- **The denoiser kept dark pixels on her skin.** A pixel whose few paths all came back dark had
  no variance, so no neighbour was ever alike enough to smooth it. How far a pixel may stray is
  now smoothed over the 3×3 pixels about it before it steers each blur, as SVGF does.

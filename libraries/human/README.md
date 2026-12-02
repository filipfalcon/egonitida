# @egonitida/human

A photorealistic adult woman and man for any project on the engine, built in Blender 5.2 with MPFB 2.0.18 from MakeHuman's base mesh, targets and system assets. The package is the scripts that build the model (`blender/`), the names of what its files hold (`Human`), and a test that reads the files with the engine's own readers. The files themselves are never committed: a project downloads a release of them into a folder of its own, or builds its own.

## Using it

A project downloads the files of a release into a folder of its own and imports them from there, through the engine's Vite plugin:

```
gh release download human-v<version> --repo filipfalcon/egonitida --dir models/human
```

```ts
import { Human } from '@egonitida/human';
import bones from '../models/human/woman-lod1.glb?bones';
import joints from '../models/human/woman-lod1.glb?joints';
import url from '../models/human/woman-lod1.glb?url';
import hair from '../models/human/woman-hair-long-lod1.glb?strands';
```

A cut or a pubic style is a file of its own on the figure's skeleton: load both, and put the hair on the figure with `Wearing.wear` of `@egonitida/client`. Fit the figure with `Posing.fit`, `Hairing.fit`, `SkinShading.fit` on `Human.SKIN` and `ClearShading.fit` on `Human.CORNEA`.

**A project's own parameters** are its own code. It turns them into the model's keys (`Human.Key`), the bones' anatomical motions, and the fields where garments' edges fall, at whatever values it chooses: a game's "large breasts" is `breasts-incr` at a value of its choosing, its stoop a share of `flex` on each `spine_0n`. Nothing of a project is built into the model. Where a project needs geometry the default build lacks, such as another cut, another eye color or a different mass, it builds its own files from a settings file (below).

## Building it

```
blender --background --factory-startup --python blender/human.py -- woman models
blender --background --factory-startup --python blender/human.py -- man models
blender --background models/woman.blend --python blender/export.py -- models
blender --background models/woman.blend --python blender/renders.py -- models/renders
HUMAN_MODELS=<folder> npm test -- libraries/human
```

- `blender/human.py` makes the body, its keys, its skeleton and everything on it from `blender/settings.py`; `finish.py`, its second half, makes the hair, the close-up body and the source file; `export.py` then makes the exports. A build takes about two minutes a sex. `HUMAN_FAST=1` leaves out the hair and the levels of detail.
- A settings file, given as the third argument, is a JSON object whose keys replace the defaults in `settings.py` whole, for both sexes or, under `woman` or `man`, for one. A key `settings.py` lacks is refused, and so is any age below 25, the fully grown body as made: `ADULT`, 0.5 as MakeHuman counts age. The settings a source was built from are kept in it, for the renders and for building it again.
- **Figures.** With `figures` set to a folder of `<sex>.figures.npz`, the body as made is the anatomy's `fit` figure: its trunk shaped round the median anatomy of lean, fit adults, its spine as deep under the back as the anatomy puts it and its hip joints as far apart as the femurs' heads; the woman's other figures are keys. `anatomy/inside.py`, given the file as its last argument, writes each figure into it from a body built without figures.
- `blender/export.py` makes the exports from a built source again, in seconds, without building it.
- `blender/anatomy.py` makes the skeleton anatomical and writes the joints, flesh, touch points and corrective shapes; `blender/hair.py` makes strands.
- `blender/renders.py` photographs a built source in Cycles. Its sets are `look`, `closeups`, `poses`, `bends`, `options`, and `hair`, which photographs each cut alone and runs alone. `HUMAN_SAMPLES`, `HUMAN_SIZE`, `HUMAN_CUT` and `HUMAN_PUBIC` set the samples, the longer side, and the cut and pubic style shown, `none` for none; `HUMAN_SHOW=base` photographs the body as made rather than subdivided.
- `src/Human.test.ts` reads every file with `Bones`, `Joints`, `Touches`, `Strands` and `Clips` of `@egonitida/vite-plugin`, and checks every name `Human` gives. It passes over files not there.

**Nothing is done by hand.** Every step is in the scripts.

## What is built

Per sex, about 300 MB; the counts are the woman's. The figure's files carry no hair.

| File                        | What                                                                                  | Triangles | Strands          |
| --------------------------- | ------------------------------------------------------------------------------------- | --------- | ---------------- |
| `<sex>.blend`               | The source: Cycles materials, pictures packed, every cut as hair curves, `BodySculpt` |           |                  |
| `<sex>.glb`                 | Close up: the body subdivided once, every part                                        | 117,556   |                  |
| `<sex>-lod1.glb`            | The body as MakeHuman's base mesh, every part                                         | 37,288    |                  |
| `<sex>-lod2.glb`            | MakeHuman's low proxy (`female1605`, `male1591`) and the eyes                         | 4,228     |                  |
| `<sex>-hair-<cut>.glb`      | `long`, `bob`, `ponytail`, `short`, `cropped`                                         |           | 29,600 to 41,584 |
| `<sex>-hair-<cut>-lod1.glb` | A quarter of each cut's strands                                                       |           | 7,400 to 10,396  |
| `<sex>-hair-<cut>-lod2.glb` | A sixteenth of each cut's strands                                                     |           | 1,850 to 2,599   |
| `<sex>-pubic-<style>.glb`   | `strip`, `trimmed`, `natural`                                                         |           | 2,425 to 9,440   |
| `<sex>.joints.json`         | The joints, flesh and corrective shapes                                               |           |                  |
| `<sex>.keys.json`           | Every key and what it is made from, the viseme and expression recipes, the regions    |           |                  |
| `<sex>.sizes.json`          | Each export's size, triangles and strands                                             |           |                  |

**Two files, one topology.** A woman and a man are two files because their skeletons differ: the joints stand elsewhere, the segments weigh differently (de Leva's female and male tables), and the engine forbids morphing lengths. Both come from the same base mesh in the same vertex order with the same key names, so anything made for one fits the other.

## Skeleton

MPFB's `game_engine_with_breast` rig, made anatomical as `docs/anatomy-notes.md` describes: 74 bones, each with `extras.joint`, 26 with `extras.flesh`. Added to MPFB's: `spine_04`, `neck_02`, `scapula`, twist bones (`upperarm_twist_01`, `lowerarm_twist_01`/`_02`, `thigh_twist_01`, `calf_twist_01`), `subtalar`, `jaw`, `eye_l`/`_r`. The breasts' bones hang from `spine_03` as `chain` joints.

- **Rest pose:** MakeHuman's, arms about 45° out from the body with the elbows a little bent, each leg about 6° out, feet on the ground at the origin, facing +Z in glTF, Y up, metres.
- No constraints, no drivers, no animation; the project moves the root. Four influences a vertex at most, none unweighed.
- Toes are one bone a foot (`ball`), enough for heels; single toes are not rigged. Heels tip the foot by `dorsiflex` down on `foot` and `extend` up by the same on `ball`, so the toes stay flat.

## Keys

All are relative, at 0 as made, and on `Body` at every level of detail. Other meshes carry only the keys that move them (`<sex>.keys.json`, `carried`).

| Key                                   | What it does                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build-decr`, `build-incr`            | Slight at `decr` 1, MakeHuman's heaviest at `incr` 1; the man's `incr` adds a belly and a fuller waist                                                    |
| `fit-decr`, `fit-incr`                | No muscle at `decr` 1, athletic at `incr` 1                                                                                                               |
| `build-<decr\|incr>-fit-<decr\|incr>` | What build and fitness do together beyond each alone: weigh each by the product of its two keys' weights                                                  |
| `age-incr`                            | 0 the body as made, 25 and fully grown unless its settings make it older, 1 MakeHuman's oldest; a senior is about 0.6. There is no key for anyone younger |
| `pregnant`                            | A pregnant belly at 1                                                                                                                                     |
| `breasts-decr`, `breasts-incr`        | The woman: flat at `decr` 1, larger by `incr`. The man: flat as made, a woman's breasts laid on his chest by `incr`. The woman alone has `decr`           |
| `implants`                            | Each breast drawn round, high and symmetric, as after surgery, at whatever size the breast keys give; it adds no volume of its own                        |
| `nipples-decr`, `nipples-incr`        | The nipples drawn in or out; `decr` 1 flattens them but leaves the areola in the skin's picture                                                           |
| `penis-decr`, `penis-incr`            | On the mesh `Penis` alone                                                                                                                                 |
| `face-<unit>` (34)                    | MakeHuman's expression units; visemes and expressions are recipes of them in `<sex>.keys.json`                                                            |
| `figure-slim`, `figure-thick`, `figure-curvy` | The woman built from figures alone: slim, slim with full hips, buttocks and thighs, and curvy, each shaped round the anatomy                    |
| `fix-<bone>-<motion>-<angle>` (21)    | Corrective shapes, named in `extras.correctives`, weighed by `Posing`: shoulders, elbows, wrists, hips, knees, ankles, the spine, the neck                |

**Height is not a key.** The engine's shaping notes forbid morphing lengths, so proportions are `Shape` dials on the bones, `Human.PROPORTIONS`, each nothing as made, from -1 to 1. A project shapes the model by them with `Shaping`, stands her bones by them with `Shape.standing`, and places what rides her bones, such as her hair, from `Shape.shaped` bones. Height overall is the project's to scale.

| Dial        | What it draws out, by a whole                                                   |
| ----------- | ------------------------------------------------------------------------------- |
| `legs`      | Thighs and shins, 8%; the pelvis raised as much, so she stands on the ground    |
| `arms`      | Upper arms and forearms, 8%                                                     |
| `torso`     | The spine, from the pelvis to the base of the neck, 8%                          |
| `neck`      | The neck, 15%                                                                   |
| `shoulders` | The collarbones, 12%: about 3 cm broader across the shoulders                   |
| `pelvis`    | How far apart the hip joints stand, 10%: about 2 cm, the legs carried with them |
| `hands`     | The hands, fingers and all, grown 8%                                            |

Feet and head have no dial yet: a foot drawn out from the ankle sinks its toes into the ground, and strands follow where bones stand but not how much they grow.

## Parts

One skinned mesh each: `Body` (materials `SkinBody`, `SkinFace`, `SkinLimbs`), `Eyes`, `Cornea`, `Brows`, `Lashes`, `Teeth`, `Tongue`, `Penis`; and in each hair file, `HairGuides` and `HairStrands`. The cornea is MakeHuman's own clear shell over the eyeball, split off and given a clear material of IOR 1.376; the eyeball's material is MakeHuman's `Human.high-poly`.

## Where garments' edges fall

On `Body`, as float attributes, so a project cuts a garment at any length:

| Attribute     | Meaning                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `_ARM`        | 0 at the shoulder joint, 0.5 at the elbow, 1 at the wrist; -1 off the arms |
| `_LEG`        | 0 at the hip joint, 0.5 at the knee, 1 at the ankle; -1 off the legs       |
| `_WAIST_DOWN` | Metres below the natural waist                                             |
| `_NECK_DOWN`  | Metres below the base of the neck                                          |
| `_THROAT`     | Metres from the pit of the throat                                          |

The source also holds them as vertex groups at common lengths, each holding what the garment covers: `sleeve-short`, `-elbow`, `-long`; `top-cropped`, `-waist`, `-tunic`; `skirt-<length>` at the settings' `skirts`; `legs-short`, `-bermuda`, `-capri`, `-cropped`, `-full`; `shaft-ankle`, `-calf`, `-knee`, `-over-knee`, `-thigh`; `neckline-crew`, `-v`, `-scoop`. The UV layout is MakeHuman's one atlas.

## Nodes

- **Worn:** `attach-glasses`, `attach-earring_l`/`_r`, `attach-headwear` (on `head`), `attach-necklace`, `attach-bag-back` (on `spine_04`), `attach-bag-shoulder_l`/`_r` (on the clavicles), `attach-bag-hand_l`/`_r`, `attach-watch` (on the left wrist's twist bone).
- **Touch points:** `touch-head`, `touch-chest`, and per side `toe`, `heel`, `inside`, `instep`, `outside`, `sole`, `knee`, `thigh`.

## Assets and licenses

| Asset                                                                                                     | From                    | License   |
| --------------------------------------------------------------------------------------------------------- | ----------------------- | --------- |
| Base mesh `hm08`, macro, detail and expression targets, rig and weights                                   | MPFB 2.0.18             | CC0       |
| `mpfb_*` skin detail pictures (areolae, lips, nails, genitals, …)                                         | MPFB 2.0.18             | CC0       |
| Skins `young_caucasian_female`, `young_caucasian_male`                                                    | MakeHuman system assets | CC0       |
| Eyes `high-poly`, `brown` iris                                                                            | MakeHuman system assets | CC0       |
| `eyebrow001`, `eyebrow006`, `eyelashes01`, `eyelashes02`, `teeth_base`, `tongue01`                        | MakeHuman system assets | CC0       |
| Hair shells `long01`, `bob01`, `ponytail01`, `short01`, `short02`, `short04` (groomed over, not exported) | MakeHuman system assets | CC0       |
| Proxies `female1605`, `male1591`                                                                          | MakeHuman system assets | CC0       |
| Organ and bone shapes `organs.py` fits, of `3d-vh-f-united`, `3d-vh-m-united`                             | HRA (HuBMAP)            | CC BY 4.0 |
| Medians the anatomy is sized and placed by, of the CT and MRI datasets                                    | TotalSegmentator        | CC BY 4.0 |
| The tissues' colours, of the cryosections of a man of 38 and a woman of 59; a reference, nothing shipped  | NLM's Visible Human     | free, without a license |

`anatomy/tissues.py` sorts the colours of the Visible Human's cryosections into kinds in CIELAB and writes each kind's median colour and spread, and windows of the sections each fills, for the materials; their pictures stay out of the repository and the exports.

MPFB itself is GPL-3.0; what it exports is not bound by it. No picture was generated: textures come from the user, and only CC0 and CC-BY assets are used. The human is 25 or older, fully grown, and no setting or key makes anyone younger. Any scan the anatomy is made from is of someone 25 or older by their recorded age: a scan of anyone younger, or without an age, is dropped before anything of it is unpacked. `anatomy/scans.py` reads a TotalSegmentator archive's `meta.csv` in place, writes the scans it keeps beside the archive as `<archive>.kept.csv`, given `--unpack <dir>` unpacks those alone, and given `--pack <aar>` packs those alone into an Apple Archive. `anatomy/surfaces.py`, run by the Python in `anatomy/.venv` with `anatomy/requirements.txt` installed, turns every structure of every scan in such an archive into a surface in millimetres and a row of measures, a batch of scans at a time; `anatomy/ct.py` reads the CT archive once for all the medians need of it: every structure's surface and its density, each bone's hard outer layer, the body's outline and the fat beneath it, and the fat's share of the body at the third lumbar vertebra, by which people are sorted by build. Neither the scans nor what is made of them ever enters the repository. What the anatomy keeps of them is medians alone: of each structure's shape, its template fitted to everyone's, and of every measure, by sex, by age (25–34, 35–49, 50–64, 65 and older) and by build (slight, middling, heavy), each of at least 20 people or merged with the group beside it. `anatomy/medians.py` makes the measures' medians into one table: the fat under the skin by where on the body it lies and by vertebra and the way round the trunk, and each structure's middle from the first lumbar vertebra's, by which a group's structures are put back together; build is known only of CT scans reaching the third lumbar vertebra, so MRI's are by sex and age alone, and every group has a median of everyone too. `anatomy/shapes.py` makes the shapes': each structure's template is the mesh of the scan whose volume is the median's, fitted to everyone's surface, and a group's shape is the median of each of its vertices, so every group's shape of a structure has the same vertices and blends into any other; a bone's carries the median thickness of its hard outer layer under each vertex. A tube too thin for that, the common carotid and iliac arteries and the spinal cord, keeps its path in the median but loses its thickness, so `anatomy/tubes.py` lays a round tube along each such shape's path, as thick as holds the group's median volume, with as many rings and sides in every group. The medians are of everyone but coarse; the HRA's whole-body atlas of a woman and a man, CC BY 4.0, draws each organ and bone finely but of one person each. `anatomy/organs.py` makes each structure the atlas holds one solid of its parts, fits it to the median shape of the body as made and moves it as each other group's median differs, so a sex's groups share its vertices, and pushes it out to hold each group's median volume; the medians are smoothed of their noise before and the fit of its ripples after, so a fit takes the medians' size and form and the atlas's detail. A femur, seldom whole in a scan, takes only its size from the median, alike on both sides, and its head sits in the socket where the atlas holds it. What the atlas lacks, the ribs, the shoulder, the skull, the muscles and a few organs, or what fits it badly, the man's heart and aorta, keeps its median shape, and `<shapes dir>/atlas.csv` tells which and why. `anatomy/assemble.py` puts one group's shapes together where they lie, the atlas's where there is one, as an OBJ to be looked over. `anatomy/spine.py` downloads the whole-body T1 scans and labels of OpenNeuro's ds005616 of its volunteers 25 or older alone, and `anatomy/profile.py` makes of them the body's side profile: the head's, neck's and spine's lengths and the body's depth as shares of height, the curves of the neck and back, and the scalp's and skull's thickness, of the 15 men and 9 women together, as neither sex alone is 20. The youngest group is the body as made; the others age it and build it. Once the medians are made and looked over, the archives and everything made of single people are deleted, and nothing is ever worked out from them again.

## What is not there yet

The model passes every reader and deforms in every pose, but it does not yet hold up as a photograph. In order of how much each costs the picture:

1. **Skin.** Only MakeHuman's color picture, about 2K for the whole body, no normal, roughness or cavity maps, and so no pores. The three skin materials are ready for the user's pictures; a UV layout that gives the face its own 4K needs them first.
2. **Face and body detail.** No sculpted detail; `BodySculpt` in the source is ready for it. A dark gap shows between the lips.
3. **Hair.** From behind, the long cut is thin enough down the middle to see through, and cuts end bluntly. `hair.py` now thickens the strands and fills thin parts further, but no build has run with it. The man's hair is from an older groom, and his `short` parts down the back. No `bun` or high ponytail, as MakeHuman has no shell for them; no tail swings.
4. **Vulva.** MakeHuman's base mesh has only a crease there. It needs a CC0 or CC-BY asset, or sculpting.
5. **Penis.** MakeHuman's helper, 200 vertices, in plain skin.
6. **Eyes.** No wet line along the lids, no tear ducts; lashes and brows are cards. The man's brows are too faint.
7. **Implants.** At large sizes they crease beside the nipple.
8. **Build.** `build-incr` at 1 is overweight more than obese.
9. **Renders.** A white streak along the neck in side views, cause not found; close-ups of the hands, feet and skin framed badly; the penis shows in the woman's detail shots; the heels pose barely differs from standing.
10. **Not made:** fine body hair, muscles that flex, single toes, pubic hair in a color of its own (the strands take the engine's melanin).

The scripts are ahead of the last build: the man's `implants` no longer adds volume, his `build-incr` adds a belly and a fuller waist, and the renders no longer photograph him pregnant.

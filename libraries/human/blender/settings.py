"""What the human is built from, by sex: every value a project may change without changing the scripts.

blender --background --factory-startup --python blender/human.py -- <woman|man> <out dir> [settings.json]

A settings file is a JSON object. Each of its keys replaces the default of the same name whole, for both sexes; under
`woman` or `man`, for that sex alone. A key the defaults do not have is refused, so a misspelt one is not lost.
"""
import json

# 25 as MakeHuman counts age, fully grown, and the youngest the human is: no setting goes below it, here or in any key,
# and every key that ages the body goes older.
ADULT = 0.5


def defaults(sex):
    woman = sex == 'woman'
    return dict(
        # MakeHuman's macros for the body as made: every key is made from it, and 0 on a key is this body.
        phenotype=dict(gender=0.0 if woman else 1.0, age=ADULT, muscle=0.5, weight=0.5, height=0.5, proportions=0.5,
                       cupsize=0.62, firmness=0.5, race=dict(asian=0.0, caucasian=1.0, african=0.0)),
        # MakeHuman system assets, by their paths in its user data.
        assets=dict(
            skin_mhmat='young_caucasian_female/young_caucasian_female.mhmat' if woman else 'young_caucasian_male/young_caucasian_male.mhmat',
            eyes='high-poly/high-poly.mhclo', eyebrows='eyebrow001/eyebrow001.mhclo' if woman else 'eyebrow006/eyebrow006.mhclo',
            eyelashes='eyelashes02/eyelashes02.mhclo' if woman else 'eyelashes01/eyelashes01.mhclo',
            teeth='teeth_base/teeth_base.mhclo', tongue='tongue01/tongue01.mhclo'),
        proxy=['female1605', 'female1605.proxy'] if woman else ['male1591', 'male1591.proxy'],
        eyes=dict(uuid='2c12f43b-1303-432c-b7ce-d78346baf2e6', color='brown.mhmat'),
        # Kilograms, shared out over the segments as flesh.
        mass=62.0 if woman else 78.0,
        # Each cut: MakeHuman's hair shell it is groomed over, how many strand paths, and how many times as many start
        # in its top 12 cm.
        cuts={'long': ['long01', 3400, 2.0], 'bob': ['bob01', 3000, 1.5], 'ponytail': ['ponytail01', 3000, 1.5],
              'short': ['short02' if woman else 'short01', 2600, 1.0], 'cropped': ['short04', 2200, 1.0]},
        cut='long' if woman else 'short',
        # Each pubic style: how far up from the top of the genitals it reaches, how wide it is at its top and at its
        # foot, and how long its hairs are, in metres.
        pubic={'strip': [0.07, 0.012, 0.012, 0.008], 'trimmed': [0.06, 0.04, 0.012, 0.008], 'natural': [0.085, 0.07, 0.022, 0.022]},
        pubic_style='trimmed',
        # How far down from the waist each skirt length reaches, in metres, as a vertex group in the source; the
        # exports carry `_WAIST_DOWN`, which any length can be cut from.
        skirts={'micro': 0.25, 'mini': 0.33, 'knee': 0.55, 'midi': 0.68, 'maxi': 0.86},
        # The expression units kept as keys, MakeHuman's own, each `face-<unit>`.
        face_units=['eye-left-closure', 'eye-right-closure', 'eye-left-opened-up', 'eye-right-opened-up', 'eye-left-slit', 'eye-right-slit',
                    'eyebrows-left-down', 'eyebrows-right-down', 'eyebrows-left-up', 'eyebrows-right-up',
                    'eyebrows-left-inner-up', 'eyebrows-right-inner-up', 'eyebrows-left-extern-up', 'eyebrows-right-extern-up',
                    'mouth-open', 'mouth-compression', 'mouth-corner-puller', 'mouth-depression', 'mouth-depression-retraction',
                    'mouth-elevation', 'mouth-eversion', 'mouth-parling', 'mouth-part-later', 'mouth-protusion', 'mouth-pursing',
                    'mouth-retraction', 'mouth-upward-retraction', 'neck-platysma', 'nose-compression', 'nose-depression',
                    'nose-left-dilatation', 'nose-right-dilatation', 'nose-left-elevation', 'nose-right-elevation'],
        # Visemes and expressions as recipes of those units, written to `<sex>.keys.json` for a project to weigh.
        visemes={
            'aa': {'mouth-open': 0.7}, 'ee': {'mouth-retraction': 0.6, 'mouth-open': 0.2}, 'ih': {'mouth-retraction': 0.3, 'mouth-open': 0.3},
            'oh': {'mouth-open': 0.45, 'mouth-pursing': 0.6}, 'ou': {'mouth-pursing': 0.9, 'mouth-protusion': 0.5},
            'mbp': {'mouth-compression': 0.8}, 'fv': {'mouth-upward-retraction': 0.4, 'mouth-compression': 0.3},
            'l': {'mouth-open': 0.3, 'mouth-part-later': 0.3}, 'rest': {},
        },
        expressions={
            'smile': {'mouth-corner-puller': 0.8, 'eye-left-slit': 0.3, 'eye-right-slit': 0.3},
            'frown': {'mouth-depression': 0.7, 'eyebrows-left-down': 0.6, 'eyebrows-right-down': 0.6},
            'surprise': {'mouth-open': 0.5, 'eyebrows-left-up': 0.9, 'eyebrows-right-up': 0.9, 'eye-left-opened-up': 0.8, 'eye-right-opened-up': 0.8},
            'pain': {'mouth-retraction': 0.6, 'eye-left-slit': 0.8, 'eye-right-slit': 0.8, 'eyebrows-left-down': 0.8, 'eyebrows-right-down': 0.8, 'nose-compression': 0.6},
            'blink': {'eye-left-closure': 1.0, 'eye-right-closure': 1.0},
        },
        # A folder holding `<sex>.figures.npz`, which `anatomy/inside.py` writes from the anatomy's medians: the body as
        # made becomes its `fit` figure, with the column and the hips where the anatomy puts them, and every other
        # figure there a key `figure-<name>`. None: the body as MakeHuman makes it.
        figures=None,
        # The breast sizes the renders photograph, as the keys that make each.
        breasts={'flat': {'breasts-decr': 1.0}, 'small': {'breasts-decr': 0.5}, 'medium': {}, 'large': {'breasts-incr': 0.75}} if woman else
                {'flat': {}, 'small': {'breasts-incr': 0.3}, 'medium': {'breasts-incr': 0.55}, 'large': {'breasts-incr': 0.85}},
    )


def load(sex, path=None):
    """The settings for `sex`: the defaults, with what the file at `path` replaces."""
    made = defaults(sex)
    given = json.load(open(path)) if path else {}
    for scope in (given, given.get(sex, {})):
        for key, value in scope.items():
            if key in ('woman', 'man'): continue
            if key not in made: raise KeyError(f'no setting {key}')
            made[key] = value
    if made['phenotype'].get('age', ADULT) < ADULT: raise ValueError(f'the human is 25 or older: age is never below {ADULT}')
    if made['cut'] not in made['cuts'] and made['cuts']: raise ValueError(f'no cut {made["cut"]}')
    return made

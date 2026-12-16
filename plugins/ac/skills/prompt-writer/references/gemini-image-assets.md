# Gemini Image Assets: Transparent PNGs, Sprite Sheets, Icon Sets

How to get game and UI assets out of `generate_image`: a subject on a transparent background, several animation frames in one picture, or a matching icon set in one picture, each turned into PNG files by `scripts/image_assets.py` in this skill's directory. Read `gemini-media-prompts.md` first for the general image rules (creation verb, prose, `aspect_ratio` as an option); this file adds what an asset needs. Commands below write the script as `<skill-dir>/scripts/image_assets.py`; `<skill-dir>` is this skill's directory, the path the SKILL.md references table shows. Labels: **Doc** (a Google page), **Code** (kodizm or the bridge), **Source** (a named third-party page or repository), **Measured** (a live call or a script run), **Inference** (this file's reading).

## Contents

- Why a key colour, never "transparent"
- Prompt rules shared by every asset
- One subject
- Sprite sheet (animation frames)
- Icon set
- The script
- Check before handing over
- Failure and fix

## Why a key colour, never "transparent"

The image model this tool reaches (Nano Banana 2.1, measured 2026-11-23 in `gemini-media-prompts.md`) paints no alpha channel. Asked for a transparent background it paints a white or checkered one; the IMG.LY benchmark scored Nano Banana 2, 2.1 and Pro 0 on transparency and only a newer Nano Banana 3 well (https://img.ly/ai-benchmarks/findings/transparency/). **Source**. If the tool ever returns a PNG with real alpha, use it as is: the script discards alpha when it keys. The tool saves a JPEG (2048x2048 for 1:1, 2720x1530 for 16:9, 1752x2336 for 3:4 on 2026-12-16; 1024x1024 and 1376x768 in earlier runs, so the pixel size follows the ratio only loosely). **Measured**

So every asset is drawn on a flat key colour and keyed to alpha by the script:

- **Magenta `#FF00FF`** is the default: it sits far from skin, wood, metal, foliage and sky. **Measured** across a game's figures, buildings and icons.
- **Green `#00FF00`** when the subject holds purple, pink or magenta (a violet robe, flowers, a potion of that colour). Never green for a subject with foliage or green cloth. **Inference** from how the key works: whatever shares the key's hue is cut with it.
- The painted key drifts: on 2026-12-16 it came back as (255, 0, 254), in earlier runs as a duller (207 to 232, 50 to 63, 194 to 220). The script reads the key from the picture's border, so the drift does not matter as long as the border holds nothing but key. **Measured**

## Prompt rules shared by every asset

- Open with the creation verb and name the asset: "Generate an image of a single wooden treasure chest", "Generate an image of four frames of a walk cycle of ...".
- Close with the background sentence, verbatim apart from the colour: `Perfectly flat solid magenta background, hex #FF00FF, with no ground, no gradient, no shadow and no text.` Each "no" removes something the model otherwise paints and the key cannot remove: a ground plane, a cast shadow, a vignette, a caption. **Measured**
- Ask for **wide empty margins** (one subject) or **wide equal gaps** (a sheet). The border must be pure key for the script to read it, and a gap is what the slicer cuts along. **Measured**
- Ask for **even light and no rim light**. A rim light tints the edge with the background's hue and reads as spill. **Measured**
- State the style once in concrete words (painted game art, thick dark outline, flat vector, pixel art at a named resolution), and keep the same words for every later asset of the set.
- For a set made over several calls, pass an approved asset as `reference_image_path` and say what to keep: "Using the provided image, draw the same character, same clothes, colours and proportions, now ...". **Measured**, the reference as style anchor.
- Older outputs carried a small sparkle mark in the lower right corner; none of the 2026-12-16 outputs did. Keep subjects away from that corner, and when the mark is there pass `--clear-corner PX` with a width that covers it. **Measured**, the mark; its size varies with the picture, so measure it on the picture.

## One subject

```
Generate an image of a single wooden treasure chest with iron bands and a brass lock, lid closed, seen in a
three-quarter view from slightly above. Painted game art with clean edges and soft, even studio light from the
upper left, no rim light. The chest sits in the centre with wide empty margins on every side, on a perfectly flat
solid magenta background, hex #FF00FF, with no ground, no gradient, no shadow and no text.
```
with `aspect_ratio: "1:1"`. Then `python3 <skill-dir>/scripts/image_assets.py key chest.jpg --out-dir out --preview`, which writes `chest.png` trimmed to the subject (`--cell 512` fits it into a square on a bottom baseline instead). **Measured** 2026-12-16: clean edges on light, dark and checkered backgrounds.

## Sprite sheet (animation frames)

Ask for all frames in one picture: separate calls drift in scale, proportions and costume, one picture keeps them. **Measured**, and reported by sprite tools (https://github.com/aldegad/sprite-gen, **Source**). The model is unreliable about the count and the spacing, so the slicer checks the count and refuses a sheet that holds a different count from the one asked. **Source** (https://github.com/gykim80/perfectpixel-studio reports wrong counts), **Measured**

- **One row, four or five frames**, `aspect_ratio: "16:9"`. **Measured** for four. More frames than fit a row: two rows (`--layout 4,4`), **Inference**.
- **Describe every frame's pose** by number: "Frame 1: left leg forward, right leg back. Frame 2: legs passing under the body. ..." Without it the frames tend to come out as near-copies. **Inference**
- **Pin what must not change**: "Exactly the same fox, clothes, colours, size and head height in every frame, all standing on the same invisible ground line; only the legs and arms move."
- **Side view, one facing direction.** Mirror in code for the other direction rather than asking for both.
- **No frame borders, no numbers**: the model draws panel lines and frame numbers when a prompt says "frame" or "sheet" and nothing forbids them. **Inference**, the measured prompt forbids both.

```
Generate an image of four frames of a walk cycle of the same small cartoon fox adventurer with a green scarf and
a brown satchel, side view facing right, side by side in one horizontal row. Frame 1: left leg forward, right leg
back. Frame 2: legs passing under the body. Frame 3: right leg forward, left leg back. Frame 4: legs passing again,
the other arm forward. Exactly the same fox, clothes, colours, size and head height in every frame, all four
standing on the same invisible ground line; only the legs and arms move. Wide equal gaps between the frames, so no
two frames touch. Clean painted game sprite style, even light, no rim light. Perfectly flat solid magenta
background, hex #FF00FF, with no ground, no gradient, no shadow, no frame borders, no numbers and no text.
```
with `aspect_ratio: "16:9"`. Then `python3 <skill-dir>/scripts/image_assets.py frames fox.jpg --layout 4 --out-dir out --cell 384 --preview`. **Measured** 2026-12-16: four frames found and cut, head drift 1 px.

The `frames` command keeps one scale for every frame and puts them on one shared canvas standing on its floor, lined up on the head (`--align-x head`; `box` centres the bounding box and drifted 9 px on the same sheet). It writes `NAME-1.png` to `NAME-N.png`, `NAME-strip.png` (equal cells left to right, for an engine's sprite sheet loader) and `NAME-anim.png`, an animated PNG at `--fps` (default 8) that keeps soft edges, which GIF cannot. Because every frame stands on the floor, a jump's height is lost: animate the height in code. **Measured**

## Icon set

One picture keeps one style; icons from separate calls differ in outline weight, light and angle. **Inference** from the sheet result above.

- **Name the grid and every icon by row**: "arranged in a grid of three columns and two rows: top row a bundle of logs, a grey stone block, a gold coin stack; bottom row ...". A single row of five works too (`aspect_ratio: "16:9"`). **Measured** both, the row of five in an earlier project.
- **The consistency sentence**: "One consistent icon set: the same painted style, the same soft light from the upper left, the same thick dark outline, the same size and the same viewing angle for every icon, each centred in its own cell."
- **Ratio by grid**: 3 by 2 on `3:4` worked (**Measured**); 2 by 2 and 3 by 3 on `1:1` (**Inference**).
- No cell borders and no labels; put a label in the UI, not in the art.

```
Generate an image of six game resource icons arranged in a grid of three columns and two rows: top row a bundle
of logs, a grey stone block, a gold coin stack; bottom row a wheat sheaf, an iron ingot, a red health potion
bottle. One consistent icon set: the same painted style, the same soft light from the upper left, the same thick
dark outline, the same size and the same viewing angle for every icon, each centred in its own cell. Wide equal
gaps between the icons so no two touch. Perfectly flat solid magenta background, hex #FF00FF, with no gradient,
no shadow, no cell borders, no labels and no text.
```
with `aspect_ratio: "3:4"`. Then `python3 <skill-dir>/scripts/image_assets.py icons icons.jpg --layout 3,3 --out-dir out --cell 256 --preview`, which writes `NAME-1.png` onward, left to right and top to bottom, each icon filling a 256 px square inside a 16 px margin (`--keep-scale` gives the whole set one scale, so a small coin stays smaller than a big chest). **Measured** 2026-12-16: six icons cut cleanly.

## The script

`scripts/image_assets.py` needs Python 3.10+ and Pillow (`python3 -m pip install Pillow`); nothing else. Run it with the picture path `generate_image` returned, and copy the picture into the project first when the user wants to keep the source, because the tool saves into a temp directory. **Measured**

| Command | Input | Writes |
|---|---|---|
| `key INPUT... [--cell N] [--margin M]` | one subject per picture, any number of pictures | `NAME.png` per picture |
| `frames INPUT --layout 4 [--cell N] [--fps F] [--align-x head\|box]` | one animation sheet | `NAME-1..N.png`, `NAME-strip.png`, `NAME-anim.png` |
| `icons INPUT --layout 3,3 [--cell 256] [--margin 16] [--keep-scale]` | one icon sheet | `NAME-1..N.png` |

Shared options: `--out-dir DIR` (required), `--key auto|magenta|green` (auto reads the border), `--keep-enclosed` (keep key-coloured pockets inside the subject; only for a subject that holds the key's hue, else they show as pink or green specks between wheat awns or under a strap), `--clear-corner PX`, `--preview` (writes `NAME-preview.png`: every output on a light, a dark and a checkered band).

`--layout` is the count of subjects per row, top to bottom: `4` is one row of four, `3,2` a row of three over a row of two. A count the sheet does not hold is refused, in both directions: `Found 3 subjects in row 1, fewer than the 4 asked for.` or `Found 3 subjects in row 2, more than the 2 asked for.` Regenerate rather than cutting by a fixed grid, which slices through subjects when the model spaced them unevenly. A subject broken into pieces (a flag beside its pole) is joined across a gap narrower than half the median gap between subjects, and a speck joins its nearest neighbour instead of counting. **Measured** in the bundled tests (`PYTHONDONTWRITEBYTECODE=1 python3 -m unittest test_image_assets` from `scripts/`, which leaves no `__pycache__` in the plugin).

## Check before handing over

Open `NAME-preview.png` with the Read tool and look at it before reporting: a halo shows on the dark band, holes and leftover key specks show on the light band, a cut through a subject shows as a sliced edge. For frames, also look at `NAME-strip.png` for a frame that changed size or costume. A bad generation is regenerated only when the user wants another call, since each one counts against the shared quota. **Code** (`gemini-media-prompts.md`)

## Failure and fix

| What you see | Cause | Fix |
|---|---|---|
| `The border (...) is not a magenta or green key.` | the model painted a scene, a floor or a gradient | regenerate with the background sentence and wide margins |
| Pink or green specks inside the subject | `--keep-enclosed` set, or a pocket blended below the threshold | drop `--keep-enclosed`; for a few left, accept or regenerate |
| Holes in a purple or pink subject on magenta | the subject shares the key's hue | regenerate on green |
| `Found N subjects` or `Found N rows`, `fewer` or `more than asked` | frames touch, the model drew another count, `--layout` is wrong, or a held object sits farther from its subject than the error's limit | check `--layout` against the picture; else regenerate with "wide equal gaps ... no two touch" and the count per row named |
| Two icons in one output | they touch in the picture | regenerate with wider gaps |
| Frames differ in size or outfit | the per-frame pinning sentence was missing | add "Exactly the same ... in every frame; only the ... move" |
| A sparkle mark joins the last frame or icon | Gemini watermark in the lower right | `--clear-corner PX` covering the mark; keep subjects away from that corner |

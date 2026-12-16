"""Turn generate_image pictures drawn on a flat key colour into transparent PNG assets.

Gemini image models paint no alpha channel: asked for a transparent background they paint a checkerboard. So an
asset is requested on flat magenta (or green, for a subject that holds purple or pink) and keyed here. Three jobs:

    key     one subject per picture -> one trimmed transparent PNG
    frames  an animation sheet -> frames on one shared canvas, a strip and an animated preview
    icons   an icon sheet -> one PNG per icon, each fitted to the same square cell

Usage:
    python3 image_assets.py key INPUT [INPUT ...] --out-dir DIR [--cell 512] [--margin 16]
    python3 image_assets.py frames INPUT --layout 4 --out-dir DIR [--cell 256] [--fps 8]
    python3 image_assets.py icons INPUT --layout 3,3 --out-dir DIR [--cell 256] [--margin 16]

Shared options: --key auto|magenta|green, --keep-enclosed, --clear-corner PX, --preview.
Requires Python 3.10+ and Pillow (python3 -m pip install Pillow).
"""

import argparse
import sys
from collections.abc import Callable
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

# Key strength is how far a pixel leans towards the key colour: min(red, blue) - green for magenta and
# green - max(red, blue) for green. Greys, skin, tans and steel sit near 0 and shaded purple about 70, so pixels at
# or under SUBJECT_MAX are always opaque, however close they are to the key in plain RGB distance.
SUBJECT_MAX = 80

# Pixels within KEY_MARGIN of the border's strength are background wherever they are, which also clears key colour
# enclosed by the subject (the gap inside a drawn bow). The border is read rather than assumed: older Gemini
# versions painted the requested #FF00FF as a duller magenta (about 210, 57, 205).
KEY_MARGIN = 30

# A border weaker than this is not a key: a full-bleed picture or a background the model ignored.
MIN_KEY_STRENGTH = 120

# Anti-aliased edges are at most this many pixels wide; the soft alpha ramp only grows this far from the key.
FRINGE_WIDTH = 6

# In the lit band (above SUBJECT_MAX up to LIT_SUBJECT_MAX) a pixel joins the fringe only while it is weaker than
# its strongest fringe neighbour by FRINGE_MIN_DROP, so the fringe follows a fading blur but stops at a flat lit
# surface of key-like colour. Stronger pixels are spill wherever they sit.
LIT_SUBJECT_MAX = 95
FRINGE_MIN_DROP = 2

# A run holding less than this share of the largest run's pixels is a speck (a loose hair, a wisp), not a subject.
SPECK_SHARE = 0.05

KEYS: dict[str, Callable[[Image.Image, Image.Image, Image.Image], Image.Image]] = {
    'magenta': lambda red, green, blue: ImageChops.subtract(ImageChops.darker(red, blue), green),
    'green': lambda red, green, blue: ImageChops.subtract(green, ImageChops.lighter(red, blue)),
}


def detect_key(image: Image.Image) -> str:
    """Name the key colour the picture's border holds.

    Raises ValueError when the border is neither magenta nor green, because keying a full-bleed picture would
    punch holes in it.
    """
    border = Image.new('RGB', (1, 1), _border_colour(image.convert('RGB')))
    strengths = {name: _strength_of(border, name) for name in KEYS}
    name = max(strengths, key=strengths.__getitem__)
    if strengths[name] < MIN_KEY_STRENGTH:
        raise ValueError(f'The border {border.getpixel((0, 0))} is not a magenta or green key.')

    return name


def key_out(
    image: Image.Image,
    key: str = 'auto',
    clear_enclosed: bool = True,
    clear_corner: int = 0,
) -> Image.Image:
    """Return an RGBA copy of a picture drawn on a flat key colour, with the key turned to alpha.

    Subject pixels keep their colour and full alpha; only the anti-aliased fringe touching the key gets a soft
    alpha, loses its key-colour spill and is eroded by one pixel. clear_enclosed also clears every pixel stronger
    than SUBJECT_MAX: the model shades the key it shows through gaps (between wheat awns, under a strap) and that
    darker key sits below the border's strength. Turn it off only for a subject that holds the key's own hue,
    which then keeps its colour but also keeps those pockets. clear_corner paints a square of that
    many pixels in the lower right corner with the key first, for a picture carrying the Gemini sparkle mark.

    Raises ValueError when the border holds no key colour.
    """
    rgb = image.convert('RGB')

    # 1. Read the key the model actually painted, and refuse anything that is not a key background.
    name = detect_key(rgb) if key == 'auto' else key
    border = _border_colour(rgb)
    if clear_corner:
        corner = (rgb.width - clear_corner, rgb.height - clear_corner, rgb.width, rgb.height)
        ImageDraw.Draw(rgb).rectangle(corner, fill=border)

    red, green, blue = rgb.split()
    strength = KEYS[name](red, green, blue)
    key_strength = _strength_of(Image.new('RGB', (1, 1), border), name)
    if key_strength < MIN_KEY_STRENGTH:
        raise ValueError(f'Border strength {key_strength} is not a {name} key (minimum {MIN_KEY_STRENGTH}).')

    solid = key_strength - KEY_MARGIN

    # 2. Grow the fringe from the solid key through pixels that could be blended key, never into the subject.
    fringe = _grow_fringe(strength, solid)

    # 3. Ramp alpha inside the fringe only; everything else stays fully opaque.
    ramp = strength.point(lambda value: _alpha_for_strength(value, solid))
    alpha = Image.composite(ramp, Image.new('L', rgb.size, 255), fringe)
    if clear_enclosed:
        alpha = ImageChops.darker(alpha, strength.point(lambda value: 0 if value > SUBJECT_MAX else 255))

    # 4. Remove key spill near the background. The ring touching it loses all of it, because a light edge blended
    #    with the key is indistinguishable from a key-coloured subject and would show as a halo; the next ring loses
    #    only spill stronger than any subject colour.
    channels = _despill(name, red, green, blue, strength, alpha)

    # 5. Erode only the soft fringe, so thin opaque lines such as bowstrings survive.
    soft = alpha.point(lambda value: 255 if value < 255 else 0)
    alpha = Image.composite(alpha.filter(ImageFilter.MinFilter(3)), alpha, soft)

    # 6. Clear the colour under full transparency so a resize cannot bleed key colour back into edges.
    keyed = Image.merge('RGBA', (*channels, alpha))
    cleared = Image.new('RGBA', keyed.size, (0, 0, 0, 0))

    return Image.composite(keyed, cleared, alpha.point(lambda value: 255 if value else 0))


def split_layout(sheet: Image.Image, layout: list[int]) -> list[Image.Image]:
    """Cut a keyed sheet into trimmed subjects, read left to right and top to bottom.

    layout holds the subject count of each row ([4] is one row of four, [3, 2] a row of three over a row of two).
    Rows are found first from the rows of pixels holding anything visible, then the subjects inside each row band.
    A subject can break into several runs (a flag beside its pole), so runs are joined across their narrowest gaps
    until the asked count remains: the widest gaps are the ones the prompt asked for between subjects.

    Raises ValueError when a band holds fewer subjects than asked, which means the model drew a different count.
    """
    alpha = sheet.getchannel('A')
    bands = _runs(_profile(alpha, axis='y'), len(layout), 'row')

    subjects = []
    for row, ((top, bottom), count) in enumerate(zip(bands, layout), start=1):
        band = alpha.crop((0, top, sheet.width, bottom))
        for left, right in _runs(_profile(band, axis='x'), count, 'subject', f' in row {row}'):
            part = sheet.crop((left, top, right, bottom))
            subjects.append(part.crop(part.getchannel('A').getbbox()))

    return subjects


def frames_on_canvas(frames: list[Image.Image], align_x: str = 'head') -> list[Image.Image]:
    """Place animation frames on one shared canvas so the subject does not jump between frames.

    Every frame keeps its scale and stands on the canvas floor, so a jump's height is lost. align_x 'head' lines
    frames up on the visible pixels of their top fifth (the head of a walking figure, whose box shifts with a
    swinging tail or stride; measured 1 px of drift against 9 px for 'box'); 'box' centres each bounding box.
    """
    centres = [_anchor_x(frame, align_x) for frame in frames]
    left_room = max(centre for centre in centres)
    right_room = max(frame.width - centre for frame, centre in zip(frames, centres))
    width = round(left_room + right_room)
    height = max(frame.height for frame in frames)

    placed = []
    for frame, centre in zip(frames, centres):
        canvas = Image.new('RGBA', (width, height), (0, 0, 0, 0))
        canvas.paste(frame, (round(left_room - centre), height - frame.height))
        placed.append(canvas)

    return placed


def fit_to_cell(
    sprite: Image.Image,
    size: int,
    margin: int,
    align: str = 'bottom',
    scale: float | None = None,
) -> Image.Image:
    """Scale a sprite into a square cell, centred horizontally, standing on the floor or centred vertically.

    With scale None the sprite fills the room inside the margin; a given scale is applied as is, which keeps the
    relative size of a set. The resize runs on premultiplied alpha so transparent pixels do not bleed colour.
    """
    room = size - 2 * margin
    factor = scale if scale is not None else min(room / sprite.width, room / sprite.height)
    width = max(1, round(sprite.width * factor))
    height = max(1, round(sprite.height * factor))
    scaled = sprite.convert('RGBa').resize((width, height), Image.Resampling.LANCZOS).convert('RGBA')

    cell = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    top = size - margin - height if align == 'bottom' else (size - height) // 2
    cell.paste(scaled, ((size - width) // 2, top))

    return cell


def contact_sheet(sprites: list[Image.Image]) -> Image.Image:
    """Lay sprites out on a light, a dark and a checkered band, for checking halos and edges by eye."""
    pad = 16
    width = sum(sprite.width for sprite in sprites) + pad * (len(sprites) + 1)
    row = max(sprite.height for sprite in sprites) + 2 * pad
    sheet = Image.new('RGB', (width, row * 3), (235, 232, 224))
    sheet.paste((38, 40, 46), (0, row, width, 2 * row))
    draw = ImageDraw.Draw(sheet)
    for y in range(2 * row, 3 * row, 16):
        for x in range(0, width, 16):
            if (x // 16 + y // 16) % 2:
                draw.rectangle((x, y, x + 15, y + 15), fill=(200, 200, 200))
            else:
                draw.rectangle((x, y, x + 15, y + 15), fill=(255, 255, 255))

    for band in range(3):
        x = pad
        for sprite in sprites:
            sheet.paste(sprite, (x, band * row + pad), sprite)
            x += sprite.width + pad

    return sheet


def _despill(
    name: str,
    red: Image.Image,
    green: Image.Image,
    blue: Image.Image,
    strength: Image.Image,
    alpha: Image.Image,
) -> tuple[Image.Image, Image.Image, Image.Image]:
    """Pull the key's channels down by the spill strength in the two rings next to the background."""
    transparent = alpha.point(lambda value: 255 if value < 255 else 0)
    outer_ring = transparent.filter(ImageFilter.MaxFilter(3))
    inner_ring = transparent.filter(ImageFilter.MaxFilter(5))
    strong_spill = strength.point(lambda value: max(0, value - SUBJECT_MAX))

    def pull(channel: Image.Image) -> Image.Image:
        channel = Image.composite(ImageChops.subtract(channel, strong_spill), channel, inner_ring)

        return Image.composite(ImageChops.subtract(channel, strength), channel, outer_ring)

    if name == 'magenta':
        return pull(red), green, pull(blue)

    return red, pull(green), blue


def _grow_fringe(strength: Image.Image, solid: int) -> Image.Image:
    """Mask of the solid key plus the fading blend connected to it, up to FRINGE_WIDTH pixels deep."""
    lit_band = strength.point(lambda value: 255 if SUBJECT_MAX < value <= LIT_SUBJECT_MAX else 0)
    strong = strength.point(lambda value: 255 if value > LIT_SUBJECT_MAX else 0)
    fringe = strength.point(lambda value: 255 if value >= solid else 0)

    for _ in range(FRINGE_WIDTH):
        # 1. The strongest fringe pixel next to each pixel; pixels outside the fringe count as zero.
        neighbour = ImageChops.darker(strength, fringe).filter(ImageFilter.MaxFilter(3))

        # 2. Strong spill always joins; lit-band pixels join only while the blur is still fading.
        fading = ImageChops.subtract(neighbour, strength).point(lambda drop: 255 if drop >= FRINGE_MIN_DROP else 0)
        candidate = ImageChops.lighter(strong, ImageChops.darker(lit_band, fading))
        grown = ImageChops.darker(fringe.filter(ImageFilter.MaxFilter(3)), candidate)
        grown = ImageChops.lighter(fringe, grown)
        if ImageChops.difference(grown, fringe).getbbox() is None:
            break

        fringe = grown

    return fringe


def _profile(alpha: Image.Image, axis: str) -> list[float]:
    """Visible-pixel mass of every column (axis 'x') or row (axis 'y') of an alpha mask.

    The mask is averaged in float mode: in 8-bit mode a line with fewer than length / 510 visible pixels rounds to
    0, which on a 2,000 px sheet drops a 3 px antenna or spear tip.
    """
    visible = alpha.point(lambda value: 255 if value > 0 else 0).convert('F')
    if axis == 'x':
        line = visible.resize((alpha.width, 1), Image.Resampling.BOX)
        length = alpha.height
    else:
        line = visible.resize((1, alpha.height), Image.Resampling.BOX)
        length = alpha.width

    positions = [(index, 0) if axis == 'x' else (0, index) for index in range(max(line.size))]

    return [line.getpixel(position) * length / 255 for position in positions]


def _runs(profile: list[float], count: int, noun: str, where: str = '') -> list[tuple[int, int]]:
    """Group a profile into count [start, end) spans, joining specks and then the narrowest gaps."""
    # 1. Runs of non-empty positions.
    runs: list[list[int]] = []
    for index, mass in enumerate(profile):
        if mass and (index == 0 or not profile[index - 1]):
            runs.append([index, index + 1])
        elif mass:
            runs[-1][1] = index + 1

    # 2. A speck joins its nearer neighbour first, however wide the gap, so it neither counts as a subject nor
    #    makes two real subjects merge.
    masses = [sum(profile[start:end]) for start, end in runs]
    while len(runs) > count and min(masses) < SPECK_SHARE * max(masses):
        index = masses.index(min(masses))
        neighbour = _nearer_neighbour(runs, index)
        first, second = sorted((index, neighbour))
        runs[first:second + 1] = [[runs[first][0], runs[second][1]]]
        masses[first:second + 1] = [masses[first] + masses[second]]

    if len(runs) < count:
        raise ValueError(f'Found {_plural(len(runs), noun)}{where}, fewer than the {count} asked for.')

    # 3. Join neighbours across the narrowest gap until the asked number is left.
    found = len(runs)
    widths = sorted(end - start for start, end in runs)
    joined = []
    while len(runs) > count:
        gaps = [runs[index + 1][0] - runs[index][1] for index in range(len(runs) - 1)]
        narrowest = gaps.index(min(gaps))
        joined.append(gaps[narrowest])
        runs[narrowest:narrowest + 2] = [[runs[narrowest][0], runs[narrowest + 1][1]]]

    # 4. A joined gap as wide as the gaps between subjects means two real subjects were merged: the sheet holds
    #    more than asked. A piece of one subject sits much closer to it than its neighbour does. The median kept
    #    gap is the yardstick, so one narrow gap between two subjects does not lower it for the whole row.
    kept = sorted(runs[index + 1][0] - runs[index][1] for index in range(len(runs) - 1))
    limit = kept[len(kept) // 2] / 2 if kept else widths[len(widths) // 2] / 4
    if joined and max(joined) >= limit:
        raise ValueError(
            f'Found {_plural(found, noun)}{where}, more than the {count} asked for: a {max(joined)} px gap would'
            f' have to be joined, and parts of one subject sit closer than {round(limit)} px.'
        )

    return [(start, end) for start, end in runs]


def _nearer_neighbour(runs: list[list[int]], index: int) -> int:
    """Index of the run on either side of runs[index] with the smaller gap to it."""
    if index == 0:
        return 1

    if index == len(runs) - 1:
        return index - 1

    before = runs[index][0] - runs[index - 1][1]
    after = runs[index + 1][0] - runs[index][1]

    return index - 1 if before <= after else index + 1


def _anchor_x(frame: Image.Image, align_x: str) -> float:
    """Horizontal anchor of a frame: its box centre, or the centre of mass of its top fifth."""
    if align_x == 'box':
        return frame.width / 2

    top = frame.getchannel('A').crop((0, 0, frame.width, max(1, frame.height // 5)))
    columns = _profile(top, axis='x')
    total = sum(columns)

    return sum(index * mass for index, mass in enumerate(columns)) / total if total else frame.width / 2


def _border_colour(image: Image.Image) -> tuple[int, int, int]:
    """Median colour of the one-pixel frame; the prompt's wide margins keep the subject off the border."""
    width, height = image.size
    frame = [
        *(image.getpixel((x, 0)) for x in range(width)),
        *(image.getpixel((x, height - 1)) for x in range(width)),
        *(image.getpixel((0, y)) for y in range(height)),
        *(image.getpixel((width - 1, y)) for y in range(height)),
    ]
    middle = len(frame) // 2

    return (
        sorted(pixel[0] for pixel in frame)[middle],
        sorted(pixel[1] for pixel in frame)[middle],
        sorted(pixel[2] for pixel in frame)[middle],
    )


def _strength_of(pixel: Image.Image, name: str) -> int:
    return KEYS[name](*pixel.split()).getpixel((0, 0))


def _alpha_for_strength(strength: int, solid: int) -> int:
    if strength >= solid:
        return 0

    if strength <= SUBJECT_MAX:
        return 255

    return round(255 * (solid - strength) / (solid - SUBJECT_MAX))


def _plural(count: int, noun: str) -> str:
    return f'{count} {noun}' if count == 1 else f'{count} {noun}s'


def _positive(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError('must be a positive whole number')

    return number


def _layout(value: str) -> list[int]:
    counts = [int(part) for part in value.split(',')]
    if not counts or min(counts) < 1:
        raise argparse.ArgumentTypeError('layout is a comma list of positive row counts, such as 4 or 3,3')

    return counts


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description='Key generate_image art on a flat key colour to transparent PNGs.')
    commands = parser.add_subparsers(dest='command', required=True)

    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument('--out-dir', type=Path, required=True)
    shared.add_argument('--key', choices=['auto', 'magenta', 'green'], default='auto')
    shared.add_argument(
        '--keep-enclosed',
        action='store_true',
        help='Keep key-coloured pixels inside the subject; only for a subject that holds the key hue.',
    )
    shared.add_argument('--clear-corner', type=int, default=0, help='Paint over a sparkle mark this many px wide.')
    shared.add_argument('--preview', action='store_true', help='Also write NAME-preview.png on three backgrounds.')

    key = commands.add_parser('key', parents=[shared], help='One subject per picture.')
    key.add_argument('inputs', nargs='+', type=Path)
    key.add_argument('--cell', type=int, help='Square cell size; omit to keep the trimmed size.')
    key.add_argument('--margin', type=int, default=16)

    frames = commands.add_parser('frames', parents=[shared], help='An animation sheet.')
    frames.add_argument('input', type=Path)
    frames.add_argument('--layout', type=_layout, required=True, help='Frames per row, such as 4 or 3,3.')
    frames.add_argument('--align-x', choices=['head', 'box'], default='head')
    frames.add_argument('--cell', type=int, help='Scale the whole set so the canvas fits this square, keeping scale.')
    frames.add_argument('--fps', type=_positive, default=8)

    icons = commands.add_parser('icons', parents=[shared], help='An icon sheet.')
    icons.add_argument('input', type=Path)
    icons.add_argument('--layout', type=_layout, required=True, help='Icons per row, such as 5 or 3,3.')
    icons.add_argument('--cell', type=int, default=256)
    icons.add_argument('--margin', type=int, default=16)
    icons.add_argument('--keep-scale', action='store_true', help='One scale for the set instead of filling each cell.')

    return parser


def _write(image: Image.Image, path: Path) -> None:
    image.save(path)
    print(f'{path} {image.width}x{image.height}')


def main() -> None:
    args = _parser().parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    options = {
        'key': args.key,
        'clear_enclosed': not args.keep_enclosed,
        'clear_corner': args.clear_corner,
    }
    inputs = args.inputs if args.command == 'key' else [args.input]
    try:
        _check_outputs(inputs, args.out_dir, _output_names(args))
    except ValueError as error:
        sys.exit(str(error))

    failed = 0
    for path in inputs:
        # A refused image is reported and skipped so the rest of a batch lands.
        try:
            with Image.open(path) as source:
                keyed = key_out(source, **options)
            outputs = _run(args, path.stem, keyed)
        except (ValueError, OSError) as error:
            failed += 1
            print(f'{path}: {error}', file=sys.stderr)
            continue

        if args.preview:
            _write(contact_sheet(outputs), args.out_dir / f'{path.stem}-preview.png')

    if failed:
        sys.exit(f'{failed} of {len(inputs)} images were refused.')


def _output_names(args: argparse.Namespace) -> list[str]:
    """File-name patterns one input writes, with {stem} for its stem."""
    names = ['{stem}-preview.png']
    if args.command == 'key':
        return [*names, '{stem}.png']

    names += [f'{{stem}}-{index}.png' for index in range(1, sum(args.layout) + 1)]
    if args.command == 'frames':
        names += ['{stem}-strip.png', '{stem}-anim.png']

    return names


def _check_outputs(inputs: list[Path], out_dir: Path, names: list[str]) -> None:
    """Refuse a batch that would write one output twice or write over an input.

    Names are compared casefolded because macOS and Windows disks ignore case, so Card.png and card.png are one
    file there. Raises ValueError naming the clash.
    """
    stems = [path.stem.casefold() for path in inputs]
    duplicates = sorted({stem for stem in stems if stems.count(stem) > 1})
    if duplicates:
        raise ValueError(f'Inputs share an output name: {", ".join(duplicates)}.')

    sources = {str(path.resolve()).casefold() for path in inputs}
    for path in inputs:
        for name in names:
            target = out_dir / name.format(stem=path.stem)
            if str(target.resolve()).casefold() in sources:
                raise ValueError(f'{target} would overwrite an input; pick another --out-dir.')


def _run(args: argparse.Namespace, stem: str, keyed: Image.Image) -> list[Image.Image]:
    """Write the outputs of one command for one keyed picture and return the sprites written."""
    out = args.out_dir

    if args.command == 'key':
        bounds = keyed.getchannel('A').getbbox()
        if bounds is None:
            raise ValueError('Nothing is left after keying; the picture holds no subject.')
        sprite = keyed.crop(bounds)
        if args.cell:
            sprite = fit_to_cell(sprite, args.cell, args.margin)
        _write(sprite, out / f'{stem}.png')

        return [sprite]

    subjects = split_layout(keyed, args.layout)

    if args.command == 'icons':
        scale = None
        if args.keep_scale:
            room = args.cell - 2 * args.margin
            scale = min(room / max(icon.width for icon in subjects), room / max(icon.height for icon in subjects))
        icons = [fit_to_cell(icon, args.cell, args.margin, align='center', scale=scale) for icon in subjects]
        for index, icon in enumerate(icons, start=1):
            _write(icon, out / f'{stem}-{index}.png')

        return icons

    frames = frames_on_canvas(subjects, align_x=args.align_x)
    if args.cell:
        factor = args.cell / max(frames[0].size)
        frames = [fit_to_cell(frame, args.cell, 0, scale=factor) for frame in frames]
    for index, frame in enumerate(frames, start=1):
        _write(frame, out / f'{stem}-{index}.png')

    strip = Image.new('RGBA', (frames[0].width * len(frames), frames[0].height), (0, 0, 0, 0))
    for index, frame in enumerate(frames):
        strip.paste(frame, (index * frames[0].width, 0))
    _write(strip, out / f'{stem}-strip.png')

    # APNG keeps partial alpha, which GIF cannot; browsers and macOS Preview play it.
    animation = out / f'{stem}-anim.png'
    frames[0].save(
        animation,
        save_all=True,
        append_images=frames[1:],
        duration=round(1000 / args.fps),
        loop=0,
        disposal=1,
    )
    print(f'{animation} {len(frames)} frames at {args.fps} fps')

    return frames


if __name__ == '__main__':
    main()

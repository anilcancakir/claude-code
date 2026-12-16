"""Tests for image_assets.py. Run: python3 -m unittest test_image_assets (from this directory)."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

from image_assets import _check_outputs, detect_key, fit_to_cell, frames_on_canvas, key_out, split_layout

MAGENTA = (255, 0, 255)
DULL_MAGENTA = (210, 57, 205)
GREEN = (0, 255, 0)
BROWN = (120, 72, 40)
PURPLE = (110, 40, 150)


def sheet(size: tuple[int, int], key: tuple[int, int, int], boxes: list[tuple[int, int, int, int]]) -> Image.Image:
    """A key-coloured picture with a brown box per entry, softened like a real anti-aliased render."""
    image = Image.new('RGB', size, key)
    draw = ImageDraw.Draw(image)
    for box in boxes:
        draw.rectangle(box, fill=BROWN)

    return image.filter(ImageFilter.GaussianBlur(1))


class KeyOutTest(unittest.TestCase):
    def test_background_is_clear_and_subject_is_opaque(self) -> None:
        keyed = key_out(sheet((120, 120), MAGENTA, [(40, 40, 80, 80)]))

        self.assertEqual(keyed.getpixel((5, 5))[3], 0)
        self.assertEqual(keyed.getpixel((60, 60)), (*BROWN, 255))

    def test_reads_a_duller_key_from_the_border(self) -> None:
        keyed = key_out(sheet((120, 120), DULL_MAGENTA, [(40, 40, 80, 80)]))

        self.assertEqual(keyed.getpixel((5, 5))[3], 0)
        self.assertEqual(keyed.getpixel((60, 60))[3], 255)

    def test_edges_carry_no_magenta_spill(self) -> None:
        keyed = key_out(sheet((120, 120), MAGENTA, [(40, 40, 80, 80)]))

        for x in range(30, 50):
            red, green, blue, alpha = keyed.getpixel((x, 60))
            if alpha:
                self.assertLess(min(red, blue) - green, 90, f'spill at x={x}')

    def test_green_key_is_detected_and_keyed(self) -> None:
        image = sheet((120, 120), GREEN, [(40, 40, 80, 80)])

        self.assertEqual(detect_key(image), 'green')
        self.assertEqual(key_out(image).getpixel((5, 5))[3], 0)

    def test_refuses_a_full_bleed_picture(self) -> None:
        with self.assertRaises(ValueError):
            key_out(Image.new('RGB', (64, 64), (90, 140, 200)))

    def test_enclosed_key_is_cleared_unless_kept(self) -> None:
        image = Image.new('RGB', (120, 120), MAGENTA)
        draw = ImageDraw.Draw(image)
        draw.rectangle((30, 30, 90, 90), fill=BROWN)
        draw.rectangle((55, 55, 65, 65), fill=(170, 40, 165))

        self.assertEqual(key_out(image).getpixel((60, 60))[3], 0)
        self.assertEqual(key_out(image, clear_enclosed=False).getpixel((60, 60))[3], 255)

    def test_purple_subject_survives_when_enclosed_pockets_are_kept(self) -> None:
        image = Image.new('RGB', (120, 120), MAGENTA)
        ImageDraw.Draw(image).rectangle((40, 40, 80, 80), fill=PURPLE)

        self.assertEqual(key_out(image, clear_enclosed=False).getpixel((60, 60))[3], 255)


class SplitTest(unittest.TestCase):
    def test_row_splits_left_to_right(self) -> None:
        keyed = key_out(sheet((400, 100), MAGENTA, [(20, 20, 60, 80), (120, 30, 170, 80), (240, 20, 260, 80)]))

        widths = [part.width for part in split_layout(keyed, [3])]

        self.assertEqual(len(widths), 3)
        self.assertGreater(widths[1], widths[2])

    def test_grid_reads_rows_top_to_bottom(self) -> None:
        boxes = [(20, 20, 60, 60), (120, 20, 160, 60), (20, 140, 90, 180), (120, 140, 160, 180)]
        parts = split_layout(key_out(sheet((200, 200), MAGENTA, boxes)), [2, 2])

        self.assertEqual(len(parts), 4)
        self.assertGreater(parts[2].width, parts[3].width)

    def test_a_broken_subject_is_joined_across_its_narrow_gap(self) -> None:
        boxes = [(20, 20, 60, 80), (64, 20, 80, 80), (200, 20, 240, 80)]
        parts = split_layout(key_out(sheet((300, 100), MAGENTA, boxes)), [2])

        self.assertEqual(len(parts), 2)
        self.assertGreater(parts[0].width, 55)

    def test_a_speck_never_counts_as_a_subject(self) -> None:
        boxes = [(20, 20, 60, 80), (150, 20, 190, 80), (280, 85, 281, 86)]

        with self.assertRaises(ValueError):
            split_layout(key_out(sheet((300, 100), MAGENTA, boxes)), [3])

    def test_a_thin_protrusion_is_kept(self) -> None:
        image = sheet((1800, 600), MAGENTA, [(100, 300, 400, 560), (1300, 300, 1600, 560)])
        ImageDraw.Draw(image).rectangle((250, 150, 252, 300), fill=BROWN)

        parts = split_layout(key_out(image), [2])

        self.assertGreater(parts[0].height, 380)

    def test_a_held_object_is_joined_despite_one_narrow_gap(self) -> None:
        boxes = [(20, 20, 60, 80), (95, 20, 105, 30), (165, 20, 205, 80), (265, 20, 305, 80), (455, 20, 495, 80)]

        self.assertEqual(len(split_layout(key_out(sheet((560, 100), MAGENTA, boxes)), [4])), 4)

    def test_too_many_subjects_is_refused(self) -> None:
        boxes = [(20, 20, 60, 80), (120, 20, 160, 80), (220, 20, 260, 80)]

        with self.assertRaises(ValueError):
            split_layout(key_out(sheet((300, 100), MAGENTA, boxes)), [2])

    def test_too_few_subjects_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            split_layout(key_out(sheet((300, 100), MAGENTA, [(20, 20, 60, 80)])), [2])


class LayoutTest(unittest.TestCase):
    def test_frames_share_one_canvas_and_one_floor(self) -> None:
        tall = Image.new('RGBA', (20, 60), (*BROWN, 255))
        short = Image.new('RGBA', (40, 30), (*BROWN, 255))

        placed = frames_on_canvas([tall, short], align_x='box')

        self.assertEqual(placed[0].size, placed[1].size)
        self.assertEqual(placed[1].getchannel('A').getbbox()[3], placed[1].height)

    def test_fit_to_cell_fills_the_room_inside_the_margin(self) -> None:
        cell = fit_to_cell(Image.new('RGBA', (100, 50), (*BROWN, 255)), size=128, margin=14)

        self.assertEqual(cell.size, (128, 128))
        self.assertEqual(cell.getchannel('A').getbbox()[2] - cell.getchannel('A').getbbox()[0], 100)


class OutputGuardTest(unittest.TestCase):
    def test_inputs_sharing_a_stem_are_refused(self) -> None:
        with self.assertRaises(ValueError):
            _check_outputs([Path('a/chest.jpg'), Path('b/Chest.png')], Path('out'), ['{stem}.png'])

    def test_an_output_over_an_input_is_refused_whatever_the_case(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'Chest.PNG'
            source.touch()

            with self.assertRaises(ValueError):
                _check_outputs([source], Path(directory), ['{stem}.png'])


class CommandLineTest(unittest.TestCase):
    def test_frames_writes_frames_strip_and_animation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'walk.png'
            sheet((400, 100), MAGENTA, [(20, 20, 60, 80), (120, 20, 160, 80)]).save(source)
            script = Path(__file__).with_name('image_assets.py')
            out = Path(directory) / 'out'

            subprocess.run(
                [sys.executable, str(script), 'frames', str(source), '--layout', '2', '--out-dir', str(out)],
                check=True,
                capture_output=True,
            )

            names = sorted(path.name for path in out.iterdir())
            self.assertEqual(names, ['walk-1.png', 'walk-2.png', 'walk-anim.png', 'walk-strip.png'])
            with Image.open(out / 'walk-anim.png') as animation:
                self.assertEqual(animation.n_frames, 2)


if __name__ == '__main__':
    unittest.main()

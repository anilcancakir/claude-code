# Label task files

Read this before you write a task document, an items file, a predictions file or an answers file, and before you change a task that already holds items.

## Contents

- Task document
- Items file
- Predictions file
- Answers file
- Two example tasks
- Changing a task later
- Writing the guide

Ids (task, item, run, field, picture name) match `^[a-z0-9][a-z0-9._-]{0,79}$`; a field id or picture name may not be `constructor`.

## Task document

The file `init --from` reads. `init` fills `id` (it must equal the task argument when given) and `version`, and writes the result to `.ac/label/<task>/task.json`. Unknown keys are dropped without a message, so check the spelling of an optional key in that file.

| Key | Type | Default | Rule |
|---|---|---|---|
| `version` | number | 1 | must be 1 |
| `id` | string | the task argument | an id |
| `title` | string | required | not blank |
| `lang` | string | required | `en` or `tr`, the language the user reads |
| `guide` | string | required | read by the model and the user |
| `threshold` | number | 0.8 | 0..1; a prediction at or above it needs no human, and 1 sends every prediction to review |
| `target` | number | `threshold` | 0..1; the accuracy the blind sample must show |
| `images` | string array | `["image"]` | the picture names every item carries; not empty, no duplicates |
| `fields` | object array | required | not empty, field ids unique |

Each field:

| Key | Type | Rule |
|---|---|---|
| `id` | string | an id |
| `label` | string | required, not blank |
| `type` | string | `boolean`, `choice`, `multi`, `number`, `box`, `line` or `polygon` |
| `options` | string array | required for `choice`, `multi` and the shape types (the shape labels), not allowed for `boolean` and `number`; not empty, no blank or repeated entry |
| `unit` | string | shown to the model for a `number` |
| `min`, `max` | numbers | `min` must not exceed `max`; they bound a `number` |
| `tolerance` | number | 0 or more. `number`: how far a prediction may be and still count as right (default 0, exact). `line`: share of the picture diagonal (default 0.02) |
| `overlap` | number | above 0 up to 1 (default 0.5). `box` and `polygon`: the overlap (IoU) from which a predicted shape counts as the true one |
| `image` | string | one of `images`; a shape field must name one when there are several, else it gets the only one |
| `threshold` | number | 0..1, overrides the task's |

Right on the blind sample means: same value (`boolean`, `choice`), same set (`multi`), within tolerance (`number`, `line`), or shapes paired one to one by label at an overlap (IoU) of the field's `overlap` or more (`box`, `polygon`).

## Items file

`add --items <file>`: JSON Lines or a JSON array.

```jsonl
{"id": "s01", "images": {"left": "photos/s01-l.jpg", "front": "photos/s01-f.jpg", "right": "photos/s01-r.jpg"}, "meta": {"drive": "d7", "time": "2026-03-04 09:15:00"}}
{"id": "p01", "image": "parts/p01.jpg"}
```

- `images` holds exactly the task's picture names, each a path or `{"path": ...}`. `image` is the short form for a task with one picture.
- Paths are relative to the project root and stay inside it, outside `.git`, `.env*` and `.ac/` (except `.ac/design/`). PNG, JPEG or WebP; the size is read from the file. A WebP with an EXIF rotation is refused, because browsers and trainers turn it differently.
- `meta` is optional; its values are strings, numbers, booleans or null. `export --group-by` reads it, and with `--block-minutes` the value is a time: ISO, `YYYY-MM-DD HH:MM:SS` (UTC without a zone) or seconds since the epoch, not milliseconds.
- One bad or duplicate entry refuses the whole file.

`add --images <dir or glob>` is for one-picture tasks. It takes `.png`, `.jpg`, `.jpeg` and `.webp` (a directory is not searched below its top level) and makes each id from the file name: extension off, lowercased, other characters turned into `-`.

## Predictions file

`predict --run <name> --from <file>`: JSON Lines or a JSON array, one object per item. One line per field type, using the example tasks below:

```jsonl
{"item": "s01", "fields": {"stocked": {"value": true, "confidence": 0.93}}}
{"item": "s02", "fields": {"gap": {"value": "small", "confidence": 0.7}}}
{"item": "s03", "fields": {"problems": {"value": ["price_missing"], "confidence": 0.8}}}
{"item": "s04", "fields": {"count": {"value": 24, "confidence": 0.5}}}
{"item": "p01", "fields": {"defects": {"value": [{"label": "scratch", "box": [0.1, 0.2, 0.25, 0.1], "confidence": 0.8}]}}}
{"item": "p02", "fields": {"seam": {"value": [{"label": "weld", "points": [[0.1, 0.5], [0.5, 0.52], [0.9, 0.5]]}], "confidence": 0.7}}}
{"item": "p03", "fields": {"corrosion": {"value": [{"label": "rust", "points": [[0.4, 0.4], [0.6, 0.4], [0.5, 0.6]]}], "confidence": 0.6}}}
```

- Shape coordinates are fractions (0..1) of the upright picture. A `box` is `[x, y, width, height]` from the top left corner; a `line` has at least 2 points, a `polygon` at least 3, without repeating the first.
- `confidence` (0..1) is required, except for a shape list in which every shape states its own; the lowest one then counts. An empty list `[]` means "none here" and needs one.
- `"value": null` means unsure. A field left out is unlabelled.
- An unknown item or field, a value outside the options or range, or an item already in the run refuses the whole file.

With `--pixels` the coordinates are pixels of the upright picture. A detector that gives two corners needs converting to width and height first. For a 1600x1200 picture the box above reads:

```jsonl
{"item": "p01", "fields": {"defects": {"value": [{"label": "scratch", "box": [160, 240, 400, 120], "confidence": 0.8}]}}}
```

## Answers file

`answer <task> --from <file>` is for answers the user gave themselves, such as labels they made earlier or dictated. Never write your own judgement into it. Draw the sample first: for a waiting sample item the answer counts as its blind one, so it must come from before the user saw a suggestion, and an item answered before the draw is never drawn.

```jsonl
{"item": "s01", "values": {"stocked": true, "gap": "none", "problems": [], "count": 30}}
{"item": "s02", "values": {"count": null}}
```

Values carry no confidence; `null` is "unsure". An answer for a pending sample item is stored as blind and needs every field, so pass one only when the user gave it without seeing a prediction. All lines are checked before any is stored. `--by <name>` records who answered. A single item takes `answer <task> <item> --set <field>=<value>` instead.

## Two example tasks

Three pictures per item, plain fields:

```json
{
    "title": "Shelf stock",
    "lang": "en",
    "guide": "Judge the middle shelf only, from all three pictures. Stocked means at least one product stands at the front edge. Count products at the front edge. A gap is large when two or more products would fit. Answer unsure when a person or cart hides the shelf in every picture.",
    "threshold": 0.9,
    "images": ["left", "front", "right"],
    "fields": [
        {"id": "stocked", "label": "Shelf is stocked", "type": "boolean"},
        {"id": "gap", "label": "Largest gap", "type": "choice", "options": ["none", "small", "large"]},
        {"id": "problems", "label": "Problems", "type": "multi", "options": ["price_missing", "wrong_product", "damaged"]},
        {"id": "count", "label": "Products at the front", "type": "number", "unit": "products", "min": 0, "max": 200, "tolerance": 2}
    ]
}
```

Shapes on one picture:

```json
{
    "title": "Machine part defects",
    "lang": "en",
    "guide": "Box every scratch or dent longer than a fingernail, tight around the mark; reflections and tool marks from machining are not defects. Draw each weld seam along its middle. Outline rust only where the surface is rough or flaking, not where it is merely discoloured.",
    "target": 0.9,
    "fields": [
        {"id": "defects", "label": "Scratches and dents", "type": "box", "options": ["scratch", "dent"]},
        {"id": "seam", "label": "Weld seam", "type": "line", "options": ["weld"]},
        {"id": "corrosion", "label": "Rust areas", "type": "polygon", "options": ["rust"]}
    ]
}
```

## Changing a task later

Edit your draft and run `init` again. It refuses, writing nothing, when the change would orphan stored labels:

- another `id`;
- a removed field, or another `type` (add a new field instead);
- a shape field moved to another picture;
- other picture names once the task has items;
- removing an option a human answer used, superseded answers included;
- a `min` or `max` that excludes a human answer.

Everything else may change: title, guide, language, labels, unit, tolerance, overlap, thresholds, target, new fields and new options. A stored prediction that the new options or range no longer admit counts as unlabelled. A threshold set with `ac label threshold` beats the one in the file. A run does not ask again about items it already predicted, so after adding a field or changing the guide label with a new `--run` name.

## Writing the guide

The guide is the whole instruction the model gets and what the user reads while answering, so write it for a careful stranger: name the object to judge, say what counts, decide the border cases you saw in the sample pictures, and say when unsure is the right answer. Before: "Mark whether the shelf is stocked." After: "Judge the middle shelf only. Stocked means at least one product stands at the front edge; products pushed to the back do not count. A shelf with only price tags is not stocked. Answer unsure when something hides the whole shelf." The first leaves every half-empty shelf to each reader's taste, and the model and the user then disagree for no fault of either.

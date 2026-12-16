# Components, screens and the build

Read this when writing or reading a component partial or a screen, or when `ac design build` reports an error.

## Layout

```
DESIGN.md                          tokens (YAML front matter) and intent (prose)
.ac/design/components/<name>.html  partials
.ac/design/screens/<stem>.html     screens, self-contained after the build
.ac/design/screens/<stem>.png      the build's full-page still of each screen
.ac/design/prompts/                Stitch prompt files (base style, persona, per screen)
.ac/design/stitch/                 raw Stitch output (html, png), never edited
.ac/design/stitch.json             the project's Stitch project and design system ids
```

## A component partial

```html
<!-- ac:defaults {"tone":"neutral"} -->
<article class="ds-card berth berth--{{tone}}">
  <h3 class="type-headline-md">{{name}}</h3>
  <p class="type-body-md">{{{detail}}}</p>
  <!-- ac:button {"label":"Book"} --><!-- /ac:button -->
</article>
```

- `{{key}}` inserts the param HTML-escaped; `{{{key}}}` inserts it raw (nested markup you wrote yourself).
- The optional first-line `ac:defaults` comment gives defaults; a param with neither a value nor a default is a build error naming the component, the key and the marker's file and line.
- A partial can hold markers of other components (composition, at most 8 deep; a cycle is an error).
- To put a component inside another one's param (a room block's rows, a button's icon), pass an object with an `ac` key, or a list of them, instead of marker text: `{"icon":{"ac":"icon-plus"}}`, `{"rows":[{"ac":"plant-row","name":"Monstera"},{"ac":"plant-row","name":"Fesleğen"}]}`. The build turns each into a nested marker and expands it; never type a marker inside marker JSON by hand.
- `tokens` is a reserved name.

## A screen

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Today</title>
  <!-- ac:tokens --><!-- /ac:tokens -->
  <style>
    /* layout for this screen only, in token variables */
    main { padding: var(--spacing-md); display: grid; gap: var(--spacing-sm); }
  </style>
</head>
<body>
  <main>
    <!-- ac:berth-card {"name":"Berth 12","detail":"Free until <b>18:00</b>"} --><!-- /ac:berth-card -->
  </main>
</body>
</html>
```

`ac design build` fills the inside of every marker and keeps the markers, so the file can be rebuilt any number of times; a screen without markers stays byte-identical. Edit outside the markers only: the inside is rewritten on every build.

After writing, the build shoots `<stem>.png` (full page, 2x, light, reduced motion) with the installed Chrome for every screen it changed, every screen without a PNG, and every PNG whose embedded source hash no longer matches its HTML (a hand edit). A PNG made by another tool carries no hash and is left alone until the build changes its screen or `ac design shoot --force` runs. The width is 390 CSS px unless `<meta name="ac:width" content="1280">` in the screen's head says otherwise; it lives in the screen, so changing it re-shoots the PNG. After shooting, the build rewrites `.ac/review/README.md` when the project has a hub, so a screen's new still shows there.

## What the tokens block provides

From the `DESIGN.md` front matter, inlined as `<style data-ac-tokens>`:

- `--color-<name>` (a `{light, dark}` colour switches with `prefers-color-scheme` and `data-theme`), `--rounded-<name>`, `--spacing-<name>`.
- `--type-<name>-family|size|weight|line-height|letter-spacing|feature` and a `.type-<name>` class per typography entry.
- `.ds-<name>` per entry in `components`, mapping backgroundColor, textColor, typography, rounded, padding, height, width and borderColor; other props are reported as warnings.

Fonts are not loaded by the tokens block: a screen that needs a web font adds the font's stylesheet `<link>` in its head.

## Commands

```bash
ac design build                 # every screen; prints each changed one and any warnings, then shoots PNGs
ac design build today checkout  # only these stems
ac design build --check         # writes nothing; exit 1 when a screen would change
ac design build --no-shots      # html only
ac design shoot [stems] --force # re-shoot, also PNGs another tool made
ac design tokens                # print the generated CSS
```

Errors name the file and line: an unpaired or mismatched marker, invalid marker JSON, a missing param, a reference to a token `DESIGN.md` does not define, or a front matter construct outside the supported subset (nested maps of scalars; no lists, anchors or multi-line values).

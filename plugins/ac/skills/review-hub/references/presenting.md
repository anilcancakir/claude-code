# Presenting artifacts: kinds, options and flows

Read this when an artifact is not a plain screen or document, when you need an option this file names (`--body`, `--previous`, `--status planned`, `import`), or when you draw a flow.

## Kinds

The kind follows from the `--src` extension; pass `--kind` only for an extension this table does not list.

| Kind | `--src` | Pins the user can place |
|---|---|---|
| `image` | png, jpg, webp, gif, svg, avif | a point on the image |
| `html` | an HTML file with relative assets; `--width` is the viewport in CSS px (390 for a phone) | an element in the live page; with `--still`, also a point on the still |
| `video` | mp4, webm, mov, m4v | a moment, optionally a point on that frame |
| `audio` | mp3, wav, m4a, ogg, aac, flac | a moment |
| `markdown` | md: documents, concepts, briefs, articles | a quoted passage |
| `text` | txt, fountain (screenplays), srt, vtt, csv, json, yaml, log | a quoted passage |
| `pdf` | pdf | a page |

Present the artifact in the form the user will judge it in: a script as `.fountain` or markdown rather than a code block, a voiceover as the audio file, a deck as the PDF.

## Item options

- No file yet: `--body "<markdown>"` instead of `--src` describes the item in words (a template screen, a planned step); the user pins quoted passages of it. With `--src`, `--body` adds a description under the file.
- A revision that replaces the file rather than editing it in place keeps the old one: `--previous v1=designs/today-v1.png` (repeatable, oldest first) lets the user compare.
- `--status planned` lists something not drawn yet; `ac review status <id> archived --note "<why>"` retires one.
- `ac review import <file.json>` merges a whole hub-shaped document (groups, items, decisions with their notes) by id; use it to migrate an existing tracker.
- `--meta key=value` (repeatable) carries free metadata, such as the Stitch screen id.

## Decisions with variants

A decision whose options are visual variants gives each option its own artifact, so the user sees the variants side by side while choosing:

```bash
ac review decision home-style --title "Home: which direction?" \
  --option "A::Calm cards, one action per card" --option "B::Dense list" --option "C::Bold hero" \
  --option-src "A::.ac/design/screens/home-a.html" \
  --option-src "B::.ac/design/screens/home-b.html" \
  --option-src "C::.ac/design/screens/home-c.html" \
  --width 390 --recommend A --example "The user books a berth from Home in two taps."
```

`--src`, `--still` and `--width` on the decision itself show one shared artifact above the options instead.

## HTML artifacts and scripts

HTML artifacts run on the review page's own origin so the user can pin elements inside them; a script an artifact loads (a CDN library, a remote font loader) can therefore read project files the page serves and post answers. Keep artifacts to scripts you would run in the project anyway, and inline or vendor anything else.

## Flows

`--link <to>=<label>[::<control>]` on an item draws an arrow from it to item `<to>`, labelled with the action that moves the user there ("Start", "Back", "Pay"). The hub's Flow tab lays the items out from these links, so a screen flow, a video's scene order or a document's reading path shows as a diagram. Give every link the label of the real action; a link to an id the hub does not hold yet shows as a dangling stub, which is how a planned screen appears before it is drawn.

### Demo: the user walks the flow

From the Flow tab or an item's drawer the user starts a demo at any screen (`<url>review#demo=<id>`). The live screen stands on the left, and pressing its real button opens the linked screen; the right side lists the way walked, what leads on from here and what leads here, and takes pins, a note and a revision request for the screen shown. Those answers arrive as ordinary `REVISE` and `APPROVED` lines, one per screen; a walk ends without a `ROUND`.

The demo finds the button of a link by its name, so tell it the name whenever the label is not the text on the button. The control follows the label after `::`, as the visible name or as `css:<selector>`:

```bash
--link profile="Continue"                                  # the label is the button's name
--link profile="Continue (all filled in)"                  # a case in parentheses at the end is left out
--link why="Nothing entered::Continue"                     # the label names a case, the control the button
--link home="Signed in::css:.button-primary"               # a button whose text changes
```

- Several links on one control are its cases: a press asks the user which one to follow.
- A step without a button (after a wait, on a result) needs no control; the user takes it from the list on the right.
- `ac review link <id> "<to>=<label>::<control>"` sets the control of one link, or adds one, and leaves the others alone; `--link` on `add` replaces them all.
- An `<a href>` to another item's file leads there without a link, but the Flow tab does not draw it. A button that navigates by script needs its link: the demo cannot see where it goes before it is pressed.
- A button that is off is matched by its name too, and says so when pressed; it leads on once the screen turns it on.
- Give every item a file of its own. When two items show one file at two widths, a link by file name goes to the one as wide as the screen it is pressed on.

After drawing a flow, start its demo once in a headless browser and read the rows under "Without a button on the screen": one whose button the screen does show needs its control.

## Watch lines and pins

```
#12 APPROVED item:welcome round:3
#13 REVISE item:welcome round:3 | make the headline shorter | pin1 element .hero h1 (0.19,0.31): one line only
#14 CHOSE decision:nav round:3 | option: 4 tabs
#15 SKIPPED item:week round:3
#16 ROUND 3 sent | approved 5, revise 2, chose 1, skipped 0
```

Pins: `point (x,y)` and `element <selector> (x,y)` use fractions of the image or page (0,0 is the top left); `time 12.4s` is a moment in the video or audio; `quote "..."` is the exact passage in the document; `page 3` is a PDF page. Read the artifact at that place before changing it.

A Monitor ends after 30 minutes; arm it again with `--after <the last #seq you saw>` so nothing is missed or repeated. A `RESET seq=<n>` line means the event log shrank under the watch (a checkout or reset): run `ac review list` to see the hub as it now stands. Without `Monitor`, run the same watch command with `--until-round` through Bash with `run_in_background: true`; its one notification carries the whole round.

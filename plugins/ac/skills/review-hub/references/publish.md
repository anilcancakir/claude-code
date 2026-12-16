# Publishing the hub

Read this when the user wants to share the review.

## Inside the repository

`.ac/review/README.md` is rewritten on every hub change (and by `ac review init` on an existing hub), so a pushed branch already carries the review: GitHub shows it when someone opens `.ac/review/`. It references the artifacts where they are (`../../.ac/design/screens/x.png`), so nothing is copied. An HTML screen appears through its still: the item's `still`, else a `.png` beside the `.html` (`ac design build` writes one). Anyone with read access to the repository sees the images; a private repository stays private. `ac review init` turns a `.ac/` rule in the project `.gitignore` into `.ac/*` plus `!.ac/review/` and `!.ac/design/`, so the README and the stills it links are both committable; a still elsewhere under an ignored path shows as a broken image.

## Outside the repository

`ac review export <folder>` writes a static, read-only copy: the hub page, the Flow tab, every item with its history, and a copy of each referenced file. It opens from disk (zip the folder and send it) or from any static host, with no server and no clone. Items in `archived` stay out; `--status approved` exports only what was approved.

```bash
ac review export .ac/share/<name>   # .ac/share/ is not tracked
```

Where it goes is the user's call, and putting it on the web is an outward action: ask before any of these.

- A zip of the folder, sent directly.
- GitHub Pages from a `gh-pages` branch holding only the export. A Pages site can be public even when the repository is private, and a private repository on a free plan cannot use Pages at all: check with the user before publishing work that is not public yet.

Exporting again into the same folder replaces the earlier export. A folder that holds other files is refused unless `--force`, and a forced folder is never emptied later.

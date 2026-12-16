# Stitch design-first branch (optional)

Read this before any Stitch call, from `ac:designer` or from a build that starts from a Stitch design. Stitch is reached only through the `ac stitch` CLI (`node "${CLAUDE_PLUGIN_ROOT}/cli/ac.js" stitch`), which calls the hosted endpoint with `STITCH_API_KEY`; do not use Stitch MCP tools or the `@google/stitch` CLI even when they are present. Everything here was checked between 2026-11-01 and 2026-12-16 and Stitch changes quickly; trust a live `tools/list` over this file. Findings from live runs are dated inline.

## Contents

- Detect
- Surfaces
- The prompt
- Loop
- Hand-off to code
- Guardrails
- Unverified
- Sources

## Detect

`ac stitch status` says whether `STITCH_API_KEY` is set and makes one read call to prove it works; a `tools/list` alone proves nothing, since an invalid key fails only on `tools/call` (2026-11-03). If the key is missing or rejected, say Stitch is not set up and continue without it. Do not create a key unasked, and never print one.

## The project rule

Each repository has its own Stitch project. `ac stitch project` resolves it in this order and records it in `.ac/design/stitch.json`: the stored id, else an existing Stitch project whose title is the repository folder name (or `--title`), else a new one. It then imports the root `DESIGN.md` as the project's design system (`upload_design_md`, then `create_design_system_from_design_md` with the returned `{id, sourceScreen}` only; extra fields are refused, 2026-12-16) and re-imports it only when the file's hash changed. Run it once per project and again after every `DESIGN.md` change; every generation then binds that design system.

## Commands

```bash
ac stitch status
ac stitch project [--title <t>]
ac stitch generate <stem> --prompt-file .ac/design/prompts/<stem>.txt --device MOBILE
ac stitch variants <stem> --prompt "<what to vary>" --count 3 --range EXPLORE --aspect LAYOUT
ac stitch edit <stem> --prompt "<one change>"
ac stitch pull <stem>            # download a recorded screen again
ac stitch adopt <stem> <screenId> # record a screen made in the Stitch UI or lost to a timeout
ac stitch upload <stem> --html .ac/design/screens/<stem>.html
```

Output lands in `.ac/design/stitch/<stem>.html` and `.png` (variants as `<stem>-v1` ...), one line per screen with its id. Run generations with `run_in_background: true`: each takes about a minute (63 s on 2026-12-16) and up to several.

## Surfaces

Background on what `ac stitch` calls; you do not call these yourself.

- Hosted endpoint `https://stitch.googleapis.com/mcp`, plain JSON-RPC with the API key in `X-Goog-Api-Key`, no session handshake (2026-12-16); 18 tools on that date, adding `update_project` and `update_screen` to the sixteen of the 2026-11-03 check: `create_project`, `get_project`, `list_projects`, `delete_project`, `list_screens`, `get_screen`, `download_file`, `generate_screen_from_text`, `edit_screens`, `generate_variants`, `create_design_system`, `update_design_system`, `list_design_systems`, `apply_design_system`, `upload_design_md`, `create_design_system_from_design_md`. None deletes a design system, so a wrong import stays in the project.
- `generate_screen_from_text(projectId, prompt, deviceType?, modelId?)`: `deviceType` is `MOBILE`, `DESKTOP`, `TABLET` or `AGNOSTIC`; the MCP reference lists `modelId` as `GEMINI_3_FLASH` and `GEMINI_3_1_PRO` (`GEMINI_3_PRO` deprecated), while the SDK README lists other names, so read the live schema.
- `generate_variants` takes a count of 1 to 5, a `creativeRange` (`REFINE`, `EXPLORE`, `REIMAGINE`) and `aspects` (`LAYOUT`, `COLOR_SCHEME`, `IMAGES`, `TEXT_FONT`, `TEXT_CONTENT`).
- A design system is a `DesignTheme`: colour mode, headline and body font from a closed list of 29 (Inter, Geist, DM Sans and others), roundness and a seed colour. Roundness is one of four values (`ROUND_FOUR`, `ROUND_EIGHT`, `ROUND_TWELVE`, `ROUND_FULL`), so the theme cannot carry a 16px corner. A typeface outside that list cannot be applied inside Stitch through this API; expect a substitute in the Stitch render and the real typeface in the rebuild (inferred from the closed list and the free-form `designMd` field; not tested).
- Files come through the `download_file` tool (`html`, or a base64 `image`), which Stitch's own tool description names over the signed `downloadUrl`; `ac stitch` uses it. Generated screens do not show up in `list_screens` or `get_project` (2026-12-16), so a screen whose answer was lost is found in the Stitch UI and recorded with `ac stitch adopt`.
- The prompt shape below follows the rules of Google's own Stitch skills (`google-labs-code/stitch-skills`: `generate-design`, `enhance-prompt`); this plugin does not install or call them.

## The prompt

What Stitch's own guidance says: the first prompt is an Idea, a Theme and the Content, and "Don't worry about specific font selections or hex codes yet"; work on one screen and "make one major change at a time"; use UI and UX keywords and reference elements specifically; to move to another device, translate rather than resize by describing the changed navigation, hero and grid density. Without a bound DESIGN.md "colors, fonts, and spacing will drift from one screen to the next". Users report that a very long prompt (over about 5,000 characters) makes Stitch drop components, and that an edit asking for several changes rebuilds the layout.

The shape below is this plugin's synthesis of those rules and of `generate-design` and `enhance-prompt`; the reconciliation of the two on hex values is an inference, not a Stitch statement. `ac:design-director` writes the block at the end of its `commit` output when the brief says the build goes through Stitch; fill the content from the real brief.

Generation, with the DESIGN.md imported and applied as the design system:

```text
[Idea: one sentence naming the product, this screen, who uses it and the job it does.]

PLATFORM: [Mobile portrait | Desktop 1280 | Tablet]
PAGE STRUCTURE (use exactly this copy, add no other claims, features or field names):
1. [Region, in UI vocabulary: top app bar, hero, data table, bottom sheet]: [what it holds, with real copy in quotes]
2. [Region]: [content, and the state it shows]
COMPONENTS: [per control: corner radius and height in px, and the control type, for example "a switch, not a checkbox"]
VIBE: [two or three plain adjectives taken from the DESIGN.md overview]
EXCLUDE: [what must not appear, for example "invented features, field names or numbers beyond the copy; no stat banner, no eyebrow labels"]
```

- No hex values or font names: an import of a flat-hex DESIGN.md kept every named colour and surface (9 of 9 pixel-sampled in the renders, 2026-11-03), and `generate-design` forbids them in a generation prompt once a design system exists. Radius and size are different. The theme's `roundness` came back `ROUND_FOUR` or `ROUND_EIGHT` across four imports of near-identical files, so it is not a reliable carrier, while rendered controls followed the DESIGN.md `Components` prose (a button 48px tall with corners of about 12px, with no radius anywhere in the prompt). Write every control's radius, height and type into the `Components` section of the DESIGN.md you import, and repeat them in the `COMPONENTS` line for the screen. `generate-design` forbids roundness in a generation prompt; the repeat is one run's evidence, listed under Unverified.
- With no design system bound, prefer to bind one first (`upload_design_md`, then `create_design_system_from_design_md`). If you cannot, add a `DESIGN SYSTEM (REQUIRED):` block of `Descriptive name (#hex) for the functional role` lines, the typefaces and the radius, copied from DESIGN.md or the director's direction.
- Real copy, not lorem ipsum, for every region: a region with vague copy gets invented features, field names and numbers (seen 2026-11-03: a custom-domain claim, a quorum rule and TLS fields the product does not have). Name the control type too, since "toggle" came back as a checkbox. Describe what the screen shows, not how it is built, and name the empty, loading or error state when the screen is that state.
- One screen per call, kept under about 3,000 characters (a heuristic, below the user reports).
- Edit: one change, the element named, the rest protected. "On the berth card, replace the caption with the tide window. Keep everything else unchanged." A hex value is acceptable in an edit.
- Another device is a new generation from the same structure with the navigation, hero and density changes written out.

## Loop

1. Brief: the user's request plus the direction from `ac:design-director`, or the existing `DESIGN.md`.
2. Ask before the first mutating call (see Guardrails).
3. `ac stitch project`: the repository's own Stitch project with `DESIGN.md` imported. Look at one render before generating many screens. A bad import is fixed by changing `DESIGN.md` and running it again (`roundness` and the override colours varied between imports of the same file on 2026-11-03, and Stitch derives a Material palette from the import, so a token may come back shifted).
4. `ac stitch generate` with the prompt above, saved as `.ac/design/prompts/<stem>.txt`. It never retries: when the answer is lost (a timeout or a dropped connection) it says so and stops, since the generation may still finish; find the screen in the Stitch UI and record it with `ac stitch adopt <stem> <screenId>` instead of generating again. Several generations can run in parallel in one project (three succeeded together on 2026-11-03).
5. Look at the screenshot, then refine one change per call (`ac stitch edit`), or regenerate with the amended prompt when an edit does not persist.
6. The files in `.ac/design/stitch/` are a reference, not the product. Renders are 2x and very tall: crop the part you judge before looking at it, since a whole page shrinks to unreadable.
7. Derive or refine `DESIGN.md` from the result and lint it (`npx @google/design.md@0.4.0 lint DESIGN.md`), then run `ac stitch project` again.

## Hand-off to code

Stitch's HTML is "a base for translation": a model rebuilds it, with the screenshot beside it, in the project's own stack. Take the tokens from DESIGN.md, not from the Tailwind config inlined in the HTML head, unless no DESIGN.md exists. Rebuild with the project's components and the platform rules in `tokens-and-platforms.md`. Stitch designs the happy path, so add the loading, empty, error and success states yourself. Compare the HTML's visible text with the copy you sent: anything Stitch added stays out of the build. When DESIGN.md and the project's theme code disagree on a value (a 2026-11-03 run found a 12px button radius in DESIGN.md against 16px in the app), measure the running app and name the drift to the user before matching either. Then run the verification loop in `anti-slop.md` and compare the render with the Stitch screenshot at 360, 768 and 1280 px.

## Guardrails

- Every mutating call (project, generate, edit, variants, upload) changes the user's Stitch account and is not idempotent. Ask before the first one in a project, unless the user already asked for Stitch in this flow, and never retry a generation automatically: a retry duplicates screens.
- Do not rely on `edit_screens`. Open reports say it returns success without persisting (stitch-sdk issue 361, stitch-skills issue 68), as checked on 2026-10-31. Regenerate, or edit in the Stitch UI.
- `ac stitch pull <stem>` downloads a recorded screen again. If the HTML still fails, say so and continue from the PNG and the prompt.
- Two DESIGN.md dialects exist. The `design-md` utility skill writes prose-only numbered sections; `extract-design-md` writes YAML front matter that matches the Google Labs spec. Use the YAML one and lint the result.
- At most three screens or rounds per request unless the user raises the cap.
- Never print an API key or put one in a file.

## Unverified

The free-tier quota (a third-party snippet claims 350 standard and 50 thinking generations a month; no official figure), which model enum is current, an agent-driven Figma export, whether the Design Modes docs page still matches the product, and any REST reference. From the 2026-11-03 run: whether the `Components` prose or the `COMPONENTS` line in the prompt carries the radius when both are present (the prose alone gave a 12px button, so the prompt line is a repeat, not shown to be needed); what the Stitch staff claim on discuss.ai.google.dev means that listing hex codes and radii in design.md makes Stitch follow them (not read); and how long `update_design_system`, which answers with a session name, takes to apply. Settled on 2026-12-16: a DESIGN.md whose colours are light and dark objects imports with the light values (read back from `list_design_systems`: every light value kept, as with the earlier flat-hex copy, except one role, `border`, which was dropped).

## Sources

- Prompting and concepts: https://stitch.withgoogle.com/docs/learn/overview, https://stitch.withgoogle.com/docs/learn/prompting/, https://stitch.withgoogle.com/docs/learn/device-types/, https://stitch.withgoogle.com/llms.txt
- Setup and tool reference: https://stitch.withgoogle.com/docs/mcp/setup/, https://stitch.withgoogle.com/docs/mcp/reference/
- CLI: https://stitch.withgoogle.com/docs/cli/overview/, https://stitch.withgoogle.com/docs/cli/design-systems/, https://stitch.withgoogle.com/docs/cli/agent-bridge/
- Stitch prompt guide thread and user reports (forum): https://discuss.ai.google.dev/t/stitch-prompt-guide/83844
- SDK, pinned: https://github.com/google-labs-code/stitch-sdk/blob/e3f8ece5fee46d18fa621b716bfef1fe56661b10/README.md
- Skills, pinned: https://github.com/google-labs-code/stitch-skills/blob/0337446dadde6f8c94210444e2aa9d546126480f/README.md
- DESIGN.md spec, pinned: https://github.com/google-labs-code/design.md/blob/6e5da5382f41edbba9d73b2c62f33f32e9971f15/docs/spec.md
- Design system import and update, pinned: https://github.com/google-labs-code/stitch-skills/blob/0337446dadde6f8c94210444e2aa9d546126480f/plugins/stitch-design/skills/manage-design-system/reference/tool-schema.md (line 51: no `update_design_system` is needed after the import), and the generation-prompt rule in `generate-design/SKILL.md` lines 79 to 85 of the same commit
- Tool schemas, pinned: https://github.com/google-labs-code/stitch-sdk/blob/e3f8ece5fee46d18fa621b716bfef1fe56661b10/packages/sdk/generated/tools-manifest.json

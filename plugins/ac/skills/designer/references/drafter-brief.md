# Briefing ac:design-drafter

The drafter reads only what you give it, `DESIGN.md` and the components folder. One brief per batch of related screens; batches that share no new component can run in parallel. Run every spawn in the background and continue on the notification.

```
Agent({
  subagent_type: "ac:design-drafter",
  description: "Draw <batch>",
  prompt: "<the brief below>"
})
```

## Brief shape

```
ROOT: <absolute project root>
LANGUAGE: <the copy language>
VIEWPORT: <390 | 768 | 1280> px
DESIGN.md: <present | absent: use these direction values: palette, type, radius, spacing>
PATTERN: <stem of the approved screen this batch follows, or "new pattern: variants">
SCREENS:
- <stem>: <purpose in one line>. State: <filled | empty | loading | error>.
  Copy: <every heading, label and button text, verbatim>.
  Data: <what the list or card shows, with two or three real examples>.
  Variants: <none | a, b, c, differing on: layout, density, hierarchy, navigation>
REFERENCES: <a Stitch export path, a screenshot, an earlier screen, or none>
REVISION: <for a redraw: the user's note and pins, verbatim, and what must not change>
```

## Rules for the brief

- Give the copy verbatim. A drafter left to invent copy invents features.
- Name the pattern screen for a follow-up screen; the drafter matches its structure and components.
- For a revision, paste the user's note and every pin from `ac review show <id>` unchanged, and say what stays as it is.
- For a Stitch variant the user chose, list its html and png under REFERENCES and say "rebuild from components and tokens; take structure and copy, not values".

# Spec and roadmap templates

The files `/ac:product` writes. The reader is a coding agent in a fresh session, so every section answers a question it would otherwise guess at. A section with nothing to say is dropped, not filled.

## Contents

- Spec
- Roadmap
- Handoff
- Rules

## Spec

Path: where the project already keeps its specs (`docs/prd/`, `docs/specs/`), else `docs/prd/<slug>.md`.

````markdown
# <Product or feature name>

Status: draft | accepted. Last reviewed: <date>. Builds on: <other specs or docs a builder must read, with paths; drop when none>.

## Problem
<Who struggles with what today and what they do instead. Two to five sentences.>

## Outcome
- Done when: <what a person can do at the end that they cannot do today, checkable>
- Must not get worse: <the thing to protect>

## Journeys
- UJ-1 <name, role>: <three to six steps, ending at the outcome>

## Glossary
- <term>: <one line; used verbatim everywhere below and in the code>

## Decisions
Settled. Do not reopen them while building.

| # | Decision | Why | Rejected |
|---|---|---|---|
| D-1 | <what was decided, with its number, name or path> | <the reason> | <the alternative and why not> |

## Existing code
| Path | What it does today | What changes |
|---|---|---|
| `<path>` | <its role; the pattern to follow> | <or "read only"> |

## Requirements

### FR-1 <short name> (UJ-1)
<What the system does, one behaviour, in one or two sentences.>
- Given <state>, when <action>, then <observable result>.
- Given <the failure, empty or limit case>, when <action>, then <observable result>.
- Check: `<command>` or <what to look at and what it shows>

## Shapes
<The data, API, file, screen text or state table the requirements share, as real examples: a JSON body with values, a table of states, the exact copy. Numbers with units.>

## Non-goals
- <something a builder could reasonably add, and that is left out>: <why>

## Risks
| Risk | What we know | What we do |
|---|---|---|

## Assumptions and open questions
- A-1 <assumption>: build it this way unless the user says otherwise.
- Q-1 (blocks b2) <the question, with the options>

## Build order

### b1 <outcome in one line>
- covers: FR-1, FR-2
- after: none
- touches: <paths or areas>
- done when: <a command and its result, or what a person sees>
- status: planned
````

For a new product add, after Outcome: `Kill criterion:` (the result that makes us stop), and a `## Market` section from `feasibility.md`: the top three alternatives with URL and price, demand evidence with counts, a pricing range, the break-even against the user's target, and up to three channel hypotheses, each number tagged `sourced`, `derived` or `assumption`.

## Roadmap

`docs/ROADMAP.md`, one per repository, only when the project has one or the user asked for one. The bundles then live there under `Now`, `Next` and `Later` in the shape above, continuing its id sequence, and the spec's Build order names their ids. `Later` holds problem statements only.

## Handoff

Print the one that fits; run it only when the user's request also asked for the build.

- The first bundle: `Build b1 from <spec path>` as a normal message. The working rules run `ac:flow`, which reads the spec, keeps its decisions and builds that bundle.
- Everything while the user is away: `/ac:auto build <spec path>`

## Rules

Check them before showing the spec.

- **It stands alone.** No "as discussed", "the current approach" or "see above conversation". Every path, name, number and example a builder needs is in the file or in a file it links.
- **One reading.** No "fast", "simple", "properly", "etc." or "should support"; the number, the list or the example instead. One behaviour per requirement.
- **Every requirement can be checked** by a command or by one look, and names at least one failure, empty or limit case. A requirement nobody can check becomes a decision or goes.
- **Origins stay visible.** What the user decided is under Decisions, what you filled in is under Assumptions. A technical choice belongs under Decisions when the user made it or the repository forces it; the rest is the builder's.
- **Ids are stable**: `UJ-n`, `D-n`, `FR-n`, `A-n`, `Q-n`, `b<N>`. A dropped item keeps its id, marked dropped. Every FR realises a journey and sits in a bundle or under Non-goals.
- **A bundle ships on its own**: it cuts through every layer it needs and fits one sitting. Two bundles may run together when their `after` is met and their `touches` do not overlap. Setup that blocks the rest is `b0`. `status` is `planned`, `in progress` or `done`; whoever builds the bundle updates it.
- **Size.** Aim for under 250 lines. A longer spec splits by area into files that each stand alone, with the first one linking the rest, because an agent loses the middle of a very long file.
- No dates, personas, stakeholder sections or launch prose. One test notation: Given, when, then.

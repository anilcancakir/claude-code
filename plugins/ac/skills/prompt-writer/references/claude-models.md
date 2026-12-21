# Claude Models

The shared layer for a prompt that Claude Opus 5.6, Sonnet 5.6 or Haiku 5.5 will run, on the Anthropic API or inside Claude Code. Read this file, then the card of the target model: `opus-5-6-tuning.md`, `sonnet-5-6-tuning.md` or `haiku-5-5-tuning.md`. Scope is these three models. Older Claude models (Opus 5.5 and earlier, Sonnet 5.5 and earlier, Haiku 4.5) and the Fable line are not covered. Outside the Anthropic API an alias can resolve to an older model (`haiku` is Haiku 4.5 on every other provider, see "Claude Code" below): pin a full model ID there and read that model's own Anthropic page.

Each claim carries a label: **Doc** (an Anthropic page for the model), **Carried** (a 5.5 or Opus 5 page that a 5.6 page keeps: "Keep the prompts you run on Claude Opus 5.5, and change them only where you see a behavior that this guide describes"; or the best-practices page), **Host** (Claude Code docs, binary or captured sessions, version named), **Measured** (this plugin's own runs, with n; one project's numbers, not Anthropic's) and **Inference** (this skill's reading).

Primary sources, fetched 2026-12-22 (Haiku 5.5 pages 2026-11-23; raw markdown through the `.md` suffix):

- Prompting pages: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6.md , `prompting-claude-sonnet-5-6.md`, `prompting-claude-haiku-5-5.md`; Carried: `prompting-claude-opus-5-5.md`, `prompting-claude-sonnet-5-5.md`, `prompting-claude-opus-5.md`
- What's new, migration: https://platform.claude.com/docs/en/models/opus-5-6/whats-new-opus-5-6.md , `models/sonnet-5-6/whats-new-sonnet-5-6.md`, `models/haiku-5-5/whats-new-haiku-5-5.md`; `migration-guide.md` in the 5.6 folders ("Request requirements")
- Effort, thinking, best practices, refusals: https://platform.claude.com/docs/en/build-with-claude/effort.md , `thinking.md`, `prompt-engineering/claude-prompting-best-practices.md`, `refusals-and-fallback.md`
- Claude Code: https://code.claude.com/docs/en/model-config.md , `sub-agents.md`; CHANGELOG 2.1.354: https://github.com/anthropics/claude-code/blob/5871ec6ea95113fc2d9de352db98b91eb6a48862/CHANGELOG.md

## At a glance (Doc)

| | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|---|
| ID | `claude-opus-5-6` | `claude-sonnet-5-6` | `claude-haiku-5-5` (no date suffix) |
| Released | 2026-12-21 | 2026-12-21 | 2026-10-07 |
| Context, max output | 1M, 128K | 1M, 128K | 1M, 128K |
| Default effort | `medium` | `medium` (Sonnet 5.5 was `high` on the API) | `medium` |
| Thinking | adaptive, always on; `disabled`, manual `budget_tokens` and `between_tools` return 400 | adaptive only; `disabled`, `between_tools` and a budget return 400 | adaptive; `disabled` at `high` or below (400 at `xhigh` and `max`); manual and `between_tools` return 400 |
| Forced `tool_choice` | 400, only `auto` and `none` | 400, only `auto` and `none` | accepted; the reply starts with the tool call, no text before it |
| Price per 1M, in / out | $4 / $20 | $2 / $10 | $0.10 / $0.50 up to 100k-token prompts, $0.50 / $2.50 above |
| Cache read | $0.20 | $0.10 | $0.01 |
| Refusal fallback | server-side retry on Opus 5.5, Opus 5 or Opus 4.8, never for `reasoning_extraction` | server-side retry on Sonnet 5.5 or Sonnet 5 (`bio`, `cryptanalysis` default to 5.5), never for `reasoning_extraction` | none |
| Anthropic's use | long-running agentic coding and knowledge work | speed plus intelligence for well-scoped coding, agent, enterprise work | high-volume, latency-sensitive work: classification, extraction, routing, subagents |

## What all three share

- **Effort is the depth lever, prose is not (Doc).** Opus 5.6: "Effort is the main control for how much Claude Opus 5.6 thinks." Sonnet 5.6: the effort page says the same; its prompting page pairs `low` with a minimal-thinking paragraph, and the Sonnet 5.5 line "Asking the model in the system prompt to think less doesn't reliably reduce its thinking" is Carried, so lower effort first. Haiku: "telling the model in the prompt to answer directly didn't stop it from thinking." Set `effort` explicitly. Labels do not port: on 5.6 a level "doesn't produce the same amount of thinking" as on 5.5 (Opus page; the effort page says the Sonnet 5.6 calibration differs), so sweep again.
- **Leave room in `max_tokens` (Doc).** Thinking counts toward it even when not returned; 128,000 is the maximum and "has worked well" for long agentic turns. Sonnet 5.6 at `max` can use the whole limit and leave an empty answer.
- **Cache and effort (Doc).** Changing the top-level `effort` between requests invalidates the cached messages. A per-message effort change (beta, header `mid-conversation-output-config-2026-07-01`) keeps the cache; it needs adaptive thinking, and its availability differs by platform (check the effort-per-message page's availability table before relying on it).
- **Task budgets (Doc, Carried).** Task budgets (beta) add a countdown; the Sonnet 5.5 page says it has not been seen to cause the mid-turn misread (not repeated for 5.6), so if you see the misread, try the session without one. Haiku 5.5 does not receive context-awareness tags; its what's-new page points to task budgets for an explicit budget in an agentic loop.
- **Sampling and prefill (Doc).** Omit `temperature`, `top_p` and `top_k`; they can return a 400 even at the default value. A prefilled last assistant turn is rejected (unsupported since Claude 4.6). End `messages` with a user turn and lock the shape with `output_config.format`, a tool call or a tag.
- **No reasoning in the reply (Doc).** A prompt that asks for the model's reasoning in the response can be declined with `reasoning_extraction`, which fallback does not retry. Remove the instruction, ask for a short explanation or a summary of actions, and read `display: "summarized"` thinking blocks.
- **Progress notes come back as thinking blocks (Doc, Opus and Sonnet only).** Between tool calls Opus 5.6 and Sonnet 5.6 write updates longer than a sentence or two as progress-update `thinking` blocks, empty at the default `display`, so a client that renders only `text` looks silent. `display: "updates"` (beta, header `thinking-display-updates-2026-08-18`) returns a summary of each. Haiku 5.5 is not on the thinking page's list of models that write notes, so do not wait for them there.
- **Keep the history append-only (Doc).** Editing earlier messages, rebuilding `system` or `tools`, or summarizing older turns in place invalidates every later thinking block; Opus 5.6 and Sonnet 5.6 return a 400 ("bound to a different conversation") by default, where 5.5 might accept it. A new rule goes into a mid-conversation system message or the newest turn, not into `system`. A prompt that adds text "from the first request" (the unattended paragraph, the date line) must do so at session start.
- **Mid-turn user text (Doc for Haiku, Carried for Sonnet, Inference for Opus).** Never place user text inside a `tool_result`; append it as a text block after the last `tool_result`; keep harness notices in a separate mid-conversation system message, not in the same block as the user's words. In an interactive session do not add a token or budget countdown after every tool result.
- **Check a change before calling it done (Doc, Haiku page; Carried, Sonnet 5.5 page).** At `low` Sonnet 5.6 "checks its work less" (Doc); the Sonnet 5.5 page named the symptom, a code change reported as done without a check, and Haiku 5.5 shows it at `low` and `medium`. Anthropic's paragraph, identical on both pages:

  ```text
  When you change code that can be run, built, or type-checked, run a real check that exercises the change before reporting it done: the project's tests, type-checker, or build, or the changed command itself. A syntax-only check, or a check command that failed to start, does not count; if all that is missing is the project's declared dependencies, install them with its own package manager and lockfile (for example, npm install or pip install -r requirements.txt), never through sudo or the system package manager, unless told not to. Only if no real check can run here, say which one you did not run and why instead of reporting the change as done.
  ```

- **Name the early stops (Carried for Opus, Inference for Sonnet and Haiku).** The Opus 5.5 page (kept by the 5.6 page) says the model "is responsive to instructions that name the specific kinds of early stop you want it to avoid", and to name the stops you do want (nothing can move without the user, a blocker you protect). The Sonnet 5.6 and Haiku pages give a paragraph without saying the same; naming the stops is this skill's extension. Each card carries its model's paragraph.
- **Plain techniques still apply.** Clear and direct wording, one tag family for data, 3 to 5 examples, scope stated in both directions, the colleague test: `SKILL.md` core principles and `architecture.md`.

## Claude Code (Host)

- **Aliases (Claude Code docs, `model-config.md`, 2.1.354).** On the Anthropic API `opus` resolves to Opus 5.6 and `sonnet` to Sonnet 5.6 from Claude Code 2.1.354 (they were the 5.5 models from 2.1.280 and 2.1.284), and `haiku` to Haiku 5.5 (from 2.1.293). Elsewhere:

  | Provider | `opus` | `sonnet` | `haiku` |
  |---|---|---|---|
  | Anthropic API | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
  | Claude Platform on AWS, Claude Models on Google Cloud (Anthropic managed), Amazon Bedrock including Mantle, Google Cloud's Agent Platform, Microsoft Foundry | Opus 5.6 | Sonnet 5.6 | Haiku 4.5 |

  An alias can still give an earlier model: on Bedrock under Mantle or in a region that keeps one (Invoke API, EU and Asia Pacific: Opus 5.5, Sonnet 4.5), under organisation restrictions, and for `opus` with fast mode on, where 5.6 cannot run fast. `/model claude-opus-5-5` goes back to 5.5. Pin a full ID (`claude-sonnet-5-6`, or `ANTHROPIC_DEFAULT_SONNET_MODEL`) when a measured behaviour must not drift.
- **Effort.** All three default to `medium` in Claude Code, and a level or auto-compact window saved for Opus 5.5 or Sonnet 5.5 does not carry over to 5.6 (CHANGELOG 2.1.354). Order, first hit wins: `CLAUDE_CODE_EFFORT_LEVEL`, an in-session pick (`/effort`, `/model`), `--effort`, settings, the model default. A top-level `effortLevel` in user settings does not count for any of the three (ignored "for Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2, and newer models"); one in project, local or managed settings applies to every model. `ultrathink` in a prompt raises that turn to `xhigh` (v2.1.311 or later in the terminal); "think hard" is ordinary text. A skill's `effort` lasts for its turn. A subagent's `effort` overrides the session level but not the env var; `CLAUDE_CODE_SUBAGENT_EFFORT` (2.1.316) sets the level when nothing else names one, and a subagent on another model uses that model's saved or default level (2.1.317).
- **Thinking** cannot be turned off on any of the three in Claude Code.
- **System prompt.** All three get the LEAN shape (Haiku 5.5: the `lean_prompt` capability in the 2.1.318 catalog; Opus 5.6 and Sonnet 5.6: 2.1.354 captures, the same LEAN block and tool schemas as the 5.5 models). It carries a short `# Harness` list and lacks the CLASSIC-only rules (no speculative abstraction, no impossible-case handling, no compat shims, prefer editing a file, never guess a URL, flag injection), so a body that needs one states it in one line. Verbatim host text per shape: `claude-code-builtin-prompts.md`.
- **What 2.1.354 changed for the 5.6 models.** The second system block of both drops "For actions that are hard to reverse or outward-facing, confirm first unless durably authorized or explicitly told to proceed without asking; approval in one context doesn't extend to the next." (the 5.5 models still get it; the rest of that paragraph stays), so a body that needs confirm-first on 5.6 states it. Both gain a paragraph beginning "The training of <Opus|Sonnet> 5.6 included measures to limit advances in a narrow set of capabilities"; Sonnet 5.6 also one beginning "The user knows their situation better than you do". No `# Delivering work` section.
- **What a prompt sees.** CLAUDE.md, output-style text, hook `additionalContext` and the skill list arrive as system reminders inside user messages, not in `system`. A subagent receives its own body, environment details and CLAUDE.md (unless `omitClaudeMd: true`), not the Claude Code system prompt, so a delegation prompt carries every rule the subagent needs.
- **Skills survive compaction in part.** The first 5,000 tokens of each invoked skill are re-attached, 25,000 shared: binding rules go at the top of a `SKILL.md`.

## Porting a prompt between the three (Inference on the facts above)

| From to | What to change |
|---|---|
| Opus 5.5 to Opus 5.6 | Anthropic: keep the 5.5 prompts and change them only where you see a behaviour its page describes. Re-sweep effort (start at `medium`, test `low`); change `system` in new conversations only (editing earlier turns returns a 400); `max_tokens` at least 16,000 on a compaction summary request; more `bio`, `cryptanalysis` and `frontier_llm` refusals; in Claude Code state confirm-first yourself. On the API, a workspace without 30-day data retention gets a 400 (migration guide, "Data retention"). |
| Sonnet 5.5 to Sonnet 5.6 | Anthropic: run the existing prompts first and add text only where you see the behaviour. No effort set drops from `high` to `medium`; thinking cannot be turned off, so use `low` plus the minimal-thinking text; the 5.5 keep-working paragraph gives way to the "Finish the whole task" and smallest-change paragraphs; editing earlier turns returns a 400; about 10 percent more cost in Claude Code, more `bio` refusals, a new `cryptanalysis` category. |
| Opus 5.6 to Sonnet 5.6 | Both default to `medium` and neither turns thinking off; add the Sonnet scope paragraphs (questions, smallest change, complete reports) where you see the symptom; drop Opus-only snippets unless measured on Sonnet. |
| Opus 5.6 to Haiku 5.5 | Add the keep-working and verify paragraphs for long agent prompts at `low` and `medium`; give the date with a search tool; `disabled` thinking is allowed at `high` or below; forced `tool_choice` is accepted; no server-side fallback and no progress-update blocks. |
| Sonnet 5.6 to Haiku 5.5 | Forced `tool_choice` and `disabled` thinking (at `high` or below) become valid; compare any `xhigh` or `max` run against Sonnet 5.6 (Anthropic's advice, effort page). |
| Haiku 5.5 to Sonnet 5.6 or Opus 5.6 | Forced `tool_choice` returns 400 (use `auto` plus a prompt line, or Structured Outputs); `thinking: {"type": "disabled"}` returns 400 (lower the effort instead); the Haiku-specific paragraphs may be unnecessary, so remove them by measurement. |
| Any to a non-Anthropic-API alias | The alias may resolve to an older model: re-read the scope note and pin the ID. |

## Checklist for a Claude 5.6 or Haiku 5.5 prompt

- [ ] The target model is named, and its card read.
- [ ] `effort` set explicitly and chosen by measurement; no level copied from another model, 5.5 included.
- [ ] `thinking` omitted or adaptive (Opus and Sonnet: no `disabled`, no `between_tools`; Haiku: `disabled` only at `high` or below); no manual `budget_tokens`.
- [ ] No sampling parameters, no prefill, no forced `tool_choice` on Opus or Sonnet.
- [ ] `max_tokens` sized for thinking plus the reply.
- [ ] No instruction to write reasoning into the reply, and no "think less" line used as a depth control.
- [ ] Static prefix append-only; late rules in a mid-conversation system message.
- [ ] User text never inside a `tool_result`; no countdown after every tool result in interactive sessions.
- [ ] Early stops that matter are named, with the stops to keep.
- [ ] Code agents on Sonnet 5.6 at `low` and Haiku 5.5 at `low` or `medium` carry the verify paragraph.
- [ ] A body for Opus 5.6 or Sonnet 5.6 in Claude Code that needs confirm-first states it.

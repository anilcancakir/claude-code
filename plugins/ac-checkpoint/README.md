# ac-checkpoint

A Claude Code mod that lets the main thread compact itself at a boundary it chooses, or while it waits for its agents. A long run fills the context, and the engine's own auto-compaction fires wherever the window happens to run out: in the middle of a step, with an agent half done. `ac-checkpoint` gives the model a `checkpoint` tool to call when a slice, wave or step is finished. When the context is large and no background agent is running, the session compacts once that turn ends, and a resume prompt starts the next turn by itself.

## The tool

The model calls `mcp__ac-checkpoint__checkpoint` (deferred behind ToolSearch, like an MCP server's tool) with:

| Field | Meaning |
|---|---|
| `resume` | The prompt that continues the work after compaction: a `/command args` line or plain text. Required, not empty. |
| `instructions` | What the compaction summary must keep: the plan path, decisions taken, the next step. |

The result starts with one of three prefixes, and they are a contract: shell Stop hooks match `Checkpoint scheduled:` in the transcript.

- `No checkpoint needed:` the context is under both thresholds (see Threshold); the model continues in the same turn.
- `Checkpoint not now:` an agent is still running or pending; the model continues and calls again at the next boundary.
- `Checkpoint scheduled:` the model ends its turn at once with one short line.

## What happens after `Checkpoint scheduled:`

The tool never compacts inside the turn that called it. It records the checkpoint, and when the main loop's turn ends:

- A turn that did not end in an answer (interrupted, refused, an API error), or a checkpoint older than ten minutes, drops the checkpoint and nothing else happens.
- An agent that started in the meantime and is still running keeps the resume prompt from being sent: the session compacts with the given `instructions`, and that agent's report starts the next turn.
- Otherwise the session compacts with the given `instructions`. Compaction is refused while a turn is still running, so it is retried every 500 ms, up to 20 times.
- After the compaction, a `resume` starting with `/` runs as that slash command, and anything else is submitted as the user's own prompt. A compaction that a hook vetoes, or that never happens, never sends the resume prompt.
- A prompt from anyone but this mod (the person typing, for one) that arrives after the turn ends and before the resume is sent drops the checkpoint: nothing more is compacted or sent, and a toast says so.
- A resume that fails (an unknown slash command, for one) shows one toast, `resume <line> failed: <reason>`, and never compacts again.

A failure along the way shows as a toast; the mod never fails a turn.

A subagent's turn end is ignored: only the main loop's turn runs a checkpoint.

## While agents run

A turn that ends to wait for background agents is a boundary of its own, and the model does not have to call anything. When the context is over the threshold at that point, the session compacts by itself: it is only waiting, and its prompt cache is still warm. The running agents are not touched, their ids and tasks go into the summary, and the first report to arrive starts the next turn, so no resume prompt is sent. The summary is asked to stay under 30,000 characters, because writing it is what a compaction waits for; with the `ac` plugin installed, its `PreCompact` hook sets the sections and limits for every compaction. A prompt or a report that arrives before the compaction starts cancels it without a notice; the next such turn end tries again.

## What the model sees

From half of the compaction window on, each prompt and each agent report carries one line for the model alone: how full the context is, in percent and tokens. The line is added behind the prompt, so it does not break the prompt cache.

## Threshold

The tool schedules a checkpoint, and a wait for agents compacts, once the context holds 500,000 tokens or fills 70% of the compaction window, whichever comes first. The compaction window is the model's window, or the smaller `autoCompactWindow` setting when one is set (read through `$.session.usage({ breakdown: 'summary' })`, which sends no request). The percentage keeps a small window (a 200,000-token model, or a 500,000-token setting on a 1M model) from reaching the engine's own auto-compaction mid-step before a checkpoint could ever be scheduled.

`AC_CHECKPOINT_MIN_TOKENS` in the session's environment replaces the token threshold with any positive integer, higher or lower than the default; anything else is ignored. The 70% rule holds either way. Keep it well above what a session holds right after a compaction, or every wait for agents compacts again.

## Install

```
/plugin install ac-checkpoint@ac
```

The session picks the mod up and registers the tool at its start. The `ac` skills call the tool only when it exists, so without this mod they run as before.

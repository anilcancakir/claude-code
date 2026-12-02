#!/bin/sh
# Denies a fork spawned from a large main-thread context.
#
# A fork's first call reads the parent's cache, but every later call re-reads the whole parent
# context. Measured 2026-12-01 at the context typical when workers are spawned (median 379k tokens):
# a real fork cost a median $7.83 against $2.36 for a fresh senior worker, about 3x. Fails OPEN
# (exit 0, no output) on a payload or transcript it cannot read, a missing jq, a call from inside
# a subagent, any other subagent_type, and AC_FORK_GUARD=0.

set -u

threshold=150000

[ "${AC_FORK_GUARD:-}" = "0" ] && exit 0

# 0. Read the payload. jq is the only parser; without either we cannot judge, so allow.
input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
printf '%s' "$input" | jq -e . >/dev/null 2>&1 || exit 0

# 1. Scope. Only a fork spawned by the main thread, which carries no agent_id.
subagent_type="$(printf '%s' "$input" | jq -r '.tool_input.subagent_type // empty' 2>/dev/null)"
[ "$subagent_type" = "fork" ] || exit 0

agent_id="$(printf '%s' "$input" | jq -r '.agent_id // empty' 2>/dev/null)"
[ -z "$agent_id" ] || exit 0

# 2. Context of the last main-thread assistant record. A cut first line of the tail is skipped
#    by fromjson?, and a sidechain record belongs to a subagent, not to the context a fork copies.
transcript="$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)"
[ -n "$transcript" ] && [ -r "$transcript" ] || exit 0

ctx="$(tail -n 400 "$transcript" 2>/dev/null | jq -Rn '
    [inputs | fromjson? | select(
        type == "object" and .type == "assistant" and .isSidechain != true
        and ((.message? | type) == "object") and (.message.usage | type) == "object"
    ) | .message.usage]
    | last // empty
    | (.input_tokens // 0) + (.cache_read_input_tokens // 0) + (.cache_creation_input_tokens // 0)
' 2>/dev/null)"
case "$ctx" in
    '' | *[!0-9]*) exit 0 ;;
esac
[ "$ctx" -gt "$threshold" ] || exit 0

# 3. Deny. The extra cost is the re-read of everything above the ~40k a fresh worker starts with,
#    at the Opus 5.5 cache-read rate of $0.20 per million tokens.
thousands=$((ctx / 1000))
extra="$(LC_ALL=C awk -v c="$ctx" 'BEGIN { printf "%.2f", (c - 40000) * 0.2 / 1000000 }')"
reason="This main thread holds about ${thousands}k tokens of context, and a fork re-reads all of it on every call"
reason="$reason (about \$${extra} extra per call at Opus 5.5 cache-read rates), so it costs several times a fresh"
reason="$reason worker. Spawn a fresh ac:plan-worker-<tier> with a self-contained brief instead, or SendMessage a"
reason="$reason finished worker for a dependent follow-up. Set AC_FORK_GUARD=0 when a fork is really intended."

jq -cn --arg r "$reason" '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: $r
  }
}'
exit 0

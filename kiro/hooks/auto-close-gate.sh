#!/bin/sh
# Kiro PreToolUse hook on execute_bash: an ac-auto away run closes only after its final checks. A command that
# removes .ac/state/kiro-auto.json is turned away until the marker's plan records a `Final review:` line and a
# `QA:` line (or a `Stopped:` line when the user came back). Measured 2026-12-19: Kiro's auto model skipped
# both checks and deleted the marker when the prompt alone asked for them. Every other command passes, and
# anything unexpected (no jq, no marker, unreadable JSON) lets the command run.
set -u
command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)
command=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null) || exit 0
case "$command" in
  *rm*kiro-auto.json*) ;;
  *) exit 0 ;;
esac

cwd=$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null) || exit 0
marker="$cwd/.ac/state/kiro-auto.json"
[ -n "$cwd" ] && [ -f "$marker" ] || exit 0
plan=$(jq -r '.plan // empty' "$marker" 2>/dev/null) || exit 0
[ -n "$plan" ] && [ -f "$plan" ] || exit 0

grep -Eiq '^[-* ]*Stopped:' "$plan" && exit 0

# The QA line names the result.txt an ac-qa run wrote, or says why none ran: a line saying the CLI was tried by
# hand passed the first version of this gate (2026-12-19), so the evidence has to be the file.
qa_ok=""
qa=$(grep -Ei '^[-* ]*QA:' "$plan" | tail -1)
case "$qa" in
  *[Ss]kipped:*) qa_ok=1 ;;
esac
result=$(printf '%s' "$qa" | grep -Eo '[^ `]*\.ac/qa/runs/[^ `]*result\.txt' | head -1)
if [ -n "$result" ]; then
  case "$result" in /*) ;; *) result="$cwd/$result" ;; esac
  [ -f "$result" ] && qa_ok=1
fi
grep -Eiq '^[-* ]*Final review:' "$plan" && [ -n "$qa_ok" ] && exit 0

reason="ac-auto is not closed yet: $plan needs a 'Final review:' line and a 'QA:' line that names the result.txt of a skill::ac-qa run (or 'QA: skipped: <why no user-visible change>'; a CLI's output counts as user-visible). Run ac-auto section 3 first, add 'Final review: <rows met>/<rows>, <gaps or none>' and 'QA: <status> <path of .ac/qa/runs/<run id>/result.txt>' to the plan, then delete the marker. If the user came back instead, add 'Stopped: user returned'."
jq -n --arg r "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
exit 0

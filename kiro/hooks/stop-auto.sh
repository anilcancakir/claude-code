#!/bin/sh
# Kiro Stop hook for ac-auto away mode. While <workspace>/.ac/state/kiro-auto.json exists, a turn that ends with
# no subagent job running is sent back to work once (Kiro honours exit 1 from a Stop hook once per request;
# measured 2026-12-19 on kiro-cli 3.10.1). A job's end starts a new request, so a run that delegates gets a new
# push after each wake.
#
# The first Stop of a run claims the marker for its session, so another Kiro session in the same directory is
# left alone. A marker untouched for 24 hours belongs to a run that never closed and is ignored. Anything
# unexpected (no jq, unreadable JSON) lets the turn end.
set -u
command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)
cwd=$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null) || exit 0
session=$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null) || exit 0
jobs=$(printf '%s' "$input" | jq -r '(.running_jobs // []) | length' 2>/dev/null) || exit 0

marker="$cwd/.ac/state/kiro-auto.json"
[ -n "$cwd" ] && [ -f "$marker" ] || exit 0
[ -z "$(find "$marker" -mmin +1440 2>/dev/null)" ] || exit 0

owner=$(jq -r '.session_id // empty' "$marker" 2>/dev/null) || exit 0
if [ -z "$owner" ] && [ -n "$session" ]; then
  claimed=$(jq --arg s "$session" '.session_id = $s' "$marker" 2>/dev/null) || exit 0
  printf '%s\n' "$claimed" > "$marker"
elif [ "$owner" != "$session" ]; then
  exit 0
fi

# Waiting on a subagent is a legitimate end: its notification starts the next request.
[ "${jobs:-0}" -eq 0 ] || exit 0

plan=$(jq -r '.plan // "the plan in the marker"' "$marker" 2>/dev/null)
cat >&2 <<EOF
ac-auto away run still open (marker $marker exists). If the user wrote to you after the message that started this run (a typed message, not a job notification), they are back: delete the marker with rm -f "$marker" and answer them. Otherwise the user is away: no questions, no progress report, no "next I will". Take the next open item of $plan now and keep working until every item is done and verified, then run ac-auto sections 3 (final review) and 4 (delete the marker, then report). When a true blocker stops everything that is left, record it in the plan and go to section 4.
EOF
exit 1

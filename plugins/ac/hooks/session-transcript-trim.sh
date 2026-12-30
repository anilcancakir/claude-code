#!/bin/sh
# SessionStart (startup, resume) and Stop hook: trim this project's transcripts once they are dead weight.
#
# Claude Code keeps every message, screenshots included, although a resume starts at the last
# compaction: one session reached 2.4 GB, and a week of work 34 GB. `ac transcript trim` drops what
# stands before the last compaction, the subagent files that ended before it, and sessions unused for
# AC_TRANSCRIPT_TRIM_DAYS days. That cannot be undone, so the hook is off until the user sets the days.
#
# It works on the folder that holds this session's own transcript and on no other, so a project is
# only ever cleaned from inside itself. Node decides what may go; see transcript-trim.ts. It gets this
# session's id, because Claude Code may not have registered a session yet when its start hook runs.
#
# A start always runs it, because the first start after a reboot is when nothing holds a file. A
# session can also stay open for days, so a Stop runs it too, at most once in 6 hours per project,
# and every other Stop pays for one `find`.
#
# Fail open: prints nothing and exits 0 on every path.

set -u

days="${AC_TRANSCRIPT_TRIM_DAYS:-}"
case "$days" in '' | 0* | *[!0-9]*) exit 0 ;; esac
command -v jq >/dev/null 2>&1 || exit 0
command -v node >/dev/null 2>&1 || exit 0

bundle="$(dirname "$0")/../cli/ac.js"
[ -f "$bundle" ] || exit 0

input="$(cat 2>/dev/null)" || exit 0
event="$(printf '%s' "$input" | jq -r '.hook_event_name // empty' 2>/dev/null)"
transcript="$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)"
[ -n "$transcript" ] || exit 0
session="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
[ -n "$session" ] || exit 0
project="$(dirname "$transcript")"
[ -d "$project" ] || exit 0

stamp="${TMPDIR:-/tmp}/ac-transcript-trim.$(basename "$project" | cksum | cut -d ' ' -f 1).stamp"
if [ "$event" = "Stop" ]; then
    # `find` exits 0 for a stale stamp too, so only its output tells the two apart.
    [ -n "$(find "$stamp" -prune -mmin -360 2>/dev/null)" ] && exit 0
fi
# An unwritable stamp would otherwise start node on every turn end.
touch "$stamp" 2>/dev/null || exit 0

node "$bundle" transcript trim --project "$project" --days "$days" --session "$session" --detach >/dev/null 2>&1
exit 0

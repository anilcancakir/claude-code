#!/bin/sh
# SessionStart hook: unfinished-work notes for the session, and a memory-audit reminder for the user.
#
# <projects>/<key>/ is one project's Claude Code directory. Its work/<topic>.md notes hold state that
# outlives a session without being durable memory, and a note is live for 14 days after its last
# write. The hook lists the 5 newest live notes, and after a compaction it also hands back the bodies
# of the notes this session wrote (work/.owners/<topic>.md, kept by
# posttooluse-memory-index-budget.sh), capped at 3000 characters in all.
#
# On startup, 20 or more memory notes changed since an audit over 30 days old (or never run) produce
# a systemMessage, which the user sees and the model never receives, at most once in 7 days.
#
# The context is phrased as facts, never instructions, for the reason at
# session-start-plan-state.sh:12-16. With nothing to say it prints nothing, and every path exits 0.
#
# AC_WORK_NOTES=0 turns off the list and the bodies, AC_MEMORY_REMINDER=0 the reminder.

set -u

# The frontmatter `description` value of note $1, as written.
description() {
    awk '
        { sub(/\r$/, "") }
        NR == 1 { if ($0 != "---") exit; next }
        $0 == "---" { exit }
        sub(/^description:[ \t]*/, "") { sub(/[ \t]+$/, ""); print; exit }
    ' "$1" 2>/dev/null
}

# Note $1 without its frontmatter.
body() {
    awk '
        { sub(/\r$/, "") }
        NR == 1 && $0 == "---" { head = 1; next }
        head { if ($0 == "---") head = 0; next }
        { print }
    ' "$1" 2>/dev/null
}

notes_on=1
[ "${AC_WORK_NOTES:-}" = 0 ] && notes_on=""
remind_on=1
[ "${AC_MEMORY_REMINDER:-}" = 0 ] && remind_on=""
# Nobody reads a systemMessage in a headless run, and showing it there would use up the week's reminder.
case "${CLAUDE_CODE_ENTRYPOINT:-}" in sdk-*) remind_on="" ;; esac
[ -n "$notes_on$remind_on" ] || exit 0

command -v jq >/dev/null 2>&1 || exit 0
input="$(cat 2>/dev/null)" || exit 0

{
    IFS= read -r source_kind
    IFS= read -r session
    IFS= read -r transcript
    IFS= read -r cwd
} <<EOF
$(printf '%s' "$input" | jq -r '.source // "", .session_id // "", .transcript_path // "", .cwd // ""' 2>/dev/null)
EOF
[ -n "$cwd" ] || exit 0
[ "$source_kind" = "startup" ] || remind_on=""

# 1. Find the project directory. A worktree session has a transcript directory of its own, but its
#    notes belong to the main project, whose root is the parent of the shared git directory.
case "$transcript" in
    */*/*)
        projects="${transcript%/*}"
        projects="${projects%/*}"
        ;;
    *) projects="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/projects" ;;
esac
root="$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
case "$root" in
    */.git) root="${root%/.git}" ;;
    # A submodule's git directory lives inside its parent's, so only its own top level names it.
    /*) root="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" ;;
    *) root="$cwd" ;;
esac
[ -n "$root" ] || root="$cwd"
# jq rather than tr: the key has one dash per UTF-16 unit, and tr would write one per byte.
key="$(jq -rn --arg root "$root" \
    '$root | explode | map(if . > 65535 then 45, 45 else . end) | implode | gsub("[^A-Za-z0-9]"; "-")' 2>/dev/null)"
[ -n "$key" ] || exit 0
work="$projects/$key/work"
memory="$projects/$key/memory"

# 2. Live work notes. -mmin reads the same on BSD and GNU find; 20160 minutes are 14 days.
context=""
if [ -n "$notes_on" ] && [ -d "$work" ]; then
    set --
    while IFS= read -r note; do
        [ -n "$note" ] && set -- "$@" "$note"
    done <<EOF
$(find "$work" -maxdepth 1 -type f -name '*.md' ! -mmin +20160 2>/dev/null)
EOF

    if [ $# -gt 0 ]; then
        sid=""
        [ "$source_kind" = "compact" ] && sid="$(printf '%s' "$session" | tr -cd 'A-Za-z0-9_-')"
        now="$(date +%s)"
        total=0
        room=3000
        listed=""
        bodies=""

        while IFS= read -r note; do
            [ -n "$note" ] || continue
            total=$((total + 1))
            topic="${note##*/}"
            topic="${topic%.md}"

            if [ "$total" -le 5 ]; then
                written="$(date -r "$note" +%s 2>/dev/null)"
                case "$written" in '' | *[!0-9]*) written="$now" ;; esac
                line="$(description "$note" | jq -Rrs --arg topic "$topic" --arg q "'" \
                    --arg days "$(((now - written) / 86400))" '
                    def quoted($mark): length > 1 and startswith($mark) and endswith($mark);
                    rtrimstr("\n")
                    | if quoted("\"") then .[1:-1] | gsub("\\\\(?<c>[\"\\\\])"; .c)
                      elif quoted($q) then .[1:-1] | gsub($q + $q; $q)
                      else . end
                    | "- \($topic)\(if . == "" then "" else ": " + .[:160] end) (\($days)d ago)"' 2>/dev/null)"
                listed="$listed
$line"
            fi

            # The owner check keeps another session's half-finished state out of this one's context.
            [ -n "$sid" ] || continue
            [ "$(tr -cd 'A-Za-z0-9_-' 2>/dev/null < "$work/.owners/$topic.md")" = "$sid" ] || continue
            text="$(body "$note")"
            [ -n "$text" ] || continue
            size="$(printf '%s' "$text" | jq -Rs 'length' 2>/dev/null)"
            case "$size" in '' | *[!0-9]*) continue ;; esac
            text="$(printf '%s' "$text" | jq -Rrs --argjson room "$room" --arg file "$note" '
                if length <= $room then .
                elif $room > 0 then .[:$room] + "\n[cut at the 3000 character cap; read \($file) for the rest]"
                else "[left out at the 3000 character cap; read \($file)]"
                end' 2>/dev/null)"
            room=$((room > size ? room - size : 0))
            bodies="$bodies

Body of work note $topic, last written by this session:
$text"
        done <<EOF
$(ls -1td -- "$@" 2>/dev/null)
EOF

        context="Work notes of this project (unfinished work, newest first), stored in $work:$listed"
        [ "$total" -gt 5 ] && context="$context
- +$((total - 5)) more"
        context="$context$bodies"
    fi
fi

# 3. The audit reminder. The two age checks come first because they are cheaper than the note count;
#    43200 minutes are 30 days and 10080 are 7.
message=""
if [ -n "$remind_on" ] && [ -d "$memory" ]; then
    audit="$projects/$key/memory-audit.json"
    stamp="$projects/$key/memory-audit-reminded"
    if { [ ! -f "$audit" ] || [ -n "$(find "$audit" -prune -mmin +43200 2>/dev/null)" ]; } \
        && { [ ! -f "$stamp" ] || [ -n "$(find "$stamp" -prune -mmin +10080 2>/dev/null)" ]; }; then
        # The index and its sub-indexes are pointer lists, not notes.
        set -- "$memory" -maxdepth 1 -type f -name '*.md' ! -name MEMORY.md ! -name '_index-*.md'
        [ -f "$audit" ] && set -- "$@" -newer "$audit"
        changed="$(find "$@" 2>/dev/null | wc -l | tr -d ' ')"

        if [ "${changed:-0}" -ge 20 ]; then
            state="$changed notes, never audited"
            [ -f "$audit" ] && state="$changed notes changed since $(date -r "$audit" +%Y-%m-%d 2>/dev/null)"
            message="Memory audit suggested: $state. Run /ac:memory."
            touch "$stamp" 2>/dev/null
        fi
    fi
fi

[ -n "$context$message" ] || exit 0
jq -cn --arg context "$context" --arg message "$message" '
    (if $context == "" then {}
     else {hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}} end)
    + (if $message == "" then {} else {systemMessage: $message} end)' 2>/dev/null
exit 0

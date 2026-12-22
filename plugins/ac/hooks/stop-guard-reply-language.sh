#!/bin/sh
# Stop guard: send an English final reply back once per prompt when the session's language is Turkish.
#
# Why. Measured 2026-11-17..12-01: Opus 5.5 at high answered 46 of 506 long replies to Turkish prompts
# in English (about 9%), mostly right after an agent report; Sonnet 5.5 at xhigh 1 of 388. The
# `language` setting reaches the model as an `isMeta` attachment on the main thread only (at session
# start, after a change and after a compaction), and the reply still drifts after English reports.
#
# Activation. The transcript, not the settings files: the last line holding a `language` attachment
# names the session's effective language (`"language":null` after a cleared preference). Only
# Turkish, türkçe, turkce or tr switches the guard on.
#
# Bounds. Blocks at most once per turn: a typed prompt or an agent report starts one, and a marker
# under TMPDIR holds that record's uuid, which the continuation does not change. Only a long English
# reply is judged, never while background work will wake the session (the interim "waiting" message),
# never when the user's prompt is English prose or asks for English text. Every other condition
# fails OPEN (exit 0, no output): a missing jq or perl, an unreadable transcript, an unwritable marker.

set -u

# Headless and SDK runs have a caller reading the printed result; a forced rewrite changes it.
case "${CLAUDE_CODE_ENTRYPOINT:-}" in sdk-*) exit 0 ;; esac

input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
printf '%s' "$input" | jq -e . >/dev/null 2>&1 || exit 0

agent_id="$(printf '%s' "$input" | jq -r '.agent_id // empty' 2>/dev/null)"
[ -z "$agent_id" ] || exit 0

session_id="$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)"
[ -n "$session_id" ] || exit 0
case "$session_id" in *[!A-Za-z0-9-]*) exit 0 ;; esac

transcript="$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)"
[ -n "$transcript" ] && [ -f "$transcript" ] && [ -r "$transcript" ] || exit 0

# A reply written while agents still run is an interim note; the report that wakes the session
# starts the turn whose reply is judged. lib/wake-count.jq decides, as for every Stop guard.
wake_count="$(printf '%s' "$input" \
    | jq -r --arg mode loose -f "$(dirname "$0")/lib/wake-count.jq" 2>/dev/null)" || exit 0
case "$wake_count" in '' | *[!0-9]*) exit 0 ;; esac
[ "$wake_count" -eq 0 ] || exit 0

# 1. The reply, reduced to prose: fenced blocks, inline code, URLs and quoted lines are the text the
#    user asked to keep verbatim or someone else's words, so they are not judged. This comes before
#    anything that opens the transcript: nearly every reply passes here, and over the week to
#    2026-12-22 scanning first cost 2.6 s at p95 and ran into the 10 s timeout six times.
reply="$(printf '%s' "$input" | jq -r '.last_assistant_message | strings' 2>/dev/null)"
[ -n "$reply" ] || exit 0

jq_defs='
def prose:
    gsub("```[\\s\\S]*?```"; " ") | gsub("~~~[\\s\\S]*?~~~"; " ")
    | gsub("`[^`\n]*`"; " ") | gsub("https?://\\S+"; " ")
    | split("\n") | map(select(test("^\\s*>") | not)) | join(" ")
    | gsub("\\s+"; " ") | sub("^ "; "") | sub(" $"; "");
def words:
    "ve|bir|bu|için|değil|ama|şu|olarak|yok|var|gibi|ile|daha|şimdi|bunu|tamam|sonra|kadar|edildi|eklendi";
def turkish:
    (gsub("[^çğıöşüÇĞİÖŞÜ]"; "") | length) >= 2
    or (gsub("[\\x27’]\\p{L}+"; "") | [match("\\b(" + words + ")\\b"; "gi")] | length) >= 2;
'

verdict="$(printf '%s' "$reply" | jq -Rrs "$jq_defs"'
    prose | if length < 160 then "short" elif turkish then "turkish" else "english" end' 2>/dev/null)"
[ "$verdict" = "english" ] || exit 0

# A scheduled checkpoint compacts the session after this turn and resumes it, so ending the turn is
# what the model was asked to do (lib/checkpoint-pending.sh).
if [ -r "$(dirname "$0")/lib/checkpoint-pending.sh" ]; then
    . "$(dirname "$0")/lib/checkpoint-pending.sh"
    ac_checkpoint_pending "$transcript" && exit 0
fi

# 2. Activation. perl finds the last language line and jq parses that one line only. BSD grep took
#    3.1 s over a 64 MB transcript where perl takes 0.15 s.
language="$(perl -ne '$last = $_ if index($_, q("attachment":{"type":"language")) >= 0; END { print $last // "" }' \
    "$transcript" 2>/dev/null | jq -r '.attachment.language // empty | ascii_downcase' 2>/dev/null)"
case "$language" in
    turkish | türkçe | turkce | tr) ;;
    *) exit 0 ;;
esac

# 3. The user's last typed prompt, selected as stop-guard-announce.sh last_request() does (a slash
#    command counts as its name plus arguments, injected records are skipped), and the uuid of the
#    record that started this turn: that prompt or a later agent report.
turn="$(tail -n 2000 "$transcript" 2>/dev/null | jq -Rcn '
    [inputs | fromjson? | select(.type == "user" and (.isMeta // false) == false and .toolUseResult == null)
     | . as $rec
     | ($rec.message.content
        | if type == "array" then map(select(.type == "text") | .text) | join("\n")
          elif type == "string" then . else empty end
        | select(length > 0)
        | if test("^\\s*<task-notification") then {uuid: $rec.uuid, report: true}
          elif test("^\\s*<command-(message|name)>") then
              ([capture("<command-name>(?<n>[^<]*)</command-name>").n] | first // "") as $name
              | ([capture("<command-args>(?<a>[\\s\\S]*?)</command-args>").a] | first // "") as $args
              | if ($args | length) > 0 then {uuid: $rec.uuid, text: "\($name) \($args)"} else empty end
          elif test("^\\s*(<system-reminder|Stop hook feedback|<local-command|<bash-|\\[Request interrupted|"
                    + "<cross-session|This session is being continued)") then empty
          else {uuid: $rec.uuid, text: .} end)]
    | {prompt: (map(select(.report | not)) | last), uuid: (last | .uuid)}
    | select(.prompt != null and .uuid != null)' 2>/dev/null)"
[ -n "$turn" ] || exit 0

turn_uuid="$(printf '%s' "$turn" | jq -r '.uuid // empty' 2>/dev/null)"
[ -n "$turn_uuid" ] || exit 0

# An English prompt of real length means the user switched language, and a prompt that asks for
# English text makes an English reply the answer; neither is drift.
switched="$(printf '%s' "$turn" | jq -r "$jq_defs"'
    .prompt.text
    | if test("ingilizce|İngilizce|english"; "i") then "yes"
      else prose | if turkish then "no" elif ([splits(" +")] | length) >= 6 then "yes" else "no" end end' 2>/dev/null)"
[ "$switched" = "no" ] || exit 0

# 4. The once-per-turn marker, under TMPDIR keyed by the session id (never the user's repository).
dir="${TMPDIR:-/tmp}/ac-reply-language"
[ -L "$dir" ] && exit 0
mkdir -p "$dir" 2>/dev/null || exit 0
[ -O "$dir" ] || exit 0
find "$dir" -type f -mtime +1 -delete 2>/dev/null
marker="$dir/$session_id"
[ -L "$marker" ] && exit 0
if [ -f "$marker" ]; then
    read -r last_uuid < "$marker" 2>/dev/null || last_uuid=""
    [ "$last_uuid" = "$turn_uuid" ] && exit 0
fi

reason="Your last reply to the user is in English, but this session's reply language is Turkish (the language setting)."
reason="$reason If another hook in this same stop asked you to keep working, do that first and write to the user in"
reason="$reason Turkish when you finish. Otherwise send the reply again in Turkish as your final message: the complete"
reason="$reason reply, not a note about the rewrite. Translate only your own words to the user; keep code, commands,"
reason="$reason paths, identifiers and quoted tool or agent output as they are. When the reply was an artifact the user"
reason="$reason asked for (a commit message, PR or issue text, docs, an email or message draft), do not translate or"
reason="$reason repeat it: your final message is one Turkish sentence about it. Agent briefs and SendMessage text stay"
reason="$reason English too."

# Record the block before emitting it. A marker we cannot persist would block again on the next
# stop, so failing open is the honest direction.
printf '%s\n' "$turn_uuid" > "$marker" 2>/dev/null || exit 0
jq -cn \
    --arg r "$reason" \
    --arg m "ac stop-guard-reply-language: asked for the reply in Turkish" \
    '{hookSpecificOutput: {hookEventName: "Stop", additionalContext: $r}, systemMessage: $m}'
exit 0

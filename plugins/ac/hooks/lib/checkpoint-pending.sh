# Sourced by every Stop guard: ac_checkpoint_pending <transcript_path> returns 0 when the turn that is
# ending just scheduled a checkpoint, and non-zero in every other case (including "cannot tell").
#
# The checkpoint tool (mcp__ac-checkpoint__checkpoint) compacts the session after the turn ends and
# resumes it, so ending the turn is exactly what it asked for and no guard may send the model back.
# Pending means, reading the last 300 transcript lines in order: the last tool_result belongs to a
# checkpoint call and its text starts with "Checkpoint scheduled:" ("No checkpoint needed:" and
# "Checkpoint not now:" do not), and nothing after it is a compact_boundary (the compaction ran) or a
# typed user prompt (a user record that carries no tool_result and is not isMeta, so the user came back).
# A later tool_result of any other tool means the turn went on, which the last-result rule covers.
#
# The tool_use id is looked up in the same tail; a result whose call fell outside it is not pending.
# Plain sh with one jq program. A missing or unreadable transcript, or a jq failure, reads as "not
# pending", which leaves each guard deciding exactly as it did before.

ac_checkpoint_pending() {
    _acc_transcript="${1:-}"
    [ -n "$_acc_transcript" ] && [ -f "$_acc_transcript" ] && [ -r "$_acc_transcript" ] || return 1
    command -v jq >/dev/null 2>&1 || return 1

    tail -n 300 "$_acc_transcript" 2>/dev/null | jq -Rne '
        def objs: if type == "array" then [.[] | objects] else [] end;
        def text: if type == "string" then .
            elif type == "array" then map(objects | select(.type == "text") | .text | strings) | join("")
            else "" end;
        reduce (inputs | fromjson? | objects) as $r ({ids: [], pending: false};
            if $r.type == "assistant" then
                .ids += [$r.message.content | objs[]
                    | select(.type == "tool_use" and .name == "mcp__ac-checkpoint__checkpoint") | .id]
            elif $r.type == "system" and $r.subtype == "compact_boundary" then
                .pending = false
            elif $r.type == "user" then
                ($r.message.content | objs) as $blocks
                | if any($blocks[]; .type == "tool_result") then
                    reduce ($blocks[] | select(.type == "tool_result")) as $t (.;
                        .pending = (any(.ids[]; . == $t.tool_use_id)
                            and (($t.content | text) | startswith("Checkpoint scheduled:"))))
                elif ($r.isMeta // false) then .
                elif ($r.message.content | type) == "string" or any($blocks[]; .type == "text") then
                    .pending = false
                else . end
            else . end)
        | .pending' >/dev/null 2>&1
}

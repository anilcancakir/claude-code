#!/bin/sh
# PreToolUse gate for memory-file writes, every session and every subagent.
#
# CLAUDE.md, CLAUDE.local.md, AGENTS.md, .claude/rules/*.md, PROJECT.md, DESIGN.md and ARCHITECTURE.md
# are loaded into every turn that reads them, so what an agent appends is paid for again and again. Left alone, agents
# append without the writer skill's rules (scope, size budget, one home per fact, paths: for anything
# file-specific): one project reached 33 rule files and 470 KB, one file 706 lines, written straight
# from main threads and subagents with no skill loaded. Before a Write, Edit or MultiEdit of one of
# these files this hook checks the session transcript for proof the matching writer skill was loaded,
# and when there is none it denies with the skill to load. A deny raises no prompt: the model reads
# the reason, loads the skill and retries.
#
# The skill counts as loaded when the transcript holds a Skill tool call for it, a Read of its
# SKILL.md, or a slash command that runs it (/ac:init-project invokes ac:claude-md-rules-creator).
# Plan workers (ac:plan-worker-quick, -junior, -junior-high, -senior, namespaced or bare) pass
# without proof: they run inside an /ac:execute or ac:flow slice whose orchestrator scoped the doc
# edit and whose briefing already carries the change, so the deny only made each one Read an 8 to
# 16 KB SKILL.md. Every other agent and the main thread keep the proof check. Auto-memory, vendored
# trees, references/, installed plugins and the skills' own templates under plugins/ac/skills/ pass.
# It fails open on a missing tool, an unreadable payload and a transcript it cannot read.
#
# Knob, read from the environment (settings.json `env` reaches hooks):
#   AC_MEMORY_FILE_GATE=0          turns the hook off

set -u

[ "${AC_MEMORY_FILE_GATE:-}" = "0" ] && exit 0

# 0. Read the payload. jq parses it and perl scans the transcript; without either, or without a payload, allow.
input="$(cat 2>/dev/null)" || exit 0
[ -n "$input" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
command -v perl >/dev/null 2>&1 || exit 0

file="$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty' 2>/dev/null)" || exit 0
[ -n "$file" ] || exit 0

# 1. Classify the file. Paths whose content is not this project's own memory pass first.
case "$file" in
    */.claude/projects/* | */node_modules/* | */vendor/* | */references/* | */.claude/plugins/* | \
        */plugins/ac/skills/*)
        exit 0
        ;;
esac

case "$file" in
    */.claude/rules/*.md)
        skill="ac:claude-md-rules-creator"
        dir="claude-md-rules-creator"
        ;;
    *)
        case "${file##*/}" in
            CLAUDE.md | CLAUDE.local.md | AGENTS.md)
                skill="ac:claude-md-rules-creator"
                dir="claude-md-rules-creator"
                ;;
            PROJECT.md)
                skill="ac:project-md-writer"
                dir="project-md-writer"
                ;;
            DESIGN.md)
                skill="ac:design-md-writer"
                dir="design-md-writer"
                ;;
            ARCHITECTURE.md)
                skill="ac:architecture-md-writer"
                dir="architecture-md-writer"
                ;;
            *) exit 0 ;;
        esac
        ;;
esac

agent_type="$(printf '%s' "$input" | jq -r '.agent_type // empty' 2>/dev/null)"
case "$agent_type" in
    ac:plan-worker-quick | ac:plan-worker-junior | ac:plan-worker-junior-high | ac:plan-worker-senior | \
        plan-worker-quick | plan-worker-junior | plan-worker-junior-high | plan-worker-senior)
        exit 0
        ;;
esac

transcript="$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)" || exit 0
[ -r "$transcript" ] || exit 0

# Inside a subagent the payload's transcript_path names the session, while the subagent's own turns
# (where a worker Reads the SKILL.md) sit beside it under <session>/subagents/agent-<agent_id>.jsonl.
# Search both, so a proof in either counts.
agent_id="$(printf '%s' "$input" | jq -r '.agent_id // empty' 2>/dev/null)"
agent_transcript=""
if [ -n "$agent_id" ]; then
    agent_transcript="${transcript%.jsonl}/subagents/agent-${agent_id}.jsonl"
    # No readable transcript of its own means no proof could ever show up: fail open, never loop.
    [ -r "$agent_transcript" ] || exit 0
fi

# 2. Look for proof the skill was loaded. The edit waits for this, so each scan is one perl pass that stops at
#    the first hit: BSD grep needs about 3 s per pass over a 64 MB transcript, perl 0.15 s.
#
# A Skill call or a Read of the SKILL.md. Inside a subagent only its own transcript counts: the parent
# having loaded the skill teaches the worker nothing. Transcript lines are compact JSON, but both
# spellings of the key separator are accepted.
skill_loaded() {
    perl -ne '
        BEGIN { ($skill, $dir) = splice(@ARGV, 0, 2) }
        if (((index($_, q("name":"Skill")) >= 0 || index($_, q("name": "Skill")) >= 0)
                && (index($_, qq("skill":"$skill")) >= 0 || index($_, qq("skill": "$skill")) >= 0))
            || ((index($_, q("name":"Read")) >= 0 || index($_, q("name": "Read")) >= 0)
                && index($_, qq(/skills/$dir/SKILL.md")) >= 0)) { $hit = 1; last }
        END { exit($hit ? 0 : 1) }
    ' "$skill" "$dir" "${agent_transcript:-$transcript}" 2>/dev/null
}

# A slash command is a user line whose content opens with the command marker; the same text quoted in a
# tool result or a file the session read sits inside other content, with escaped quotes, and does not count.
# It stays on the session transcript, since it is the parent's run that drives a subagent.
command_run() {
    perl -ne '
        BEGIN { $names = shift @ARGV }
        if (index($_, q("role":"user","content":"<command-)) >= 0
            && m{"role":"user","content":"<command-(?:message>|name>/)(?:$names)</command-}) { $hit = 1; last }
        END { exit($hit ? 0 : 1) }
    ' "$1" "$transcript" 2>/dev/null
}

commands="$skill"
# /ac:install writes the user's global CLAUDE.md block from its own template.
[ "$dir" = "claude-md-rules-creator" ] && commands="$skill|ac:init-project|ac:install"

skill_loaded && exit 0
command_run "$commands" && exit 0

# 3. Not loaded: deny, naming the skill and the SKILL.md a skill-less agent can Read.
skill_path="$(cd "$(dirname "$0")/.." && pwd)/skills/${dir}/SKILL.md"
reason="${file} is a memory file the ${skill} skill governs: scope, size budget, one home per fact, paths: for"
reason="${reason} anything file-specific. Load it first with the Skill tool (${skill}), or, if you have no Skill"
reason="${reason} tool, Read ${skill_path}, then retry this write following it."

jq -n --arg reason "$reason" '{
    hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: $reason
    }
}' 2>/dev/null
exit 0

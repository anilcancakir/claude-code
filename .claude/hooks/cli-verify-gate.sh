#!/bin/sh
# The cli/ac verify gate, a project PreToolUse hook on Bash plus its recorder.
#
#   sh cli-verify-gate.sh record   `bun run verify` runs this from cli/ac once typecheck, bun test and
#                                  test:node pass: it records the fingerprint of the cli/ac worktree.
#   sh cli-verify-gate.sh          the hook: denies a `git commit` or `git push` in this repository
#                                  whose cli/ac content matches none of the recorded fingerprints.
#
# It guards main. Another branch reaches main through a pull request, where CI runs the same three
# checks, so its commits and pushes pass unless the push names main or the command switches branch.
#
# A fingerprint is the sha256 of the sorted "<path> <blob id>" lines under cli/ac. Blob ids do not
# change when content is committed, so a record taken before a commit still matches the pushed HEAD.
# Records live in the git common directory (the last 20, so parallel worktrees do not void each
# other), and a worktree that verified a partial change unlocks the same commit in the main checkout.
#
# The hook sees the repository before the command runs, so a command that stages, commits or names
# a pathspec ahead of the commit or push it gates is denied whenever cli/ac has changes: the caller
# splits it into separate calls, which the gate can judge. The suite takes minutes, so the hook never
# runs it. Anything it cannot judge (no jq or git, unparseable input, another repository, a directory
# that does not exist yet) passes silently.
set -u

PACKAGE_NAME='"name": "@anilcancakir/ac-cli"'
SEP=$(printf '\037')
TAB=$(printf '\t')
KEEP=20

work=$(mktemp -d "${TMPDIR:-/tmp}/cli-verify-gate.XXXXXX") || exit 0
trap 'rm -rf "$work"' EXIT

# Sorted "<path> <blob>" lines on stdin, reduced to one hash.
digest() {
    shasum -a 256 | cut -d' ' -f1
}

# The worktree's files under cli/ac with their blob ids; pass -o to include untracked, unignored files.
worktree_lines() {
    if [ "${1:-}" = -o ]; then
        git ls-files -c -o --exclude-standard --deduplicate -- cli/ac
    else
        git ls-files -c --deduplicate -- cli/ac
    fi | while IFS= read -r path; do
        [ -f "$path" ] && printf '%s\n' "$path"
    done > "$work/paths"
    git hash-object --stdin-paths < "$work/paths" > "$work/blobs"
    paste -d' ' "$work/paths" "$work/blobs" | LC_ALL=C sort
}

index_lines() {
    git ls-files -s -- cli/ac | awk -F'\t' '{ split($1, f, " "); print $2 " " f[2] }' | LC_ALL=C sort
}

# The files under cli/ac at the revision $1.
revision_lines() {
    git ls-tree -r "$1" -- cli/ac | awk -F'\t' '{ split($1, f, " "); print $2 " " f[3] }' | LC_ALL=C sort
}

# What a push to main would send there: the source of the refspec among the \036-joined arguments $1
# whose destination is main. Prints nothing when none names main.
source_for_main() {
    printf '%s\n' "$1" | tr '\036' '\n' \
        | sed -nE -e 's#^\+?(refs/heads/)?main$#main#p' -e 's#^\+?([^:]+):(refs/heads/)?main$#\1#p' | head -n 1
}

marker() {
    printf '%s/ac-cli-verified' "$(git rev-parse --path-format=absolute --git-common-dir)"
}

is_ac_repo() {
    [ -f cli/ac/package.json ] && grep -qF "$PACKAGE_NAME" cli/ac/package.json
}

# True when cli/ac differs from HEAD in the index, the tracked worktree or an untracked file.
cli_dirty() {
    git diff --quiet HEAD -- cli/ac 2> /dev/null || return 0
    [ -n "$(git ls-files -o --exclude-standard -- cli/ac)" ]
}

deny() {
    jq -n --arg reason "cli-verify-gate: $1" \
        '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}'
}

# 1. Recorder: the checks already passed, so record what they ran on.
if [ "${1:-}" = record ]; then
    top=$(git rev-parse --show-toplevel) || exit 1
    cd "$top" || exit 1
    file=$(marker)
    worktree_lines -o > "$work/lines"
    fingerprint=$(digest < "$work/lines")
    { cat "$file" 2> /dev/null; printf '%s\n' "$fingerprint"; } | tail -n "$KEEP" > "$work/marker" || exit 1
    mv "$work/marker" "$file" && cp "$work/lines" "$file.lines" || exit 1
    printf 'cli-verify-gate: recorded %s\n' "$fingerprint"
    exit 0
fi

# 2. Hook: read the payload, fail open on anything unexpected.
command -v jq > /dev/null 2>&1 || exit 0
command -v git > /dev/null 2>&1 || exit 0
payload=$(cat)
tool=$(printf '%s' "$payload" | jq -r '.tool_name // empty' 2> /dev/null) || exit 0
[ "$tool" = Bash ] || exit 0
command_text=$(printf '%s' "$payload" | jq -r '.tool_input.command // empty' 2> /dev/null) || exit 0
cwd=$(printf '%s' "$payload" | jq -r '.cwd // empty' 2> /dev/null) || exit 0
[ -n "$cwd" ] || cwd=$PWD

# 3. Tokenize the command the way the shell would (quotes and backslashes respected, so a heredoc
#    message stays one argument), split it into segments on newline ; & | ( ), and emit one line per
#    `git commit` or `git push`: verb, directory, -a flag, whether an earlier segment changed the
#    index or HEAD, --include flag, and the pathspecs joined by \036.
targets=$(printf '%s' "$command_text" | awk -v SEP="$SEP" '
    function flush() { if (intok) { ntok++; toks[ntok] = tok } tok = ""; intok = 0 }
    function join_dir(base, d) { return (d ~ /^[\/~]/ || base == "") ? d : base "/" d }
    function segment(    i, j, k, t, n, letter, verb, dir, all, include, paths, dd) {
        flush()
        i = 1
        while (i <= ntok && toks[i] ~ /^[A-Za-z_][A-Za-z0-9_]*=/) i++
        if (i > ntok) { ntok = 0; return }
        if (toks[i] == "cd") {
            cdir = join_dir(cdir, i + 1 <= ntok ? toks[i + 1] : "~")
            ntok = 0
            return
        }
        if (toks[i] != "git") { ntok = 0; return }
        i++
        dir = cdir
        while (i <= ntok && toks[i] ~ /^-/) {
            if (toks[i] == "-C") { dir = join_dir(dir, toks[i + 1]); i += 2 }
            else if (toks[i] == "-c") { i += 2 }
            else { i++ }
        }
        verb = toks[i]
        if (verb ~ /^(add|rm|mv|restore|reset|stash|checkout|switch|merge|pull|rebase|cherry-pick|am|apply|revert)$/) {
            changed = 1
        }
        if (verb != "commit" && verb != "push") { ntok = 0; return }
        all = 0; include = 0; paths = ""; dd = 0
        for (j = i + 1; verb == "push" && j <= ntok; j++) {
            if (toks[j] == "--all" || toks[j] == "--branches" || toks[j] == "--mirror") all = 1
            else if (toks[j] !~ /^-/) paths = paths (paths == "" ? "" : "\036") toks[j]
        }
        for (j = i + 1; verb == "commit" && j <= ntok; j++) {
            t = toks[j]
            if (dd) { paths = paths (paths == "" ? "" : "\036") t; continue }
            if (t == "--") { dd = 1; continue }
            if (t ~ /^--(message|file|template|reuse-message|reedit-message|fixup|squash|author|date|cleanup|trailer)$/) { j++; continue }
            if (t ~ /^--/) { if (t == "--all") all = 1; if (t == "--include") include = 1; continue }
            if (t ~ /^-./) {
                n = length(t)
                for (k = 2; k <= n; k++) {
                    letter = substr(t, k, 1)
                    if (letter == "a") all = 1
                    else if (letter == "i") include = 1
                    else if (letter ~ /[mFCct]/) { if (k == n) j++; break }
                }
                continue
            }
            paths = paths (paths == "" ? "" : "\036") t
        }
        printf "%s%s%s%s%d%s%d%s%d%s%s\n", verb, SEP, dir, SEP, all, SEP, changed, SEP, include, SEP, paths
        if (verb == "commit") changed = 1
        ntok = 0
    }
    { text = text (NR > 1 ? "\n" : "") $0 }
    END {
        n = length(text); q = ""; tok = ""; intok = 0; ntok = 0; cdir = ""; changed = 0
        for (p = 1; p <= n; p++) {
            c = substr(text, p, 1)
            if (q == "\047") { if (c == "\047") q = ""; else tok = tok c; continue }
            if (q == "\"") {
                if (c == "\\" && p < n) { p++; tok = tok substr(text, p, 1); continue }
                if (c == "\"") q = ""; else tok = tok c
                continue
            }
            if (c == "\\" && p < n) { p++; tok = tok substr(text, p, 1); intok = 1; continue }
            if (c == "\047" || c == "\"") { q = c; intok = 1; continue }
            if (c == " " || c == "\t") { flush(); continue }
            if (c ~ /[\n;&|()]/) { segment(); continue }
            tok = tok c; intok = 1
        }
        segment()
    }
')
[ -n "$targets" ] || exit 0

split_reason="this command changes what the commit or push carries before it runs (staging, a pathspec or an earlier commit in the same command), so the gate cannot judge it while cli/ac has changes. Stage in one Bash call, then run \`git commit\` without a pathspec and \`git push\` each as a separate call."

# 4. Judge each target against the records `bun run verify` left.
printf '%s\n' "$targets" | while IFS="$SEP" read -r verb dir all changed include paths; do
    case "$dir" in
        "") target=$cwd ;;
        /*) target=$dir ;;
        "~"*) target=$HOME${dir#\~} ;;
        *) target=$cwd/$dir ;;
    esac
    top=$(cd "$target" 2> /dev/null && git rev-parse --show-toplevel 2> /dev/null) || continue
    is_ac=$(cd "$top" && is_ac_repo && echo yes)
    [ "$is_ac" = yes ] || continue

    # A branch that only reaches main through a pull request is checked by CI there.
    branch=$(cd "$top" && git symbolic-ref --quiet --short HEAD 2> /dev/null)
    if [ -n "$branch" ] && [ "$branch" != main ] && [ "$changed" = 0 ]; then
        [ "$verb" = commit ] && continue
        push_target=$(cd "$top" && git rev-parse --abbrev-ref '@{push}' 2> /dev/null)
        [ "$all" = 0 ] && [ "${push_target##*/}" != main ] && [ -z "$(source_for_main "$paths")" ] && continue
    fi

    # 4a. A pathspec commit carries worktree content the index does not show yet.
    if [ "$verb" = commit ] && [ -n "$paths" ]; then
        touched=$(cd "$target" && printf '%s' "$paths" | tr '\036' '\000' \
            | xargs -0 git diff --name-only HEAD -- 2> /dev/null | grep '^cli/ac/')
        if [ -n "$touched" ]; then
            deny "$split_reason"
            break
        fi
        [ "$include" = 1 ] || continue
    fi

    cd "$top" || continue

    # 4b. An earlier segment staged or committed, so the state seen now is not what will be sent.
    if [ "$changed" = 1 ] && cli_dirty; then
        deny "$split_reason"
        break
    fi

    # 4c. Skip what carries no cli/ac change, else take the lines this command would send.
    if [ "$verb" = commit ]; then
        if [ "$all" = 1 ]; then
            git diff --quiet HEAD -- cli/ac 2> /dev/null && git diff --cached --quiet -- cli/ac && continue
            worktree_lines > "$work/current"
        else
            git diff --cached --quiet -- cli/ac && continue
            index_lines > "$work/current"
        fi
    else
        # The base is main's own remote branch, not the upstream: a pushed branch equals its upstream
        # while none of it has reached main.
        source=$(source_for_main "$paths")
        [ "$all" = 1 ] && source=main
        [ -n "$source" ] || source=HEAD
        base=$(git merge-base "$source" origin/main 2> /dev/null) \
            || base=$(git merge-base "$source" origin/HEAD 2> /dev/null) || base=""
        [ -n "$base" ] && git diff --quiet "$base" "$source" -- cli/ac 2> /dev/null && continue
        revision_lines "$source" > "$work/current"
    fi

    file=$(marker)
    grep -qxF "$(digest < "$work/current")" "$file" 2> /dev/null && continue

    differs=""
    if [ -f "$file.lines" ]; then
        differs=$(LC_ALL=C comm -3 "$file.lines" "$work/current" | sed "s/^$TAB//; s/ [0-9a-f]*\$//" \
            | LC_ALL=C sort -u | head -n 5 | paste -s -d, -)
    fi
    hint=""
    [ -n "$differs" ] && hint=" Differs from the last record at: $differs."
    deny "the cli/ac content this $verb would carry has not passed \`bun run verify\` (typecheck, bun test, test:node), which this repository requires before every commit and push.$hint Run \`cd cli/ac && bun run verify\` as its own Bash call on exactly that content, then retry the $verb as a separate call. Untracked files under cli/ac count in the record, so stage or gitignore them; for a partial commit, run verify in a \`git worktree\` holding only the staged change (records are shared across worktrees)."
    break
done
exit 0

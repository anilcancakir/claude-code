import type { HistorySource } from "./history-store.ts";

/**
 * FTS5 query construction for the local history archive.
 *
 * Two separate hazards live here, which is why they share one module. The first is that raw user
 * text is not a valid FTS5 query: `node:sqlite` reads as a column filter, `C++` as a syntax error,
 * `a OR` as a dangling operator. Every one of those is an ordinary thing to type, so escaping is a
 * correctness requirement rather than hardening. The second is that FTS5 auxiliary functions
 * (`snippet()`, `bm25()`, `rank`) resolve only against a table named in the OUTER `FROM` clause, so
 * the cheap `rowid IN (SELECT rowid FROM turns_fts ...)` shape silently forecloses excerpts and
 * ranking. Each builder therefore picks its shape from what its mode actually needs.
 *
 * The module produces strings and parameter arrays only. It opens no database and reads no
 * filesystem, which is what lets its whole surface be asserted under `bun test`, where `node:sqlite`
 * cannot load at all.
 */

/** The only parameter types these builders bind. Every caller value arrives as one of these two. */
export type SqlParameter = string | number;

/**
 * A statement and its positional parameters, kept apart on purpose: no builder ever renders a
 * caller value into `sql`, so an injection into the FTS5 query grammar has no entry point.
 */
export interface SqlStatement {
    readonly sql: string;
    readonly params: readonly SqlParameter[];
}

/**
 * Metadata filters, applied against the `turns` table's own b-tree indexed columns rather than
 * against the FTS index, which has no b-tree on any column.
 *
 * Every field is optional and an absent field emits no clause. `role` and `kind` take concrete
 * values only: the tool schema's `"any"` default means "no filter", which callers express by
 * omitting the field. `includeSubagents` is the one inverted flag, since `true` is the default and
 * only `false` needs a clause.
 */
export interface HistoryQueryFilters {
    readonly path?: string;
    readonly since?: number;
    readonly until?: number;
    readonly role?: "user" | "assistant";
    readonly kind?: "prose" | "tool_use" | "tool_error";
    readonly includeSubagents?: boolean;
    readonly agentType?: string;
    readonly source?: HistorySource;
    /**
     * Absolute project folders whose turns, and those of every folder below them, stay out of the result. With any
     * listed, turns of an unknown project stay out too, since they may belong to one of them.
     */
    readonly hiddenProjects?: readonly string[];
}

/** A text search with no window, which is all the `count` mode needs. */
export interface HistoryCountQuery {
    readonly match: string;
    readonly filters: HistoryQueryFilters;
}

/** A text search plus the result window the `content` and `sessions` modes page through. */
export interface HistorySearchQuery extends HistoryCountQuery {
    readonly limit: number;
    readonly offset: number;
}

/**
 * One session, addressed by its opaque database key, narrowed by the same metadata filters every
 * other mode accepts. Carries no search term.
 *
 * The filters are not decoration. Measured on the shipped archive, 52 of 144 sessions hold both
 * main-thread and subagent turns under one session id, worst case 27,388 subagent turns against
 * 16,392 main ones, so a `read` builder that bound the session id alone handed back a window made
 * almost entirely of what the caller asked to exclude, while the tool still reported the filter as
 * applied.
 */
export interface HistorySessionRowCountQuery {
    readonly sessionId: string;
    /** Optional in the same sense as every field inside it: absent means "no filter, whole session". */
    readonly filters?: HistoryQueryFilters;
}

/** A window on one session: {@link HistorySessionRowCountQuery} plus the page it renders. */
export interface HistoryReadQuery extends HistorySessionRowCountQuery {
    readonly limit: number;
    readonly offset: number;
}

/**
 * Markers FTS5 wraps around each matched term inside a `snippet()` result. Exported because the
 * formatter preserves them in its output and needs to name them without duplicating the choice.
 */
export const SNIPPET_OPEN_MARKER = "«";

/** Closing counterpart of {@link SNIPPET_OPEN_MARKER}. */
export const SNIPPET_CLOSE_MARKER = "»";

// snippet()'s max_tokens argument must sit in 1..64 (fts5.html 5.1.3). 40 tokens lands near the
// 400-character excerpt the formatter renders, so the trim happens on a word boundary there rather
// than on a token boundary here.
const SNIPPET_MAX_TOKENS = 40;

const SNIPPET_ELLIPSIS = "…";

// FTS5 multiplies BM25 by -1, so a lower score is a better match and plain ascending order is
// correct. The recency term is deliberately tiny: `ts` is epoch millis (about 1.75e12), so dividing
// by 1e15 keeps the nudge under 0.002 while BM25 scores span whole numbers. It breaks ties towards
// the newer turn without letting recency outrank relevance.
//
// COALESCE is not defensive noise. `history-distill.ts` types a row's `ts` as `number | undefined`,
// so a turn whose `timestamp` is absent or unparseable stores NULL. In SQL `bm25(...) - NULL` is
// NULL, and NULL sorts FIRST under ASC, which would silently float every timestamp-less turn to the
// top of every search instead of ranking it. Measured on the real corpus, all 40,302 sampled
// conversational lines carry a string timestamp and `"timestamp":null` never appears, so this is a
// latent path rather than a live bug, but it corrupts ranking without erroring and the archive is
// permanent, so the guard stays.
const RANK_EXPRESSION = "bm25(turns_fts) - (COALESCE(t.ts, 0) / 1e15)";

// Backslash as the LIKE escape character, so a `%` or `_` inside a caller's path is matched
// literally instead of acting as a wildcard. SQLite treats no character as special inside a string
// literal, so '\' is a one-character string.
const LIKE_ESCAPE_CLAUSE = "ESCAPE '\\'";

const TURN_COLUMNS = [
    "t.id AS id",
    "t.uuid AS uuid",
    "t.session_id AS session_id",
    "t.project_path AS project_path",
    "t.ts AS ts",
    "t.role AS role",
    "t.kind AS kind",
    "t.is_sub AS is_sub",
    "t.agent_type AS agent_type",
    "t.source AS source",
] as const;

interface FilterFragments {
    readonly clauses: readonly string[];
    readonly params: readonly SqlParameter[];
}

const DOTLESS_I = "ı";
const DOTTED_CAPITAL_I = "İ";

/**
 * Cap on the OR group one token may fan out into, so a pathological word cannot expand without
 * bound. Five `i` positions fit under it; a sixth trips the fallback.
 */
const MAX_DOTLESS_I_VARIANTS = 32;

/**
 * Expands one token across every dotted/dotless `i` spelling.
 *
 * `unicode61` folds every Turkish letter EXCEPT `ı` (U+0131), which is a distinct letter rather
 * than a diacritic-bearing `i` and therefore indexes as its own token. Measured over the real
 * archive: `gecti` and `geçti` both return 906 hits and `gozden` and `gözden` both return 220, so
 * `ç` and `ö` fold; `bilgi` returns 663 and `bılgı` returns 0, so `ı` does not. The cost fell on
 * exactly the user this tool is for, a Turkish speaker typing ASCII: `calisiyor` found 138 of the
 * 1,896 hits `çalışıyor` found.
 *
 * Varying a token over that one axis is exactly sufficient rather than approximate, which is why
 * this needs no second index and no reindex: `calısıyor` returns 1,899 against `çalışıyor`'s
 * 1,896, the gap being only the rows the measuring session itself added in between. Every other
 * Turkish letter is already handled by the tokenizer.
 *
 * The expansion is strictly additive. Each variant joins its siblings under OR, so a query can
 * only gain the spellings it meant, never lose a hit it already had.
 */
function dotlessIVariants(token: string): readonly string[] {
    const canonical = token.replaceAll(DOTLESS_I, "i").replaceAll(DOTTED_CAPITAL_I, "i");

    // Code units, not code points, so these indices stay aligned with the array built below.
    // Splitting a surrogate pair is safe here: only ASCII `i` positions are ever rewritten, and
    // the halves rejoin unchanged.
    const characters = canonical.split("");
    const positions: number[] = [];
    characters.forEach((character, index) => {
        if (character === "i" || character === "I") {
            positions.push(index);
        }
    });

    if (positions.length === 0) {
        return [canonical];
    }

    const total = 2 ** positions.length;
    if (total > MAX_DOTLESS_I_VARIANTS) {
        // Past the cap, keep the two spellings that occur in bulk: all-dotted, which is what an
        // ASCII keyboard produces, and all-dotless. A word this long with a MIXED spelling is rare
        // enough to lose, and losing it costs a hit rather than correctness.
        return [canonical, withDotlessAt(characters, positions)];
    }

    const variants: string[] = [];
    for (let mask = 0; mask < total; mask += 1) {
        const selected = positions.filter((_, bit) => (mask & (1 << bit)) !== 0);
        variants.push(withDotlessAt(characters, selected));
    }

    return variants;
}

/** Rewrites the given code-unit positions to `ı`, leaving every other position untouched. */
function withDotlessAt(characters: readonly string[], positions: readonly number[]): string {
    const rewritten = [...characters];
    for (const position of positions) {
        rewritten[position] = DOTLESS_I;
    }

    return rewritten.join("");
}

/**
 * Escapes a user pattern into a valid FTS5 MATCH expression.
 *
 * Splits on whitespace, drops empty tokens, wraps each token in double quotes while doubling any
 * internal double quote, and appends the prefix star OUTSIDE the closing quote (`"term"*`, never
 * `"term*"`, per fts5.html 3.1 and 3.3). Tokens join with a single space, which FTS5 reads as an
 * implicit AND. Quoting is what neutralizes `:`, `+`, a leading `-` and a bare `OR`, all of which
 * are query-grammar syntax outside quotes and plain characters inside them.
 *
 * A token carrying an `i` in any of its four spellings additionally becomes a parenthesised OR
 * group over the dotted/dotless axis, per `dotlessIVariants`.
 *
 * Tokens join with an EXPLICIT `AND` rather than the implicit one a space gives. FTS5's implicit
 * AND is defined between adjacent phrases only, so a parenthesised group followed by a phrase is a
 * syntax error: `("search-history"* OR "search-hıstory"*) "pattern"*` fails with
 * `fts5: syntax error near ""pattern""`. The explicit operator is identical in meaning for the
 * unexpanded case, and it is what makes the expanded one legal.
 *
 * @param pattern Raw text as the caller typed it.
 * @param opts `prefix: true` makes every token a prefix term.
 * @returns The MATCH expression, or an empty string when the pattern holds no tokens. An empty
 *          expression is not a valid MATCH operand (FTS5 throws `syntax error near ""`), so callers
 *          treat it as "no text filter" and the builders here refuse to bind one.
 */
export function toMatchExpression(pattern: string, opts: { prefix: boolean }): string {
    const suffix = opts.prefix ? "*" : "";

    return pattern
        .split(/\s+/)
        .filter((token) => token !== "")
        .map((token) => {
            const terms = dotlessIVariants(token)
                .map((variant) => `"${variant.replaceAll("\"", "\"\"")}"${suffix}`);

            if (terms.length === 1) {
                return terms.join("");
            }

            return `(${terms.join(" OR ")})`;
        })
        .join(" AND ");
}

/**
 * Builds the `content` mode statement: one row per matching turn, with an excerpt and a ranking.
 *
 * Uses the join shape, because `snippet()` and `bm25()` need `turns_fts` in the outer `FROM`. The
 * FTS table stays unaliased; aliasing it breaks the implicit MATCH operand. Selects the `turns`
 * metadata columns under their own names plus a `snippet` column.
 *
 * The join is a `CROSS JOIN` because SQLite never reorders one, so FTS stays the outer loop and
 * MATCH runs once. With a plain `JOIN`, a `kind` plus `since` or `until` filter made the planner
 * drive the loop from the `turns_kind_ts` index and re-run MATCH per outer row: 260 s against 59 ms
 * on a real archive, with the MCP server's event loop blocked throughout. The sessions block below
 * uses the same join for the same reason.
 *
 * @throws Error when `match` is empty, which FTS5 rejects rather than treating as "match all".
 */
export function buildContentQuery(query: HistorySearchQuery): SqlStatement {
    assertNonEmptyMatch(query.match, "content");

    const filters = buildFilterFragments(query.filters);
    const columns = [
        ...TURN_COLUMNS,
        `snippet(turns_fts, 0, '${SNIPPET_OPEN_MARKER}', '${SNIPPET_CLOSE_MARKER}', `
            + `'${SNIPPET_ELLIPSIS}', ${SNIPPET_MAX_TOKENS}) AS snippet`,
    ];

    const sql = [
        `SELECT ${columns.join(", ")}`,
        "FROM turns_fts",
        "CROSS JOIN turns t ON t.id = turns_fts.rowid",
        whereClause(filters.clauses),
        `ORDER BY ${RANK_EXPRESSION} ASC`,
        "LIMIT ? OFFSET ?",
    ].join("\n");

    return {
        sql,
        params: [
            query.match,
            ...filters.params,
            query.limit,
            query.offset,
        ],
    };
}

/**
 * Builds the `sessions` mode statement: one row per session, ranked by its best-scoring turn.
 *
 * Collapsing happens in SQL rather than after the fetch, so `LIMIT` counts sessions instead of
 * turns and a single chatty session cannot fill the whole window. `project_path` is aggregated with
 * `MAX` rather than left bare: a relocated session holds more than one path and the renderer needs
 * one deterministic label for it.
 *
 * The nesting is not stylistic. Measured on node v22.17.1 against this schema,
 * `MIN(bm25(turns_fts) - ...)` throws "unable to use function bm25 in the requested context": an
 * FTS5 auxiliary function cannot be evaluated inside an aggregate. So the rank is computed in the
 * inner block, where `turns_fts` is in `FROM` and the context is an ordinary expression, and the
 * outer block aggregates it as a plain column. `MIN` is the best score because FTS5 negates BM25.
 *
 * `MATERIALIZED` is load-bearing for the same reason. On SQLite 3.50.0, both a plain subquery and a
 * plain `WITH hit AS (...)` get flattened into the outer aggregate query, which reintroduces the
 * rejected context; the barrier is what keeps the two blocks separate.
 *
 * @throws Error when `match` is empty.
 */
export function buildSessionsQuery(query: HistorySearchQuery): SqlStatement {
    assertNonEmptyMatch(query.match, "sessions");

    const filters = buildFilterFragments(query.filters);
    const hitColumns = [
        "t.session_id AS session_id",
        "t.project_path AS project_path",
        "t.ts AS ts",
        "t.source AS source",
        `${RANK_EXPRESSION} AS score`,
    ];
    // `source` is aggregated like `project_path` only because SQL demands an aggregate here: every
    // turn of one session comes from one tool's transcript, so the MAX is that tool.
    const columns = [
        "hit.session_id AS session_id",
        "MAX(hit.project_path) AS project_path",
        "MAX(hit.source) AS source",
        "COUNT(*) AS hits",
        "MIN(hit.ts) AS first_ts",
        "MAX(hit.ts) AS last_ts",
        "MIN(hit.score) AS score",
    ];

    const sql = [
        "WITH hit AS MATERIALIZED (",
        `    SELECT ${hitColumns.join(", ")}`,
        "    FROM turns_fts",
        "    CROSS JOIN turns t ON t.id = turns_fts.rowid",
        `    ${whereClause(filters.clauses, { indent: "    " })}`,
        ")",
        `SELECT ${columns.join(", ")}`,
        "FROM hit",
        "GROUP BY hit.session_id",
        "ORDER BY score ASC",
        "LIMIT ? OFFSET ?",
    ].join("\n");

    return {
        sql,
        params: [
            query.match,
            ...filters.params,
            query.limit,
            query.offset,
        ],
    };
}

/**
 * Builds the `count` mode statement: match, session and project totals in one row.
 *
 * This is the one mode that needs no auxiliary function, so it takes the cheaper subquery shape and
 * leaves `turns_fts` out of the outer `FROM` entirely. `t.rowid` is `t.id`, since an
 * `INTEGER PRIMARY KEY` column IS the rowid, which is what makes the subquery a direct rowid lookup.
 *
 * @throws Error when `match` is empty.
 */
export function buildCountQuery(query: HistoryCountQuery): SqlStatement {
    assertNonEmptyMatch(query.match, "count");

    const filters = buildFilterFragments(query.filters);
    const columns = [
        "COUNT(*) AS matches",
        "COUNT(DISTINCT t.session_id) AS sessions",
        "COUNT(DISTINCT t.project_path) AS projects",
    ];

    const sql = [
        `SELECT ${columns.join(", ")}`,
        "FROM turns t",
        whereClause([
            "t.rowid IN (SELECT rowid FROM turns_fts WHERE turns_fts MATCH ?)",
            ...filters.clauses,
        ], { withMatch: false }),
    ].join("\n");

    return {
        sql,
        params: [
            query.match,
            ...filters.params,
        ],
    };
}

/**
 * Builds the `projects` mode statement: one row per project, ordered by how much of the match it
 * holds.
 *
 * Answers "which projects on this machine did I work on this in", which `count` could only answer
 * as a bare number ("in 29 projects") and `sessions` only at session granularity, repeating a
 * project once per session and leaving the caller to dedupe across pages.
 *
 * Takes the cheap subquery shape rather than the `sessions` CTE, because ordering by hit volume
 * needs no auxiliary function: `MIN(bm25(...))` is what forces `sessions` into
 * `WITH ... AS MATERIALIZED`, and there is no reason to pay for that here. `hits DESC` also beats
 * relevance for this question, since "the project I did this in" is the one that mentions it most,
 * and `last_ts DESC` breaks the tie towards the project still in use.
 *
 * @throws Error when `match` is empty.
 */
export function buildProjectsQuery(query: HistorySearchQuery): SqlStatement {
    assertNonEmptyMatch(query.match, "projects");

    const filters = buildFilterFragments(query.filters);
    const columns = [
        "t.project_path AS project_path",
        "COUNT(*) AS hits",
        "COUNT(DISTINCT t.session_id) AS sessions",
        "MIN(t.ts) AS first_ts",
        "MAX(t.ts) AS last_ts",
    ];

    const sql = [
        `SELECT ${columns.join(", ")}`,
        "FROM turns t",
        whereClause([
            "t.rowid IN (SELECT rowid FROM turns_fts WHERE turns_fts MATCH ?)",
            ...filters.clauses,
        ], { withMatch: false }),
        "GROUP BY t.project_path",
        "ORDER BY hits DESC, last_ts DESC",
        "LIMIT ? OFFSET ?",
    ].join("\n");

    return {
        sql,
        params: [
            query.match,
            ...filters.params,
            query.limit,
            query.offset,
        ],
    };
}

/**
 * Counts the distinct projects a `projects` search spans, so the renderer can say how many it
 * withheld rather than implying the page is the whole answer.
 *
 * @throws Error when `match` is empty.
 */
export function buildProjectCountQuery(query: HistoryCountQuery): SqlStatement {
    assertNonEmptyMatch(query.match, "projects");

    const filters = buildFilterFragments(query.filters);

    const sql = [
        "SELECT COUNT(DISTINCT t.project_path) AS total_projects",
        "FROM turns t",
        whereClause([
            "t.rowid IN (SELECT rowid FROM turns_fts WHERE turns_fts MATCH ?)",
            ...filters.clauses,
        ], { withMatch: false }),
    ].join("\n");

    return {
        sql,
        params: [
            query.match,
            ...filters.params,
        ],
    };
}

/**
 * Builds the `read` mode statement: a chronological window on one session, with no MATCH at all.
 *
 * That absence is the point. `read` is how a caller opens the conversation a hit came from, so it
 * has to work with no pattern, and a MATCH clause would both require one and reorder the rows away
 * from reading order. `session_id` is an opaque database key bound as a parameter; it never reaches
 * a filesystem path. The `t.id` tiebreak keeps paging stable when two turns share a millisecond.
 *
 * The metadata filters bind here exactly as they do in the three searching modes, so `read` is not
 * the one mode where `include_subagents`, `role` or `kind` is quietly ignored while the tool reports
 * it as applied. {@link buildSessionRowCountQuery} counts over the same clauses, which is what keeps
 * the rendered window position honest about the total it is a window on.
 */
export function buildReadQuery(query: HistoryReadQuery): SqlStatement {
    const filters = buildFilterFragments(query.filters ?? {});
    const columns = [
        ...TURN_COLUMNS,
        "t.body AS body",
    ];

    const sql = [
        `SELECT ${columns.join(", ")}`,
        "FROM turns t",
        whereClause(["t.session_id = ?", ...filters.clauses], { withMatch: false }),
        "ORDER BY t.ts ASC, t.id ASC",
        "LIMIT ? OFFSET ?",
    ].join("\n");

    return {
        sql,
        params: [
            query.sessionId,
            ...filters.params,
            query.limit,
            query.offset,
        ],
    };
}

/**
 * Builds the row count for one session's filtered turns, which is what `read` mode's window position
 * ("turns 5-24 of 312") and its withheld count are stated against.
 *
 * Separate from {@link buildCountQuery} because that one requires a MATCH expression and `read` mode
 * deliberately has none. It shares `buildReadQuery`'s WHERE clause exactly, minus the paging: a total
 * counted over the unfiltered session would report a window drawn from 300 filtered turns as
 * "turns 1-12 of 43,780", and the withheld count derived from it would be fiction.
 */
export function buildSessionRowCountQuery(query: HistorySessionRowCountQuery): SqlStatement {
    const filters = buildFilterFragments(query.filters ?? {});

    const sql = [
        "SELECT COUNT(*) AS total_turns",
        "FROM turns t",
        whereClause(["t.session_id = ?", ...filters.clauses], { withMatch: false }),
    ].join("\n");

    return {
        sql,
        params: [
            query.sessionId,
            ...filters.params,
        ],
    };
}

/**
 * Refuses an empty MATCH operand.
 *
 * FTS5 answers an empty match expression with `fts5: syntax error near ""`, so binding one turns a
 * whitespace-only pattern into a thrown query. Callers validate the pattern before reaching here;
 * this is the backstop that keeps the invalid statement from ever being built.
 */
function assertNonEmptyMatch(match: string, mode: string): void {
    if (match.trim() === "") {
        throw new Error(`the ${mode} query needs a non-empty MATCH expression; FTS5 rejects an empty one`);
    }
}

/**
 * Renders the metadata filters into clause fragments plus their parameters, in one fixed order so
 * the positional parameters line up with the placeholders as they appear in the text.
 */
function buildFilterFragments(filters: HistoryQueryFilters): FilterFragments {
    const clauses: string[] = [];
    const params: SqlParameter[] = [];

    // 1. Path is a substring match on the stored project path, which subsumes the prefix case and
    //    lets a caller pass a bare directory name. LIKE wildcards inside the value are escaped.
    if (filters.path !== undefined) {
        clauses.push(`t.project_path LIKE ? ${LIKE_ESCAPE_CLAUSE}`);
        params.push(toSubstringPattern(filters.path));
    }

    // 2. The time window is epoch millis against the indexed `ts` column, inclusive at both ends.
    if (filters.since !== undefined) {
        clauses.push("t.ts >= ?");
        params.push(filters.since);
    }
    if (filters.until !== undefined) {
        clauses.push("t.ts <= ?");
        params.push(filters.until);
    }

    if (filters.role !== undefined) {
        clauses.push("t.role = ?");
        params.push(filters.role);
    }
    if (filters.kind !== undefined) {
        clauses.push("t.kind = ?");
        params.push(filters.kind);
    }

    // 3. Only the exclusion needs a clause, and it compares against a literal 0 rather than a bound
    //    value, because the flag is a mode of this query and not a caller-supplied datum.
    if (filters.includeSubagents === false) {
        clauses.push("t.is_sub = 0");
    }

    if (filters.agentType !== undefined) {
        clauses.push("t.agent_type = ?");
        params.push(filters.agentType);
    }
    if (filters.source !== undefined) {
        clauses.push("t.source = ?");
        params.push(filters.source);
    }

    // 4. A folder hides itself and what is below it, never a sibling that only starts with its name. LIKE ignores
    //    ASCII case, which matches how a case-insensitive file system treats the same path. The first clause also
    //    drops a NULL path, so the ones after it never compare against one.
    const hiddenProjects = filters.hiddenProjects ?? [];
    if (hiddenProjects.length > 0) {
        clauses.push("t.project_path <> ''");
    }
    for (const root of hiddenProjects) {
        clauses.push(
            `NOT (t.project_path LIKE ? ${LIKE_ESCAPE_CLAUSE} OR t.project_path LIKE ? ${LIKE_ESCAPE_CLAUSE})`,
        );
        params.push(escapeLike(root), `${escapeLike(root)}/%`);
    }

    return {
        clauses,
        params,
    };
}

/** Wraps a caller value as a LIKE substring pattern. */
function toSubstringPattern(value: string): string {
    return `%${escapeLike(value)}%`;
}

/** Escapes the two LIKE wildcards, and the escape character itself, so the value matches literally. */
function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Assembles the WHERE clause. `withMatch` prepends the FTS operand for the join shape, where the
 * MATCH sits in the outer WHERE; the count shape passes its own subquery in as the first clause.
 * `indent` keeps the continuation lines aligned when the clause sits inside a nested block.
 */
function whereClause(clauses: readonly string[], opts: { withMatch?: boolean; indent?: string } = {}): string {
    const all = opts.withMatch === false ? clauses : ["turns_fts MATCH ?", ...clauses];

    return `WHERE ${all.join(`\n${opts.indent ?? ""}  AND `)}`;
}

/**
 * Names the pattern tokens the tokenizer will strip down to a near-match-all prefix.
 *
 * `unicode61` drops punctuation rather than searching it, so a regex-shaped or symbol-heavy word
 * silently becomes whatever alphanumeric run survives. Measured on the real archive: `C++` searches
 * the bare prefix `c` and returns 168,101 of the 189,644 indexed turns, an answer that looks like a
 * result and carries no information. The tool description says this, but a caller who has already
 * typed the query is past reading the description; the answer itself has to say it.
 *
 * Only the LAST run matters, because that is the one the prefix star attaches to: `node:sqlite`
 * keeps `sqlite` and searches usefully, while `C++` and `C#` keep one character and do not.
 *
 * @returns One entry per degraded token, as `[token, survivingRun]`, in the order typed.
 */
export function degradedTokens(pattern: string): readonly (readonly [string, string])[] {
    const degraded: (readonly [string, string])[] = [];

    for (const token of pattern.split(/\s+/).filter((candidate) => candidate !== "")) {
        const runs = token.split(/[^\p{L}\p{N}]+/u).filter((run) => run !== "");
        const surviving = runs.at(-1);

        // A token made entirely of punctuation contributes no searchable run at all; the empty
        // match expression it produces is refused upstream, so it is not this function's warning.
        if (surviving === undefined || surviving.length > 2 || surviving === token) {
            continue;
        }

        degraded.push([token, surviving]);
    }

    return degraded;
}

import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Command } from "commander";
import {
    addNote,
    importHub,
    markRedrawn,
    pendingRevisions,
    setStatus,
    upsertDecision,
    upsertGroup,
    upsertItem,
} from "./review-hub.ts";
import type { ItemInput } from "./review-hub.ts";
import {
    DECISION_STATUSES,
    ITEM_KINDS,
    ITEM_STATUSES,
    kindForPath,
    LANGS,
    parseOneOf,
    ReviewError,
} from "./review-model.ts";
import type {
    Anchor,
    Artifact,
    Decision,
    DecisionOption,
    Hub,
    Item,
    ItemStatus,
    Note,
    Pin,
    ReviewEvent,
} from "./review-model.ts";
import { ReviewStore } from "./review-store.ts";

const DEFAULT_WATCH_INTERVAL_MS = 500;
const DETACH_POLL_MS = 100;
const DETACH_TIMEOUT_MS = 5_000;

/** The order the summary line lists item statuses in: what needs the user first, what is done last. */
const SUMMARY_ORDER: readonly ItemStatus[] = [
    "review",
    "redo",
    "approved",
    "planned",
    "archived",
];

/** What the user does, as opposed to what the agent does; `watch` prints only these by default. */
const USER_EVENT_TYPES: ReadonlySet<string> = new Set(["answer", "round"]);

interface DirOpts {
    readonly dir: string;
}

interface InitOpts extends DirOpts {
    readonly title?: string;
    readonly lang: string;
}

interface GroupOpts extends DirOpts {
    readonly name: string;
    readonly description?: string;
}

interface ArtifactOpts {
    readonly kind?: string;
    readonly src?: string;
    readonly still?: string;
    readonly width?: string;
}

interface AddOpts extends DirOpts, ArtifactOpts {
    readonly name?: string;
    readonly body?: string;
    readonly previous: string[];
    readonly group?: string;
    readonly brief?: string;
    readonly summary?: string;
    readonly status?: string;
    readonly link: string[];
    readonly meta: string[];
    readonly note?: string;
}

interface DecisionOpts extends DirOpts, ArtifactOpts {
    readonly title: string;
    readonly option: string[];
    readonly optionSrc: string[];
    readonly recommend?: string;
    readonly context?: string;
    readonly example?: string;
    readonly group?: string;
    readonly note?: string;
}

interface ListOpts extends DirOpts {
    readonly status?: string;
    readonly json?: boolean;
}

interface ServeOpts extends DirOpts {
    readonly port?: string;
    readonly open?: boolean;
    readonly detach?: boolean;
}

interface WatchOpts extends DirOpts {
    readonly after?: string;
    readonly untilRound?: boolean;
    readonly all?: boolean;
    readonly interval: string;
}

interface ExportOpts extends DirOpts {
    readonly status?: string;
    readonly force?: boolean;
}

/** Registers `ac review` and its subcommands on `program`. Review failures print to stderr and exit 1. */
export function registerReviewCommands(program: Command): void {
    const review = program
        .command("review")
        .description(
            "A project-scoped review hub in <project>/.ac/review/: present artifacts and decisions, "
                + "let the user answer in a browser, and tail every answer with `review watch`.",
        );
    const sub = (spec: string, description: string): Command => review
        .command(spec)
        .description(description)
        .option("--dir <path>", "Project root holding .ac/review/.", process.cwd());

    sub("init", "Create .ac/review/ with an empty hub (safe to repeat).")
        .option("--title <value>", "Hub title (defaults to the project folder name).")
        .option("--lang <value>", `Browser language: ${LANGS.join("|")}.`, "en")
        .action(guarded((opts: InitOpts): void => {
            const root = resolve(opts.dir);
            const lang = parseOneOf(opts.lang, LANGS, "--lang");
            const { store, created, gitignore } = ReviewStore.init(root, { title: opts.title ?? basename(root), lang });
            print(`review hub ready: ${store.dir} (${created ? "created" : "existing"}; gitignore ${gitignore})`);
        }));

    sub("group <id>", "Add a group, or replace the one with this id.")
        .requiredOption("--name <value>", "Group name.")
        .option("--description <value>", "What the group holds.")
        .action(guarded((id: string, opts: GroupOpts): void => {
            const store = openStore(opts);
            const existed = store.read().groups.some((group) => group.id === id);
            upsertGroup(store, { id, name: opts.name, description: opts.description });
            print(`${existed ? "updated" : "added"} group ${id}`);
        }));

    withArtifactOptions(sub("add <id>", "Present an artifact for review, or update the one with this id."))
        .option("--name <value>", "Display name (required for a new item).")
        .option("--body <markdown>", "A description shown instead of, or under, a file (a screen specified in words).")
        // Not --version: the root program owns that flag and would print the CLI version instead.
        .option("--previous <label=path>", "An earlier file of this item, oldest first (repeatable).", collect, [])
        .option("--group <id>", "Group id (the group must exist).")
        .option("--brief <value>", "What the reviewer should look at.")
        .option("--summary <value>", "One-line summary.")
        .option("--status <value>", `Status (default review for a new item): ${ITEM_STATUSES.join("|")}.`)
        .option("--link <to=label>", "Link to another item (repeatable).", collect, [])
        .option("--meta <key=value>", "Free metadata (repeatable).", collect, [])
        .option("--note <value>", "Append an agent note.")
        .action(guarded((id: string, opts: AddOpts): void => {
            const store = openStore(opts);
            const root = store.root;
            const existed = store.read().items.some((item) => item.id === id);
            if (!existed && opts.name === undefined) {
                throw new ReviewError("a new item needs --name");
            }
            if (!existed && opts.src === undefined && opts.body === undefined) {
                throw new ReviewError("a new item needs --src, --body, or both");
            }
            const input: ItemInput = {
                id,
                name: opts.name,
                group: opts.group,
                ...artifactInput(root, opts),
                status: opts.status === undefined ? undefined : parseOneOf(opts.status, ITEM_STATUSES, "--status"),
                body: opts.body,
                versions: opts.previous.length === 0 ? undefined : opts.previous.map((raw) => {
                    const [label, path] = splitPair(raw, "--previous", "label=path");
                    return { label, src: projectFile(root, path, "--previous") };
                }),
                brief: opts.brief,
                summary: opts.summary,
                links: opts.link.length === 0 ? undefined : opts.link.map((raw) => {
                    const [to, label] = splitPair(raw, "--link", "to=label");
                    return { to, label };
                }),
                meta: opts.meta.length === 0
                    ? undefined
                    : Object.fromEntries(opts.meta.map((raw) => splitPair(raw, "--meta", "key=value"))),
                note: opts.note,
            };
            const item = upsertItem(store, input);
            print(`${existed ? "updated" : "added"} ${item.id} (${item.status})`);
        }));

    const decisionHelp = "Put a question with options to the user, or update the one with this id.";
    withArtifactOptions(sub("decision <id>", decisionHelp))
        .requiredOption("--title <value>", "The question.")
        .option(
            "--option <label[::note]>",
            "An option, with an optional note after `::` (repeatable, two or more).",
            collect,
            [],
        )
        .option(
            "--option-src <label::path>",
            "A file showing one option on its own card, kind from the extension (repeatable). "
                + "Options updated without it keep their file.",
            collect,
            [],
        )
        .option("--recommend <label>", "The label of the option to mark recommended.")
        .option("--context <value>", "Background the user needs to decide.")
        .option("--example <value>", "An example of what the options mean.")
        .option("--group <id>", "Group id (the group must exist).")
        .option("--note <value>", "Append an agent note.")
        .action(guarded((id: string, opts: DecisionOpts): void => {
            const store = openStore(opts);
            const stored = store.read().decisions.find((decision) => decision.id === id);
            if (stored === undefined && opts.option.length < 2) {
                throw new ReviewError("a new decision needs two or more --option");
            }
            // No --option keeps the stored options, so a note or a title fix need not restate them.
            const options = opts.option.length === 0
                ? stored?.options ?? []
                : parseOptions(opts.option, opts.recommend);
            const decision = upsertDecision(store, {
                id,
                title: opts.title,
                group: opts.group,
                ...artifactInput(store.root, opts),
                context: opts.context,
                example: opts.example,
                options: opts.option.length === 0 && opts.optionSrc.length === 0
                    ? undefined
                    : attachOptionSources(store.root, options, opts.optionSrc),
                note: opts.note,
            });
            const existed = stored !== undefined;
            print(`${existed ? "updated" : "added"} decision ${decision.id} (${decision.status})`);
        }));

    sub("redrawn <id>", "Tell the reviewer an item was revised and put it back in review.")
        .requiredOption("--note <value>", "What changed.")
        .action(guarded((id: string, opts: DirOpts & { note: string }): void => {
            markRedrawn(openStore(opts), id, opts.note);
            print(`${id} back in review`);
        }));

    sub("note <id>", "Append an agent note to an item (or a decision with --decision).")
        .requiredOption("--text <value>", "The note.")
        .option("--decision", "The id names a decision.")
        .action(guarded((id: string, opts: DirOpts & { text: string; decision?: boolean }): void => {
            const target = opts.decision === true ? "decision" : "item";
            addNote(openStore(opts), target, id, opts.text);
            print(`noted ${target}:${id}`);
        }));

    sub("status <id> <status>", "Move an item to a status.")
        .option("--note <value>", "Why.")
        .action(guarded((id: string, status: string, opts: DirOpts & { note?: string }): void => {
            const item = setStatus(openStore(opts), id, parseOneOf(status, ITEM_STATUSES, "status"), opts.note);
            print(`${item.id} -> ${item.status}`);
        }));

    sub("import <file>", "Merge a hub JSON document into the hub by id.")
        .action(guarded((file: string, opts: DirOpts): void => {
            const counts = importHub(openStore(opts), readJson(file));
            print(`imported ${counts.groups} groups, ${counts.items} items, ${counts.decisions} decisions`);
        }));

    sub("list", "List the revisions the agent owes (status redo), or the items in --status.")
        .option("--status <value>", `List items in this status: ${ITEM_STATUSES.join("|")}.`)
        .option("--json", "Print { items, hub } as JSON.")
        .action(guarded((opts: ListOpts): void => {
            const hub = openStore(opts).read();
            const status = opts.status === undefined ? undefined : parseOneOf(opts.status, ITEM_STATUSES, "--status");
            const listed = listedItems(hub, status);
            if (opts.json === true) {
                print(JSON.stringify({ items: listed.map(({ item }) => item), hub: hubSummary(hub) }, null, 2));
                return;
            }
            for (const { item, note } of listed) {
                print(listBlock(item, note).join("\n"));
            }
            print(summaryLine(hub));
        }));

    sub("show <id>", "Show an item or decision with its full notes history, oldest first.")
        .option("--json", "Print the entity as JSON.")
        .action(guarded((id: string, opts: DirOpts & { json?: boolean }): void => {
            const hub = openStore(opts).read();
            const entity = hub.items.find((item) => item.id === id)
                ?? hub.decisions.find((decision) => decision.id === id);
            if (entity === undefined) {
                throw new ReviewError(`unknown item or decision "${id}"`);
            }
            print(opts.json === true ? JSON.stringify(entity, null, 2) : showLines(entity).join("\n"));
        }));

    sub("serve", "Serve the review UI in the browser; the first free port of 8766..8799 unless --port.")
        .option("--port <n>", "Port to listen on (0 picks a free one).")
        .option("--open", "Open the browser at the URL.")
        .option("--detach", "Start the server in the background, print its URL and pid, and exit.")
        .action(guarded(runServe));

    sub("watch", "Tail the user's answers as one line each; run it under Claude Code's Monitor tool.")
        .option("--after <n>", "Print events after this seq (default: only events from now on).")
        .option("--until-round", "Exit 0 right after printing a round event.")
        .option("--all", "Also print the agent's own events (upsert, redrawn, note, status).")
        .option("--interval <ms>", "Poll interval.", String(DEFAULT_WATCH_INTERVAL_MS))
        .action(guarded(runWatch));

    sub("export <out>", "Write a read-only static copy of the hub to <out>, for a static host or opening from disk.")
        .option(
            "--status <list>",
            `Comma-separated item statuses to keep (default: all but archived): ${ITEM_STATUSES.join("|")}.`,
        )
        .option("--force", "Write into a non-empty folder that holds no earlier export (deletes nothing).")
        .action(guarded(runExport));
}

/**
 * One events.jsonl entry as exactly one line: `#<seq> <WHAT> <target>:<id> round:<n>`, then
 * ` | `-separated detail (option, note, pins, round summary). Newlines inside text become spaces.
 */
export function formatReviewEvent(event: ReviewEvent): string {
    const ref = `${event.target}:${event.id}`;
    const note = event.note === undefined || event.note === "" ? [] : [oneLine(event.note)];
    const prefix = `#${event.seq}`;
    switch (event.type) {
        case "answer":
            return [
                `${prefix} ${event.verdict?.toUpperCase() ?? "ANSWER"} ${ref} round:${event.round}`,
                ...(event.option === undefined ? [] : [`option: ${oneLine(event.option)}`]),
                ...note,
                ...(event.pins ?? []).map((pin, index) => formatPin(pin, index + 1)),
            ].join(" | ");
        case "round": {
            const counts = event.summary === undefined
                ? []
                : Object.entries(event.summary).map(([verdict, count]) => `${verdict} ${count}`);
            return [
                `${prefix} ROUND ${event.round} sent`,
                ...(counts.length === 0 ? [] : [counts.join(", ")]),
            ].join(" | ");
        }
        case "status":
            return [`${prefix} STATUS ${ref} -> ${event.status ?? "?"}`, ...note].join(" | ");
        case "redrawn":
        case "note":
        case "upsert":
            return [`${prefix} ${event.type.toUpperCase()} ${ref}`, ...note].join(" | ");
    }
}

/** A pin as one compact watch segment, e.g. `pin1 element .hero h1 (0.19,0.31): text`; `index` is 1-based. */
export function formatPin(pin: Pin, index: number): string {
    const { label, position } = describeAnchor(pin.anchor);
    const place = position === undefined ? "" : ` (${position.x},${position.y})`;
    return `pin${index} ${label}${place}: ${oneLine(pin.text)}`;
}

/** Wraps an action so a ReviewError prints its message to stderr and sets exit code 1; anything else propagates. */
function guarded<A extends unknown[]>(action: (...args: A) => void | Promise<void>): (...args: A) => Promise<void> {
    return async (...args: A): Promise<void> => {
        try {
            await action(...args);
        } catch (error) {
            if (!(error instanceof ReviewError)) {
                throw error;
            }
            process.stderr.write(`${error.message}\n`);
            process.exitCode = 1;
        }
    };
}

function print(text: string): void {
    process.stdout.write(`${text}\n`);
}

function openStore(opts: DirOpts): ReviewStore {
    return new ReviewStore(resolve(opts.dir));
}

function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

function oneLine(text: string): string {
    return text.replace(/\r?\n|\r/g, " ");
}

function parseInteger(value: string, flag: string, min: number): number {
    const number = Number(value);
    if (value.trim() === "" || !Number.isInteger(number) || number < min) {
        throw new ReviewError(`${flag} must be an integer >= ${min}, got "${value}"`);
    }
    return number;
}

/** Splits `left=right` on its first `=`; the left side must not be empty. */
function splitPair(raw: string, flag: string, shape: string): [string, string] {
    const index = raw.indexOf("=");
    if (index < 1) {
        throw new ReviewError(`${flag} must look like ${shape}, got "${raw}"`);
    }
    return [raw.slice(0, index), raw.slice(index + 1)];
}

/** The file flags `add` and `decision` share. */
function withArtifactOptions(command: Command): Command {
    return command
        .option("--src <path>", "The file to show, inside the project.")
        .option("--kind <value>", `${ITEM_KINDS.join("|")}; defaults to the one the --src extension implies.`)
        .option("--still <path>", "A still image for an html or video file, inside the project.")
        .option("--width <n>", "CSS pixel viewport width an html file renders at.");
}

/** Resolves the shared file flags; a `--src` gets its kind from `--kind` or from its extension. */
function artifactInput(root: string, opts: ArtifactOpts): Artifact {
    if (opts.src === undefined) {
        if (opts.kind !== undefined || opts.still !== undefined) {
            throw new ReviewError("--kind and --still need a --src");
        }
        return {
            width: opts.width === undefined ? undefined : parseInteger(opts.width, "--width", 1),
        };
    }
    const kind = opts.kind === undefined ? kindForPath(opts.src) : parseOneOf(opts.kind, ITEM_KINDS, "--kind");
    if (kind === undefined) {
        throw new ReviewError(
            `--kind is required: the extension of ${opts.src} implies none of ${ITEM_KINDS.join(", ")}`,
        );
    }
    return {
        kind,
        src: projectFile(root, opts.src, "--src"),
        still: opts.still === undefined ? undefined : projectFile(root, opts.still, "--still"),
        width: opts.width === undefined ? undefined : parseInteger(opts.width, "--width", 1),
    };
}

/** Resolves an existing file inside the project root to the project-relative, `/`-separated path the hub stores. */
function projectFile(root: string, path: string, flag: string): string {
    const absolute = resolve(root, path);
    const inside = relative(root, absolute);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
        throw new ReviewError(`${flag} must name a file inside the project, got "${path}"`);
    }
    if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
        throw new ReviewError(`${flag} file not found: ${path} (relative to ${root})`);
    }
    return inside.split(sep).join("/");
}

function parseOptions(raw: string[], recommend: string | undefined): DecisionOption[] {
    const options = raw.map((entry): DecisionOption => {
        const index = entry.indexOf("::");
        const label = (index === -1 ? entry : entry.slice(0, index)).trim();
        const note = index === -1 ? "" : entry.slice(index + 2).trim();
        return {
            label,
            ...(note === "" ? {} : { note }),
            ...(label === recommend ? { recommended: true } : {}),
        };
    });
    if (recommend !== undefined && !options.some((option) => option.recommended === true)) {
        throw new ReviewError(`--recommend must be one of ${options.map((option) => option.label).join(", ")}`);
    }
    return options;
}

/**
 * Gives each option named by a `label::path` entry that file, replacing any it had; the kind comes from
 * the extension. A label that is none of `options` is a ReviewError.
 */
function attachOptionSources(root: string, options: DecisionOption[], raw: string[]): DecisionOption[] {
    const sources = new Map<string, Artifact>();
    for (const entry of raw) {
        const index = entry.indexOf("::");
        const label = entry.slice(0, Math.max(index, 0)).trim();
        const path = index === -1 ? "" : entry.slice(index + 2).trim();
        if (label === "" || path === "") {
            throw new ReviewError(`--option-src must look like label::path, got "${entry}"`);
        }
        if (!options.some((option) => option.label === label)) {
            const labels = options.map((option) => option.label).join(", ");
            throw new ReviewError(`--option-src names no option "${label}"; the options are ${labels}`);
        }
        const kind = kindForPath(path);
        if (kind === undefined) {
            throw new ReviewError(`--option-src ${path}: the extension implies none of ${ITEM_KINDS.join(", ")}`);
        }
        sources.set(label, { kind, src: projectFile(root, path, "--option-src") });
    }
    return options.map((option) => {
        const source = sources.get(option.label);
        return source === undefined
            ? option
            : { label: option.label, note: option.note, recommended: option.recommended, ...source };
    });
}

function readJson(file: string): unknown {
    const path = resolve(file);
    let raw: string;
    try {
        raw = readFileSync(path, "utf8");
    } catch (error) {
        if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new ReviewError(`import file not found: ${path}`);
        }
        throw error;
    }
    try {
        return JSON.parse(raw);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new ReviewError(`${path}: invalid JSON (${error.message})`);
        }
        throw error;
    }
}

function describeAnchor(anchor: Anchor): { label: string; position?: { x: string; y: string } } {
    switch (anchor.kind) {
        case "point":
            return { label: "point", position: fixed(anchor.x, anchor.y) };
        case "element":
            return { label: `element ${oneLine(anchor.selector)}`, position: fixed(anchor.x, anchor.y) };
        case "time":
            return {
                label: `time ${anchor.t}s`,
                position: anchor.x === undefined || anchor.y === undefined ? undefined : fixed(anchor.x, anchor.y),
            };
        case "quote":
            return { label: `quote "${oneLine(anchor.exact)}"` };
        case "page":
            return { label: `page ${anchor.page}` };
    }
}

function fixed(x: number, y: number): { x: string; y: string } {
    return { x: x.toFixed(2), y: y.toFixed(2) };
}

/** The roomier pin line `list` and `show` print: `pin 1 element .hero h1 at (0.19, 0.31): text`. */
function formatPinDetail(pin: Pin, index: number): string {
    const { label, position } = describeAnchor(pin.anchor);
    const place = position === undefined ? "" : ` at (${position.x}, ${position.y})`;
    return `pin ${index} ${label}${place}: ${oneLine(pin.text)}`;
}

function listedItems(hub: Hub, status: ItemStatus | undefined): Array<{ item: Item; note: Note | undefined }> {
    if (status === undefined || status === "redo") {
        return pendingRevisions(hub);
    }
    return hub.items
        .filter((item) => item.status === status)
        .map((item) => ({ item, note: item.notes.at(-1) }));
}

function listBlock(item: Item, note: Note | undefined): string[] {
    return [
        `${item.status} ${item.id} (${shownFile(item)})${note === undefined ? "" : ` round ${note.round}`}`,
        ...(note === undefined || note.text === "" ? [] : [`  note: ${oneLine(note.text)}`]),
        ...(note?.pins ?? []).map((pin, index) => `  ${formatPinDetail(pin, index + 1)}`),
    ];
}

/** The kind and path an item shows, or `spec` for one described only by its markdown body. */
function shownFile(item: Item): string {
    return item.src === undefined ? "spec" : `${item.kind} ${item.src}`;
}

function hubSummary(hub: Hub): {
    round: number;
    counts: { items: Record<string, number>; decisions: Record<string, number> };
} {
    return {
        round: hub.round,
        counts: {
            items: Object.fromEntries(
                SUMMARY_ORDER.map((status) => [status, hub.items.filter((item) => item.status === status).length]),
            ),
            decisions: Object.fromEntries(
                DECISION_STATUSES.map((status) => [
                    status,
                    hub.decisions.filter((decision) => decision.status === status).length,
                ]),
            ),
        },
    };
}

function summaryLine(hub: Hub): string {
    const { round, counts } = hubSummary(hub);
    const join = (record: Record<string, number>): string => Object.entries(record)
        .map(([status, count]) => `${status} ${count}`)
        .join(", ");
    return `items: ${join(counts.items)}; decisions: ${join(counts.decisions)}; round ${round}`;
}

function showLines(entity: Item | Decision): string[] {
    const artifact: Array<[string, string | undefined]> = [
        ["kind", entity.kind],
        ["src", entity.src],
        ["still", entity.still],
        ["width", entity.width?.toString()],
    ];
    const fields: Array<[string, string | undefined]> = "options" in entity
        ? [
            ["status", entity.status],
            ["group", entity.group],
            ...artifact,
            ["context", entity.context],
            ["example", entity.example],
            ["chosen", entity.chosen],
            ...entity.options.map((option): [string, string] => [
                `option ${option.label}${option.src === undefined ? "" : ` [${option.kind} ${option.src}]`}`
                    + (option.recommended === true ? " (recommended)" : ""),
                option.note ?? "",
            ]),
            ["updated", entity.updated],
        ]
        : [
            ["status", entity.status],
            ...artifact,
            ["group", entity.group],
            ["brief", entity.brief],
            ["summary", entity.summary],
            ["body", entity.body === undefined ? undefined : oneLine(entity.body)],
            ...(entity.versions ?? []).map((version): [string, string] => [
                `version ${version.label}`,
                `${version.src}${version.note === undefined ? "" : ` (${oneLine(version.note)})`}`,
            ]),
            ...entity.links.map((link): [string, string] => [`link ${link.to}`, link.label]),
            ...Object.entries(entity.meta).map(([key, value]): [string, string] => [`meta ${key}`, value]),
            ["updated", entity.updated],
        ];
    const heading = "options" in entity
        ? `decision ${entity.id}: ${entity.title}`
        : `item ${entity.id}: ${entity.name}`;
    return [
        heading,
        ...fields.flatMap(([label, value]) => (value === undefined ? [] : [`${label}: ${value}`.trimEnd()])),
        `notes (${entity.notes.length}):`,
        ...entity.notes.flatMap((note) => [
            `  ${noteHeading(note)}: ${oneLine(note.text)}`.trimEnd(),
            ...note.pins.map((pin, index) => `    ${formatPinDetail(pin, index + 1)}`),
        ]),
    ];
}

function noteHeading(note: Note): string {
    const extra = note.option !== undefined
        ? ` option "${note.option}"`
        : note.status !== undefined ? ` -> ${note.status}` : "";
    return `${note.at} ${note.by} ${note.type}${extra} round ${note.round}`;
}

async function runServe(opts: ServeOpts): Promise<void> {
    const root = resolve(opts.dir);
    // Loaded here so the HTTP server and the UI bundle cost nothing on the other `ac` invocations (hooks run many).
    const { readServerInfo, startReviewServer } = await import("./review-server.ts");
    // `seq` is the last event before the page opens: `watch --after <seq>` then misses nothing the user does
    // while the agent is still arming the watch.
    const seq = openStore(opts).lastSeq();
    const running = readServerInfo(root);
    if (running !== undefined) {
        print(`ALREADY url=${running.url} pid=${running.pid} seq=${seq}`);
        return;
    }
    const port = opts.port === undefined ? undefined : parseInteger(opts.port, "--port", 0);
    if (opts.detach === true) {
        relaunchServe(root, port);
        const started = await waitForServer(() => readServerInfo(root));
        print(`SERVE url=${started.url} pid=${started.pid} root=${root} seq=${seq}`);
        if (opts.open === true) {
            openBrowser(started.url);
        }
        return;
    }
    const server = await startReviewServer({ root, port });
    print(`SERVE url=${server.url} pid=${process.pid} root=${root} seq=${seq}`);
    if (opts.open === true) {
        openBrowser(server.url);
    }
    const stop = (): void => {
        void server.close().then(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
}

/** Runs this same entry script again as `review serve` in its own session, so it outlives the caller. */
function relaunchServe(root: string, port: number | undefined): void {
    const script = process.argv[1];
    if (script === undefined) {
        throw new ReviewError("cannot start the server in the background: the ac entry script path is unknown");
    }
    const args = ["review", "serve", "--dir", root, ...(port === undefined ? [] : ["--port", String(port)])];
    spawn(process.execPath, [...process.execArgv, script, ...args], { detached: true, stdio: "ignore" }).unref();
}

async function waitForServer<T>(read: () => T | undefined): Promise<T> {
    const deadline = Date.now() + DETACH_TIMEOUT_MS;
    for (;;) {
        const found = read();
        if (found !== undefined) {
            return found;
        }
        if (Date.now() >= deadline) {
            throw new ReviewError(`review server did not start within ${DETACH_TIMEOUT_MS / 1000} s`);
        }
        await sleep(DETACH_POLL_MS);
    }
}

function openBrowser(url: string): void {
    const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
        detached: true,
        stdio: "ignore",
    });
    child.on("error", (error) => {
        process.stderr.write(`could not open the browser: ${error.message}\n`);
    });
    child.unref();
}

async function runWatch(opts: WatchOpts): Promise<void> {
    const store = openStore(opts);
    // Fails with the "no review hub" message before the first line when the project has none.
    store.read();
    const interval = parseInteger(opts.interval, "--interval", 1);
    let after = opts.after === undefined ? store.lastSeq() : parseInteger(opts.after, "--after", 0);
    const { readServerInfo } = await import("./review-server.ts");
    print(`WATCH hub=${store.dir} after=${after} url=${readServerInfo(store.root)?.url ?? "none"}`);
    for (;;) {
        // A checkout, reset or stash can shorten the committed log under a running watch; without this the
        // new answers would get seq numbers at or below `after` and never print.
        const last = store.lastSeq();
        if (last < after) {
            print(`RESET seq=${last} (events.jsonl shrank below ${after}; watching from its new end)`);
            after = last;
        }
        for (const event of store.events(after)) {
            after = event.seq;
            if (opts.all !== true && !USER_EVENT_TYPES.has(event.type)) {
                continue;
            }
            print(formatReviewEvent(event));
            if (opts.untilRound === true && event.type === "round") {
                return;
            }
        }
        await sleep(interval);
    }
}

async function runExport(out: string, opts: ExportOpts): Promise<void> {
    // Loaded here for the same reason as the server: the UI bundle costs nothing on other invocations.
    const { exportReview } = await import("./review-export.ts");
    const target = resolve(out);
    const report = exportReview(openStore(opts), target, {
        statuses: opts.status?.split(",").map((status) => parseOneOf(status.trim(), ITEM_STATUSES, "--status")),
        force: opts.force,
    });
    for (const { from, ref, reason } of report.skipped) {
        process.stderr.write(`skipped ${from}: ${ref} (${reason})\n`);
    }
    print(`exported ${report.items} items, ${report.decisions} decisions, ${report.files} files `
        + `(${formatSize(report.bytes)}) to ${target}`);
    print(`open ${join(target, "index.html")}`);
}

function formatSize(bytes: number): string {
    const kilobytes = bytes / 1024;
    return kilobytes < 1024 ? `${kilobytes.toFixed(1)} KB` : `${(kilobytes / 1024).toFixed(1)} MB`;
}

function sleep(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms));
}

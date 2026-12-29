import { HubError } from "./hub-files.ts";

/** What an item's `src` points at, which decides how the browser renders it and how a pin anchors. */
export const ITEM_KINDS = [
    "image",
    "html",
    "video",
    "audio",
    "markdown",
    "text",
    "pdf",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

const KIND_BY_EXTENSION: Readonly<Record<string, ItemKind>> = {
    png: "image",
    jpg: "image",
    jpeg: "image",
    webp: "image",
    gif: "image",
    svg: "image",
    avif: "image",
    html: "html",
    htm: "html",
    mp4: "video",
    webm: "video",
    mov: "video",
    m4v: "video",
    mp3: "audio",
    wav: "audio",
    m4a: "audio",
    ogg: "audio",
    aac: "audio",
    flac: "audio",
    md: "markdown",
    markdown: "markdown",
    txt: "text",
    fountain: "text",
    srt: "text",
    vtt: "text",
    csv: "text",
    json: "text",
    yaml: "text",
    yml: "text",
    log: "text",
    pdf: "pdf",
};

/** The kind a file's extension implies, or undefined when the extension is not one the hub renders. */
export function kindForPath(path: string): ItemKind | undefined {
    const dot = path.lastIndexOf(".");
    return dot === -1 ? undefined : KIND_BY_EXTENSION[path.slice(dot + 1).toLowerCase()];
}

/** An item's place in the review cycle: `redo` means the user asked for a revision the agent owes. */
export const ITEM_STATUSES = [
    "planned",
    "review",
    "redo",
    "approved",
    "archived",
] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const DECISION_STATUSES = [
    "open",
    "decided",
] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

/** A user's answer: `approved`/`revise` apply to items, `chose` to decisions, `skipped` to both. */
export const VERDICTS = [
    "approved",
    "revise",
    "skipped",
    "chose",
] as const;
export type Verdict = (typeof VERDICTS)[number];

export const NOTE_TYPES = [
    "approved",
    "revise",
    "skipped",
    "chose",
    "redrawn",
    "note",
    "status",
] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

export const LANGS = [
    "en",
    "tr",
] as const;
export type Lang = (typeof LANGS)[number];

export const TARGETS = [
    "item",
    "decision",
] as const;
export type Target = (typeof TARGETS)[number];

export const EVENT_TYPES = [
    "answer",
    "round",
    "redrawn",
    "note",
    "status",
    "upsert",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const ANCHOR_KINDS = [
    "point",
    "element",
    "time",
    "quote",
    "page",
] as const;

const AUTHORS = [
    "user",
    "agent",
] as const;

/** Every group, item and decision id matches this; it doubles as a safe path and URL segment. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/**
 * Where a pin sits. `x`, `y`, `fx`, `fy` are fractions in [0, 1] of the rendered surface; `t` is
 * seconds from the start of a video or audio file. An `element` anchor keeps both the document
 * fraction and the fraction inside the matched element, so a pin survives a reflow; a `quote` anchor
 * (markdown, text) is a W3C TextQuoteSelector with `start` as the character offset hint; `page` is a
 * 1-based PDF page.
 */
export type Anchor =
    | { kind: "point"; x: number; y: number }
    | { kind: "element"; selector: string; x: number; y: number; fx: number; fy: number }
    | { kind: "time"; t: number; x?: number; y?: number }
    | { kind: "quote"; exact: string; prefix: string; suffix: string; start: number }
    | { kind: "page"; page: number };

export interface Pin {
    anchor: Anchor;
    text: string;
}

/** One history entry on an item or decision; `at` is ISO-8601 UTC at seconds precision. */
export interface Note {
    at: string;
    by: "user" | "agent";
    type: NoteType;
    text: string;
    pins: Pin[];
    round: number;
    option?: string;
    status?: ItemStatus;
}

export interface Group {
    id: string;
    name: string;
    description?: string;
}

/**
 * One way out of an item. `control` is what the user presses to take it, for a flow demo that follows real
 * clicks: the control's visible name, or `css:<selector>`. Absent, the label is taken as that name.
 */
export interface Link {
    to: string;
    label: string;
    control?: string;
}

/**
 * A file shown to the reviewer. `src` and `still` are project-relative paths and come with `kind`;
 * `width` is the CSS pixel viewport an html file is rendered at. All absent: nothing to show.
 */
export interface Artifact {
    kind?: ItemKind;
    src?: string;
    still?: string;
    width?: number;
}

/** An earlier file of an item, kept so the reviewer can compare; oldest first. */
export interface Version {
    label: string;
    src: string;
    note?: string;
}

/**
 * Something under review: a file (`src`), a markdown description (`body`, for a screen specified
 * in words or not drawn yet), or both; never neither. `brief` tells the reviewer what to look at.
 */
export interface Item extends Artifact {
    id: string;
    name: string;
    group?: string;
    status: ItemStatus;
    body?: string;
    brief?: string;
    summary?: string;
    versions?: Version[];
    links: Link[];
    meta: Record<string, string>;
    notes: Note[];
    updated: string;
}

/** One answer to a decision; its own artifact, when set, shows this variant on its own card. */
export interface DecisionOption extends Artifact {
    label: string;
    note?: string;
    recommended?: boolean;
}

/**
 * A question with at least two uniquely labelled options; `chosen` holds the label once decided. The
 * optional artifact shows the options side by side (variants of one screen, two cuts of a scene); an
 * html option without a `width` renders at the decision's.
 */
export interface Decision extends Artifact {
    id: string;
    title: string;
    group?: string;
    context?: string;
    example?: string;
    status: DecisionStatus;
    options: DecisionOption[];
    chosen?: string;
    notes: Note[];
    updated: string;
}

/** The `hub.json` document. `round` is the open round, starting at 1. */
export interface Hub {
    version: 1;
    title: string;
    lang: Lang;
    round: number;
    groups: Group[];
    items: Item[];
    decisions: Decision[];
}

/** An unsent answer the browser keeps per `${target}:${id}`. */
export interface Draft {
    note: string;
    pins: Pin[];
    option: string | null;
}

export interface RoundSummary {
    approved: number;
    revise: number;
    chose: number;
    skipped: number;
}

/** One line of `events.jsonl`; `seq` is the 1-based line number, so a tailing reader resumes by it. */
export interface ReviewEvent {
    seq: number;
    at: string;
    type: EventType;
    target: Target | "hub";
    id: string;
    round: number;
    verdict?: Verdict;
    option?: string;
    note?: string;
    pins?: Pin[];
    status?: ItemStatus;
    summary?: RoundSummary;
}

/**
 * A user-facing review failure: a document, argument or request the hub rejects. Callers catch its base,
 * HubError, which also covers the shared lock, port and start-up failures.
 */
export class ReviewError extends HubError {
    override name = "ReviewError";
}

/**
 * Validates an untrusted hub document (a `hub.json` read or an import file) and returns a copy
 * holding only the known fields. Throws ReviewError naming the offending field, for example
 * `items[3].kind must be one of image, html, video, markdown`, prefixed with `source` when given.
 */
export function parseHub(value: unknown, source?: string): Hub {
    try {
        const hub = record(value, "");
        if (hub.version !== 1) {
            throw new ReviewError("version must be 1");
        }
        const parsed: Hub = {
            version: 1,
            title: string(hub.title, "title"),
            lang: parseOneOf(hub.lang, LANGS, "lang"),
            round: positiveInteger(hub.round, "round"),
            groups: list(hub.groups, "groups", parseGroup),
            items: list(hub.items, "items", parseItem),
            decisions: list(hub.decisions, "decisions", parseDecision),
        };
        uniqueIds(parsed.groups, "groups");
        uniqueIds(parsed.items, "items");
        uniqueIds(parsed.decisions, "decisions");
        return parsed;
    } catch (error) {
        if (source !== undefined && error instanceof ReviewError) {
            throw new ReviewError(`${source}: ${error.message}`);
        }
        throw error;
    }
}

/** Validates one group; `path` qualifies the error message (empty for a top-level value). */
export function parseGroup(value: unknown, path: string): Group {
    const group = record(value, path);
    return {
        id: parseId(group.id, at(path, "id")),
        name: nonEmpty(group.name, at(path, "name")),
        description: optional(group.description, at(path, "description"), string),
    };
}

/** Validates one item: its paths stay inside the project, and it has a `src`, a `body`, or both. */
export function parseItem(value: unknown, path: string): Item {
    const item = record(value, path);
    const artifact = parseArtifact(item, path);
    const body = optional(item.body, at(path, "body"), nonEmpty);
    if (artifact.src === undefined && body === undefined) {
        throw new ReviewError(`${path === "" ? "item" : path} needs a src, a body, or both`);
    }
    return {
        id: parseId(item.id, at(path, "id")),
        name: nonEmpty(item.name, at(path, "name")),
        group: optional(item.group, at(path, "group"), parseId),
        status: parseOneOf(item.status, ITEM_STATUSES, at(path, "status")),
        ...artifact,
        body,
        brief: optional(item.brief, at(path, "brief"), string),
        summary: optional(item.summary, at(path, "summary"), string),
        versions: optional(item.versions, at(path, "versions"), (raw, where) => list(raw, where, parseVersion)),
        links: list(item.links, at(path, "links"), parseLink),
        meta: stringRecord(item.meta, at(path, "meta")),
        notes: list(item.notes, at(path, "notes"), parseNote),
        updated: string(item.updated, at(path, "updated")),
    };
}

/**
 * Validates one decision: unique option labels and `chosen` naming one of them. An open decision
 * needs at least two options; a decided one may have none, which records a choice made elsewhere.
 */
export function parseDecision(value: unknown, path: string): Decision {
    const decision = record(value, path);
    const status = parseOneOf(decision.status, DECISION_STATUSES, at(path, "status"));
    const options = list(decision.options, at(path, "options"), parseOption);
    if (options.length === 1 || (options.length === 0 && status === "open")) {
        throw new ReviewError(
            `${at(path, "options")} must hold at least two options${status === "open" ? "" : ", or none"}`,
        );
    }
    const labels = new Set(options.map((option) => option.label));
    if (labels.size !== options.length) {
        throw new ReviewError(`${at(path, "options")} labels must be unique`);
    }
    const chosen = optional(decision.chosen, at(path, "chosen"), string);
    if (chosen !== undefined && !labels.has(chosen)) {
        throw new ReviewError(`${at(path, "chosen")} must be one of the option labels`);
    }
    return {
        id: parseId(decision.id, at(path, "id")),
        title: nonEmpty(decision.title, at(path, "title")),
        group: optional(decision.group, at(path, "group"), parseId),
        ...parseArtifact(decision, path),
        context: optional(decision.context, at(path, "context"), string),
        example: optional(decision.example, at(path, "example"), string),
        status,
        options,
        chosen,
        notes: list(decision.notes, at(path, "notes"), parseNote),
        updated: string(decision.updated, at(path, "updated")),
    };
}

/** Validates a pin list, as sent with an answer or stored on a note. */
export function parsePins(value: unknown, path: string): Pin[] {
    return list(value, path, parsePin);
}

/** Throws ReviewError unless `value` is a valid id. */
export function parseId(value: unknown, path: string): string {
    const text = string(value, path);
    if (!ID_PATTERN.test(text)) {
        throw new ReviewError(`${path} must match ${ID_PATTERN.source}`);
    }
    return text;
}

/** Throws ReviewError unless `value` is one of `allowed`. */
export function parseOneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
    if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
        throw new ReviewError(`${path} must be one of ${allowed.join(", ")}`);
    }
    return value as T;
}

/** The artifact fields of an item or decision: a `src` needs its `kind`, a `still` needs a `src`. */
function parseArtifact(entry: Record<string, unknown>, path: string): Artifact {
    const src = optional(entry.src, at(path, "src"), projectPath);
    const kind = optional(entry.kind, at(path, "kind"), (raw, where) => parseOneOf(raw, ITEM_KINDS, where));
    const still = optional(entry.still, at(path, "still"), projectPath);
    if (src !== undefined && kind === undefined) {
        throw new ReviewError(`${at(path, "kind")} is required with a src`);
    }
    if (src === undefined && (still !== undefined || kind !== undefined)) {
        throw new ReviewError(`${at(path, "src")} is required with a kind or a still`);
    }
    return {
        kind,
        src,
        still,
        width: optional(entry.width, at(path, "width"), positiveInteger),
    };
}

function parseVersion(value: unknown, path: string): Version {
    const version = record(value, path);
    return {
        label: nonEmpty(version.label, at(path, "label")),
        src: projectPath(version.src, at(path, "src")),
        note: optional(version.note, at(path, "note"), string),
    };
}

function parseLink(value: unknown, path: string): Link {
    const link = record(value, path);
    return {
        to: parseId(link.to, at(path, "to")),
        label: string(link.label, at(path, "label")),
        control: optional(link.control, at(path, "control"), nonEmpty),
    };
}

function parseOption(value: unknown, path: string): DecisionOption {
    const option = record(value, path);
    return {
        label: nonEmpty(option.label, at(path, "label")),
        note: optional(option.note, at(path, "note"), string),
        recommended: optional(option.recommended, at(path, "recommended"), boolean),
        ...parseArtifact(option, path),
    };
}

function parseNote(value: unknown, path: string): Note {
    const note = record(value, path);
    return {
        at: string(note.at, at(path, "at")),
        by: parseOneOf(note.by, AUTHORS, at(path, "by")),
        type: parseOneOf(note.type, NOTE_TYPES, at(path, "type")),
        text: string(note.text, at(path, "text")),
        pins: parsePins(note.pins, at(path, "pins")),
        round: positiveInteger(note.round, at(path, "round")),
        option: optional(note.option, at(path, "option"), string),
        status: optional(note.status, at(path, "status"), (raw, where) => parseOneOf(raw, ITEM_STATUSES, where)),
    };
}

function parsePin(value: unknown, path: string): Pin {
    const pin = record(value, path);
    return {
        anchor: parseAnchor(pin.anchor, at(path, "anchor")),
        text: string(pin.text, at(path, "text")),
    };
}

function parseAnchor(value: unknown, path: string): Anchor {
    const anchor = record(value, path);
    const kind = parseOneOf(anchor.kind, ANCHOR_KINDS, at(path, "kind"));
    switch (kind) {
        case "point":
            return {
                kind,
                x: fraction(anchor.x, at(path, "x")),
                y: fraction(anchor.y, at(path, "y")),
            };
        case "element":
            return {
                kind,
                selector: nonEmpty(anchor.selector, at(path, "selector")),
                x: fraction(anchor.x, at(path, "x")),
                y: fraction(anchor.y, at(path, "y")),
                fx: fraction(anchor.fx, at(path, "fx")),
                fy: fraction(anchor.fy, at(path, "fy")),
            };
        case "time":
            return {
                kind,
                t: nonNegative(anchor.t, at(path, "t")),
                x: optional(anchor.x, at(path, "x"), fraction),
                y: optional(anchor.y, at(path, "y"), fraction),
            };
        case "quote":
            return {
                kind,
                exact: nonEmpty(anchor.exact, at(path, "exact")),
                prefix: string(anchor.prefix, at(path, "prefix")),
                suffix: string(anchor.suffix, at(path, "suffix")),
                start: nonNegative(anchor.start, at(path, "start")),
            };
        case "page": {
            const page = nonNegative(anchor.page, at(path, "page"));
            if (!Number.isInteger(page) || page < 1) {
                throw new ReviewError(`${at(path, "page")} must be a whole page number from 1`);
            }
            return {
                kind,
                page,
            };
        }
    }
}

function uniqueIds(entries: Array<{ id: string }>, path: string): void {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
        if (seen.has(entry.id)) {
            throw new ReviewError(`${path}[${index}].id duplicates "${entry.id}"`);
        }
        seen.add(entry.id);
    }
}

function at(path: string, key: string): string {
    return path === "" ? key : `${path}.${key}`;
}

function record(value: unknown, path: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ReviewError(`${path === "" ? "document" : path} must be an object`);
    }
    return value as Record<string, unknown>;
}

function list<T>(value: unknown, path: string, parse: (entry: unknown, path: string) => T): T[] {
    if (!Array.isArray(value)) {
        throw new ReviewError(`${path} must be an array`);
    }
    return value.map((entry, index) => parse(entry, `${path}[${index}]`));
}

function optional<T>(value: unknown, path: string, parse: (raw: unknown, path: string) => T): T | undefined {
    return value === undefined ? undefined : parse(value, path);
}

function string(value: unknown, path: string): string {
    if (typeof value !== "string") {
        throw new ReviewError(`${path} must be a string`);
    }
    return value;
}

function nonEmpty(value: unknown, path: string): string {
    const text = string(value, path);
    if (text.trim() === "") {
        throw new ReviewError(`${path} must not be empty`);
    }
    return text;
}

function boolean(value: unknown, path: string): boolean {
    if (typeof value !== "boolean") {
        throw new ReviewError(`${path} must be a boolean`);
    }
    return value;
}

function nonNegative(value: unknown, path: string): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new ReviewError(`${path} must be a number >= 0`);
    }
    return value;
}

function positiveInteger(value: unknown, path: string): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        throw new ReviewError(`${path} must be an integer >= 1`);
    }
    return value;
}

function fraction(value: unknown, path: string): number {
    const number = nonNegative(value, path);
    if (number > 1) {
        throw new ReviewError(`${path} must be a fraction in [0, 1]`);
    }
    return number;
}

function stringRecord(value: unknown, path: string): Record<string, string> {
    const entries = record(value, path);
    for (const [key, entry] of Object.entries(entries)) {
        string(entry, `${path}.${key}`);
    }
    return { ...(entries as Record<string, string>) };
}

/**
 * Accepts a relative, forward-slash path that cannot climb out of the project root, nor reach a file
 * the server and the export refuse to hand out, which would show as a broken file.
 */
function projectPath(value: unknown, path: string): string {
    const text = nonEmpty(value, path);
    const segments = text.split("/");
    if (text.startsWith("/") || text.includes("\\") || /^[A-Za-z]:/.test(text) || segments.includes("..")) {
        throw new ReviewError(`${path} must be a project-relative path inside the project`);
    }
    // A lone surrogate survives JSON.parse but makes encodeURIComponent throw in the README.
    if (/\p{Cs}/u.test(text)) {
        throw new ReviewError(`${path} must be valid Unicode text`);
    }
    if (segments.some((segment) => segment === "" || segment === ".")) {
        throw new ReviewError(`${path} must be a normalized path, with no empty or "." segment`);
    }
    if (isRefusedPath(segments)) {
        throw new ReviewError(`${path} must not point into .git, .ac (outside .ac/design) or a .env file`);
    }
    return text;
}

/**
 * Whether no project file may be served or exported through this project-relative path. Any refused
 * segment refuses it, except the leading `.ac` of a file under `.ac/design/`: the designer keeps its
 * screens there, while the rest of `.ac` holds the hub's own state (server.json, drafts).
 */
export function isRefusedPath(segments: readonly string[]): boolean {
    const designFile = segments.length > 2
        && segments[0]?.toLowerCase() === ".ac"
        && segments[1]?.toLowerCase() === "design";
    return segments.some((segment, index) => !(designFile && index === 0) && isRefusedSegment(segment));
}

/**
 * A path segment that refuses its path. `.git`, `.ac` and `.env*` are matched case-insensitively
 * because macOS and Windows file systems fold case.
 */
function isRefusedSegment(segment: string): boolean {
    const lower = segment.toLowerCase();
    return segment === ""
        || segment === "."
        || segment === ".."
        || /[/\\\0]/.test(segment)
        || lower === ".git"
        || lower === ".ac"
        || lower.startsWith(".env");
}

import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    statSync,
    truncateSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isErrno, patchProjectGitignore, withFileLock, writeAtomic } from "./hub-files.ts";
import type { GitignoreOutcome } from "./hub-files.ts";
import { ID_PATTERN, parseHub, ReviewError } from "./review-model.ts";
import type { Draft, Hub, Lang, ReviewEvent } from "./review-model.ts";
import { renderReadme } from "./review-readme.ts";

/** An event as a caller describes it; the store assigns `seq` and `at`. */
export type EventInput = Omit<ReviewEvent, "seq" | "at">;

/**
 * What a `transact` callback hands back: its result, the event recording the change, and the draft
 * key the change settles (an answer clears the draft it was typed in).
 */
export interface Transaction<T> {
    result: T;
    event: EventInput;
    clearDraft?: string;
}

const INNER_GITIGNORE = [
    "draft.json",
    "server.json",
    ".lock",
    "*.tmp",
].join("\n") + "\n";

/**
 * The `.ac/` folders a project commits: the hub, and the design files its README links to. Ignoring
 * `.ac/design/` breaks every still in that README on GitHub.
 */
const TRACKED_DIRS = [
    "review",
    "design",
] as const;

/**
 * The `.ac/review/` directory of one project: `hub.json` (the committed document), `events.jsonl`
 * (the committed append-only log an agent tails) and the local-only `draft.json`. Every write runs
 * under `.lock`, and a hub change goes through a sibling temp file and a rename, so a reader never
 * sees a half-written document. All I/O is synchronous.
 */
export class ReviewStore {
    readonly dir: string;
    readonly hubPath: string;
    readonly eventsPath: string;
    readonly draftPath: string;
    readonly lockPath: string;
    private readonly clock: () => Date;

    constructor(readonly root: string, opts: { now?: () => Date } = {}) {
        this.dir = join(root, ".ac", "review");
        this.hubPath = join(this.dir, "hub.json");
        this.eventsPath = join(this.dir, "events.jsonl");
        this.draftPath = join(this.dir, "draft.json");
        this.lockPath = join(this.dir, ".lock");
        this.clock = opts.now ?? (() => new Date());
    }

    /**
     * Creates the review directory, its `.gitignore` and an empty hub at round 1. An existing
     * `hub.json` is never overwritten, so a repeated init is safe; `created` says whether this call
     * wrote it. An existing hub still gets its `README.md` regenerated. The project `.gitignore` is patched so an ignored `.ac/` still lets `.ac/review/` in.
     */
    static init(
        root: string,
        opts: { title: string; lang: Lang; now?: () => Date },
    ): { store: ReviewStore; created: boolean; gitignore: GitignoreOutcome } {
        const store = new ReviewStore(root, { now: opts.now });
        mkdirSync(store.dir, { recursive: true });
        writeFileSync(join(store.dir, ".gitignore"), INNER_GITIGNORE, "utf8");
        const created = withFileLock(store.lockPath, () => {
            if (store.exists()) {
                store.writeReadme(store.read());
                return false;
            }
            store.writeHub({
                version: 1,
                title: opts.title,
                lang: opts.lang,
                round: 1,
                groups: [],
                items: [],
                decisions: [],
            });
            return true;
        });
        return {
            store,
            created,
            gitignore: patchProjectGitignore(join(root, ".gitignore"), TRACKED_DIRS),
        };
    }

    /** The store's current time as ISO-8601 UTC at seconds precision. */
    timestamp(): string {
        return this.clock().toISOString().replace(/\.\d{3}Z$/, "Z");
    }

    exists(): boolean {
        return existsSync(this.hubPath);
    }

    /** Reads and validates `hub.json`; a missing or malformed document throws ReviewError. */
    read(): Hub {
        let raw: string;
        try {
            raw = readFileSync(this.hubPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                throw new ReviewError(`no review hub at ${this.dir}; run \`ac review init\``);
            }
            throw error;
        }
        let value: unknown;
        try {
            value = JSON.parse(raw);
        } catch (error) {
            if (error instanceof SyntaxError) {
                throw new ReviewError(`${this.hubPath}: invalid JSON (${error.message})`);
            }
            throw error;
        }
        return parseHub(value, this.hubPath);
    }

    /** Runs `fn` on the hub under the lock and writes the document back; a throw writes nothing. */
    mutate<T>(fn: (hub: Hub) => T): T {
        return withFileLock(this.lockPath, () => {
            const hub = this.read();
            const result = fn(hub);
            this.writeHub(hub);
            return result;
        });
    }

    /** Rewrites README.md from the current hub, for a change outside it such as a still that now exists. */
    refreshReadme(): void {
        withFileLock(this.lockPath, () => this.writeReadme(this.read()));
    }

    /** Appends one event under the lock and returns it with its `seq` and `at`. */
    append(event: EventInput): ReviewEvent {
        return withFileLock(this.lockPath, () => this.appendUnlocked(event));
    }

    /**
     * Applies a hub change and appends the event recording it under one lock acquisition, so the
     * log never shows a change the hub lacks or the reverse. A throw from `fn` writes nothing.
     */
    transact<T>(fn: (hub: Hub) => Transaction<T>): T {
        return withFileLock(this.lockPath, () => {
            const hub = this.read();
            const { result, event, clearDraft } = fn(hub);
            this.writeHub(hub);
            this.appendUnlocked(event);
            if (clearDraft !== undefined) {
                this.writeDraftUnlocked(clearDraft, null);
            }
            return result;
        });
    }

    /** The events after `seq` `after`, oldest first. A trailing line still being written is skipped. */
    events(after: number): ReviewEvent[] {
        return this.completeLines()
            .slice(after)
            .map((line) => JSON.parse(line) as ReviewEvent);
    }

    lastSeq(): number {
        return this.completeLines().length;
    }

    /** The unsent drafts keyed by `${target}:${id}`. */
    readDraft(): Record<string, Draft> {
        let raw: string;
        try {
            raw = readFileSync(this.draftPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return {};
            }
            throw error;
        }
        return JSON.parse(raw) as Record<string, Draft>;
    }

    /** Stores the draft for `key` (`${target}:${id}`), or deletes it when `draft` is null. */
    writeDraft(key: string, draft: Draft | null): void {
        const [target, id, ...rest] = key.split(":");
        if (rest.length > 0 || (target !== "item" && target !== "decision") || !ID_PATTERN.test(id ?? "")) {
            throw new ReviewError(`draft key must be item:<id> or decision:<id>, got "${key}"`);
        }
        withFileLock(this.lockPath, () => this.writeDraftUnlocked(key, draft));
    }

    private writeDraftUnlocked(key: string, draft: Draft | null): void {
        const drafts = this.readDraft();
        if (draft === null) {
            if (!(key in drafts)) {
                return;
            }
            delete drafts[key];
        } else {
            drafts[key] = draft;
        }
        writeAtomic(this.draftPath, JSON.stringify(drafts, null, 2) + "\n");
    }

    private appendUnlocked(input: EventInput): ReviewEvent {
        this.dropPartialLine();
        const event: ReviewEvent = {
            seq: this.lastSeq() + 1,
            at: this.timestamp(),
            ...input,
        };
        appendFileSync(this.eventsPath, JSON.stringify(event) + "\n", "utf8");
        return event;
    }

    /**
     * Cuts an unterminated last line. Only a lock holder appends, so under the lock such a line is
     * what a writer that crashed mid-append left; appending after it would fuse two events into one
     * line that no reader can parse.
     */
    private dropPartialLine(): void {
        const size = statSync(this.eventsPath, { throwIfNoEntry: false })?.size ?? 0;
        if (size === 0) {
            return;
        }
        const raw = readFileSync(this.eventsPath, "utf8");
        if (!raw.endsWith("\n")) {
            truncateSync(this.eventsPath, Buffer.byteLength(raw.slice(0, raw.lastIndexOf("\n") + 1)));
        }
    }

    /**
     * Renders the README before replacing `hub.json`, so a hub the renderer rejects is never
     * committed without its event.
     */
    private writeHub(hub: Hub): void {
        const readme = this.renderReadme(hub);
        writeAtomic(this.hubPath, JSON.stringify(hub, null, 2) + "\n");
        writeAtomic(this.readmePath, readme);
    }

    /** Regenerates the Markdown view GitHub shows beside `hub.json`; the caller holds the lock. */
    private writeReadme(hub: Hub): void {
        writeAtomic(this.readmePath, this.renderReadme(hub));
    }

    private renderReadme(hub: Hub): string {
        return renderReadme(hub, { exists: (path) => existsSync(join(this.root, path)) });
    }

    private get readmePath(): string {
        return join(this.dir, "README.md");
    }

    private completeLines(): string[] {
        let raw: string;
        try {
            raw = readFileSync(this.eventsPath, "utf8");
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return [];
            }
            throw error;
        }
        // Every complete line ends in a newline, so the last split element is "" or a partial line.
        return raw.split("\n").slice(0, -1);
    }
}

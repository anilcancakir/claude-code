import {
    appendFileSync,
    closeSync,
    existsSync,
    fstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    statSync,
    truncateSync,
    writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { assertLocksHeld, isErrno, patchProjectGitignore, withFileLock, writeAtomic } from "./hub-files.ts";
import type { GitignoreOutcome } from "./hub-files.ts";
import {
    applyEvent,
    assertTaskChange,
    emptyLedger,
    itemState,
    LabelError,
    parseEvent,
    parseJson,
    parseLabelId,
    parseLabelItem,
    parsePrediction,
    parseTask,
    taskState,
    within,
} from "./label-model.ts";
import type {
    Entry,
    EventContext,
    Item,
    ItemState,
    LabelEvent,
    LabelEventInput,
    Ledger,
    Prediction,
    RunInfo,
    RunInput,
    Task,
    TaskState,
} from "./label-model.ts";
import { ID_PATTERN } from "./review-model.ts";

/** The events a caller appends directly; `run` and `batch` go through the methods that also store data. */
export type AppendInput = Exclude<LabelEventInput, { type: "run" | "batch" }>;

/** What one model call cost and how many of its items came back unusable. */
export interface BatchCost {
    failed: number;
    usd?: number;
    credits?: number;
    ms: number;
}

const INNER_GITIGNORE = [
    "server.json",
    ".lock",
    "*.tmp",
    "*.pid",
].join("\n") + "\n";

/** The bytes before the read offset kept to recognise a replaced file. */
const TAIL_BYTES = 1024;

interface FileMark {
    ino: number;
    size: number;
    mtimeMs: number;
}

interface Line {
    number: number;
    text: string;
}

/** Everything loaded from one task directory, advanced in place as its files grow. */
interface View {
    taskMark: FileMark;
    task: Task;
    items: Map<string, Item>;
    itemsLog: JsonlLog;
    events: LabelEvent[];
    eventsLog: JsonlLog;
    ledger: Ledger;
    runs: Map<string, RunView>;
}

interface RunView {
    log: JsonlLog;
    predictions: Map<string, Prediction>;
}

/**
 * One labelling task under `.ac/label/<task>/`: `task.json`, `items.jsonl`, `predictions/<run>.jsonl` and
 * the append-only `events.jsonl`, all committed. Several processes may hold the same task open: every
 * write runs under the one `.lock` of the label directory, on top of whatever the others added, and every
 * read first catches up. Catching up reads only new bytes; a file that shrank or was replaced (a git
 * checkout) reloads the task. All I/O is synchronous. The lock is not reentrant, so a callback passed to
 * the store must not call it.
 *
 * Returned objects are the store's own; treat them as read-only.
 */
export class LabelStore {
    readonly dir: string;
    readonly taskPath: string;
    readonly itemsPath: string;
    readonly eventsPath: string;
    readonly lockPath: string;
    private readonly clock: () => Date;
    private view: View | null = null;

    private constructor(readonly root: string, readonly id: string, now?: () => Date) {
        this.dir = join(labelDir(root), id);
        this.taskPath = join(this.dir, "task.json");
        this.itemsPath = join(this.dir, "items.jsonl");
        this.eventsPath = join(this.dir, "events.jsonl");
        this.lockPath = join(labelDir(root), ".lock");
        this.clock = now ?? (() => new Date());
    }

    /**
     * Creates a task from an untrusted document. The project's first task also lets `.ac/label/` through
     * the project `.gitignore`; `gitignore` is null for later ones. Throws LabelError for an invalid
     * document or an id already taken, writing nothing.
     */
    static create(
        root: string,
        value: unknown,
        opts: { now?: () => Date } = {},
    ): { store: LabelStore; gitignore: GitignoreOutcome | null } {
        const task = parseTask(value);
        const store = new LabelStore(root, task.id, opts.now);
        mkdirSync(labelDir(root), { recursive: true });
        const gitignore = withFileLock(store.lockPath, () => {
            if (existsSync(store.taskPath)) {
                throw new LabelError(`label task "${task.id}" already exists`);
            }
            const first = LabelStore.list(root).length === 0;
            writeFileSync(join(labelDir(root), ".gitignore"), INNER_GITIGNORE, "utf8");
            const outcome = first ? patchProjectGitignore(join(root, ".gitignore"), ["label"]) : null;
            mkdirSync(store.dir, { recursive: true });
            // Last, because the task exists from the moment this file does.
            writeAtomic(store.taskPath, serializeTask(task));
            return outcome;
        });
        return { store, gitignore };
    }

    /** Opens an existing task; throws LabelError when there is none or a file of it is invalid. */
    static open(root: string, id: string, opts: { now?: () => Date } = {}): LabelStore {
        const store = new LabelStore(root, parseLabelId(id, "task"), opts.now);
        store.current();
        return store;
    }

    /** The ids of the project's tasks, sorted. */
    static list(root: string): string[] {
        let names: string[];
        try {
            names = readdirSync(labelDir(root));
        } catch (error) {
            if (isErrno(error, "ENOENT")) {
                return [];
            }
            throw error;
        }
        return names
            .filter((name) => ID_PATTERN.test(name) && existsSync(join(labelDir(root), name, "task.json")))
            .sort();
    }

    task(): Task {
        return this.current().task;
    }

    /** The items by id, in the order they were added. */
    items(): ReadonlyMap<string, Item> {
        return this.current().items;
    }

    /** The events after `seq` `after`, oldest first. */
    events(after = 0): LabelEvent[] {
        return this.current().events.slice(after);
    }

    lastSeq(): number {
        return this.current().ledger.lastSeq;
    }

    /** The runs by id, oldest first. */
    runs(): ReadonlyMap<string, RunInfo> {
        return this.current().ledger.runs;
    }

    /**
     * A run's predictions by item id. This file, not the `batch` events, says what is done: a rerun asks
     * for the items missing here. Throws LabelError for an unknown run.
     */
    predictions(run: string): ReadonlyMap<string, Prediction> {
        const view = this.current();
        const loaded = view.runs.get(run);
        return loaded !== undefined
            ? loaded.predictions
            : this.locked((fresh) => this.openRun(fresh, run).predictions);
    }

    /** The state of every item; costs the number of items, not the length of the log. */
    state(): TaskState {
        const view = this.current();
        return taskState(view.task, view.ledger, view.items.keys(), activePredictions(view));
    }

    /** The state of one item, without deriving the others. Throws LabelError for an unknown item. */
    itemState(id: string): ItemState {
        const view = this.current();
        if (!view.items.has(id)) {
            throw new LabelError(`unknown item ${JSON.stringify(id)}`);
        }
        return itemState(view.task, view.ledger, id, activePredictions(view).get(id));
    }

    /**
     * Replaces the task document by what `change` returns (untrusted; it receives a copy of the current
     * one). Throws LabelError, writing nothing, when the result is invalid or would orphan stored labels.
     * A stored prediction whose value the new task no longer admits counts as unlabelled. A `threshold`
     * event still beats the thresholds written here.
     */
    updateTask(change: (task: Task) => unknown): Task {
        return this.locked((view) => {
            const next = parseTask(change(structuredClone(view.task)));
            assertTaskChange(view.task, next, view.events, view.items.size);
            writeAtomic(this.taskPath, serializeTask(next));
            return this.sync().task;
        });
    }

    /** Adds items, all or none. Throws LabelError naming the entry that is invalid or already present. */
    addItems(entries: readonly Entry[]): Item[] {
        return this.locked((view) => {
            const added = new Map<string, Item>();
            for (const entry of entries) {
                const item = within(entry.where, () => parseLabelItem(entry.value, view.task));
                if (added.has(item.id) || view.items.has(item.id)) {
                    const why = added.has(item.id) ? "is in this import twice" : "already exists";
                    throw new LabelError(`${entry.where}: item "${item.id}" ${why}`);
                }
                added.set(item.id, item);
            }
            const items = [...added.values()];
            view.itemsLog.extendAtomically(items);
            this.sync();
            return items;
        });
    }

    /** Records a new run. Throws LabelError when the id is taken. */
    createRun(run: RunInput): LabelEvent {
        return this.locked((view) => this.createRunUnlocked(view, run));
    }

    /**
     * Stores the predictions of a file as one run, creating the run when it is new; returns how many. All
     * or none: a refusal leaves neither predictions nor a run. Throws LabelError naming the entry that is
     * invalid, repeated or already predicted in the run.
     */
    importPredictions(run: Omit<RunInput, "source">, entries: readonly Entry[]): number {
        return this.locked((view) => {
            const existing = view.ledger.runs.get(run.run);
            if (existing !== undefined && existing.source !== "import") {
                throw new LabelError(`run "${run.run}" holds predictions made by ${existing.source}, not an import`);
            }
            const stored = existing === undefined ? undefined : this.openRun(view, run.run).predictions;
            const predictions = parseNewPredictions(view, entries, stored);
            // The event first: a crash before the file lands leaves an empty run, which the same import
            // fills when it is repeated. The other order would leave a file that no event vouches for.
            if (existing === undefined) {
                this.createRunUnlocked(view, { ...run, source: "import" });
            }
            this.openRun(this.sync(), run.run).log.extendAtomically(predictions);
            this.sync();
            return predictions.length;
        });
    }

    /**
     * Stores one finished batch of a run: its predictions, all or none, then the `batch` event with its
     * cost. An empty batch records only the cost.
     *
     * The predictions file is the truth about what is done; the event is bookkeeping. A crash between the
     * two loses the cost record of that batch and nothing else, and a crash inside the predictions append
     * keeps its complete lines, so a rerun that asks for the items missing from `predictions(run)` neither
     * repeats nor skips one.
     */
    storeBatch(run: string, predictions: readonly unknown[], cost: BatchCost): LabelEvent {
        return this.locked((view) => {
            const target = this.openRun(view, run);
            const entries = predictions.map((value, index) => ({ where: `[${index}]`, value }));
            const parsed = parseNewPredictions(view, entries, target.predictions);
            const input: LabelEventInput = { type: "batch", run, items: parsed.length, ...cost };
            // Checked before the first write, so that a bad cost does not leave predictions behind.
            this.nextEvent(view, input);
            target.log.append(parsed);
            return this.appendUnlocked(this.sync(), input);
        });
    }

    /** Validates and appends one event; returns it with its `seq` and `at`. */
    append(input: AppendInput): LabelEvent {
        return this.locked((view) => this.appendUnlocked(view, input));
    }

    private createRunUnlocked(view: View, run: RunInput): LabelEvent {
        const input: LabelEventInput = { type: "run", ...run };
        this.nextEvent(view, input);
        // A checkout can bring back a predictions file without its event; adopting it would credit another
        // run's predictions to this one.
        if (markOf(this.runPath(run.run)).size > 0) {
            throw new LabelError(`${this.runPath(run.run)} already exists without a run event; pick another run id`);
        }
        return this.appendUnlocked(view, input);
    }

    private appendUnlocked(view: View, input: LabelEventInput): LabelEvent {
        const event = this.nextEvent(view, input);
        view.eventsLog.append([event]);
        this.sync();
        return event;
    }

    private nextEvent(view: View, input: LabelEventInput): LabelEvent {
        return parseEvent(
            {
                ...input,
                seq: view.ledger.lastSeq + 1,
                at: this.clock().toISOString().replace(/\.\d{3}Z$/, "Z"),
            },
            eventContext(view),
        );
    }

    private locked<T>(fn: (view: View) => T): T {
        this.assertExists();
        return withFileLock(this.lockPath, () => fn(this.sync()));
    }

    /**
     * The view caught up with the disk. Unchanged files cost one stat each and no lock. Otherwise the lock
     * is taken to read too: a writer touches several files, and without it a reader could see a
     * prediction or event before the item or run it names.
     */
    private current(): View {
        const view = this.view;
        const unchanged = view !== null
            && sameMark(markOf(this.taskPath), view.taskMark)
            && [view.itemsLog, view.eventsLog, ...[...view.runs.values()].map((run) => run.log)]
                .every((log) => log.unchanged());
        return unchanged ? view : this.locked((fresh) => fresh);
    }

    /** Catches up with the files; the caller holds the lock. */
    private sync(): View {
        const view = this.view;
        // Dropped until the end, so that a line refused halfway never leaves a half-advanced view.
        this.view = null;
        if (view !== null && sameMark(markOf(this.taskPath), view.taskMark) && this.catchUp(view)) {
            this.view = view;
            return view;
        }
        const loaded = this.emptyView();
        this.catchUp(loaded);
        this.view = loaded;
        return loaded;
    }

    private emptyView(): View {
        this.assertExists();
        const taskMark = markOf(this.taskPath);
        const task = within(this.taskPath, () => {
            const parsed = parseTask(parseJson(readFileSync(this.taskPath, "utf8")));
            if (parsed.id !== this.id) {
                throw new LabelError(`id "${parsed.id}" must equal its directory name "${this.id}"`);
            }
            return parsed;
        });
        return {
            taskMark,
            task,
            items: new Map(),
            itemsLog: new JsonlLog(this.itemsPath),
            events: [],
            eventsLog: new JsonlLog(this.eventsPath),
            ledger: emptyLedger(),
            runs: new Map(),
        };
    }

    /** Reads what was added to each file, referenced files first; false when one of them was replaced. */
    private catchUp(view: View): boolean {
        const items = view.itemsLog.readNew();
        if (items === null) {
            return false;
        }
        for (const line of items) {
            within(`${this.itemsPath} line ${line.number}`, () => {
                const item = parseLabelItem(parseJson(line.text), view.task);
                if (view.items.has(item.id)) {
                    throw new LabelError(`item "${item.id}" is listed twice`);
                }
                view.items.set(item.id, item);
            });
        }
        const events = view.eventsLog.readNew();
        if (events === null) {
            return false;
        }
        for (const line of events) {
            within(`${this.eventsPath} line ${line.number}`, () => {
                const event = parseEvent(parseJson(line.text), eventContext(view));
                // `events(after)` and a tailing reader address events by line, and a bad merge repeats a seq.
                if (event.seq !== line.number) {
                    throw new LabelError(`seq must be ${line.number}, got ${event.seq}`);
                }
                applyEvent(view.ledger, event);
                view.events.push(event);
            });
        }
        for (const [run, loaded] of view.runs) {
            if (!this.catchUpRun(view, run, loaded)) {
                return false;
            }
        }
        if (view.ledger.run !== null) {
            this.openRun(view, view.ledger.run);
        }
        return true;
    }

    private catchUpRun(view: View, run: string, target: RunView): boolean {
        const lines = target.log.readNew();
        for (const line of lines ?? []) {
            within(`${this.runPath(run)} line ${line.number}`, () => {
                const prediction = parsePrediction(parseJson(line.text), view.task, view.items, {
                    dropMismatched: true,
                });
                if (target.predictions.has(prediction.item)) {
                    throw new LabelError(`item "${prediction.item}" is predicted twice`);
                }
                target.predictions.set(prediction.item, prediction);
            });
        }
        return lines !== null;
    }

    /** The run's predictions, read on first use; the caller holds the lock. */
    private openRun(view: View, run: string): RunView {
        const loaded = view.runs.get(run);
        if (loaded !== undefined) {
            return loaded;
        }
        // Also what keeps an unchecked id from becoming a path.
        if (!view.ledger.runs.has(run)) {
            throw new LabelError(`unknown run ${JSON.stringify(run)}`);
        }
        const opened: RunView = {
            log: new JsonlLog(this.runPath(run)),
            predictions: new Map(),
        };
        this.catchUpRun(view, run, opened);
        view.runs.set(run, opened);
        return opened;
    }

    private runPath(run: string): string {
        return join(this.dir, "predictions", `${run}.jsonl`);
    }

    private assertExists(): void {
        if (!existsSync(this.taskPath)) {
            throw new LabelError(`no label task "${this.id}" at ${this.dir}`);
        }
    }
}

/**
 * A JSON Lines file read forward from where the last read stopped; the caller holds the lock. An
 * unterminated last line that is not JSON was cut short by a crash and is never returned. One that is JSON
 * only lacks its newline, as an editor may leave it after a merge: it gets the newline and counts.
 */
class JsonlLog {
    /** The end of the last complete line read. */
    private offset = 0;
    private lines = 0;
    private tail: Buffer = Buffer.alloc(0);
    private mark: FileMark = ABSENT;

    constructor(private readonly path: string) {}

    unchanged(): boolean {
        return sameMark(markOf(this.path), this.mark);
    }

    /** The complete lines added since the last call, or null when the file is not the one read before. */
    readNew(): Line[] | null {
        if (this.unchanged()) {
            return [];
        }
        const now = markOf(this.path);
        // Appending keeps the inode and grows the file. The tail comparison below catches a rewrite that
        // happens to do both, and an inode number reused by a new file.
        const replaced = now.ino !== this.mark.ino || now.size < this.offset || now.size === this.mark.size;
        if (this.offset > 0 && replaced) {
            return null;
        }
        if (now.size === 0) {
            this.mark = now;
            return [];
        }
        const { mark, bytes } = readFrom(this.path, this.offset - this.tail.length);
        if (!bytes.subarray(0, this.tail.length).equals(this.tail)) {
            return null;
        }
        const end = bytes.lastIndexOf(0x0a) + 1;
        if (isJson(bytes.subarray(end).toString("utf8"))) {
            assertLocksHeld();
            appendFileSync(this.path, "\n", "utf8");
            return this.readNew();
        }
        const added = bytes.subarray(this.tail.length, Math.max(end, this.tail.length));
        const texts = added.toString("utf8").split("\n").slice(0, -1);
        const first = this.lines + 1;
        this.offset += added.length;
        this.lines += texts.length;
        // Copied, so that the few bytes kept do not hold the whole read in memory.
        this.tail = Buffer.from(bytes.subarray(Math.max(0, end - TAIL_BYTES), end));
        this.mark = mark;
        return texts.map((text, index) => ({ number: first + index, text }));
    }

    /**
     * Appends one line per value; the caller holds the lock and has just caught up. A partial line a crashed
     * writer left is cut: appending after it would fuse two records into one line that no reader can parse.
     * Throws HubError when the lock was lost or the file grew without it. `readNew` picks the new lines up.
     */
    append(values: readonly unknown[]): void {
        if (values.length === 0) {
            return;
        }
        mkdirSync(dirname(this.path), { recursive: true });
        const torn = this.hasTornLine();
        assertLocksHeld();
        if (torn) {
            truncateSync(this.path, this.offset);
        }
        appendFileSync(this.path, serializeLines(values), "utf8");
    }

    /**
     * Adds one line per value by replacing the file, so that even a crash leaves all of them or none. For
     * imports only: it copies the file, and other processes reload it.
     */
    extendAtomically(values: readonly unknown[]): void {
        if (values.length === 0) {
            return;
        }
        mkdirSync(dirname(this.path), { recursive: true });
        // For its refusal only: the copy below leaves out whatever lies beyond the offset.
        this.hasTornLine();
        const existing = this.offset === 0 ? "" : readFileSync(this.path).subarray(0, this.offset).toString("utf8");
        writeAtomic(this.path, existing + serializeLines(values));
    }

    /**
     * Whether a partial line lies beyond the offset. Throws LabelError for a complete one: something wrote it
     * without the lock after the last read, and cutting it would delete a stored record.
     */
    private hasTornLine(): boolean {
        if (markOf(this.path).size <= this.offset) {
            return false;
        }
        const { bytes } = readFrom(this.path, this.offset);
        if (bytes.includes(0x0a)) {
            throw new LabelError(`${this.path} was changed by something else during this write; run the command again`);
        }
        return bytes.length > 0;
    }
}

const ABSENT: FileMark = {
    ino: 0,
    size: 0,
    mtimeMs: 0,
};

function markOf(path: string): FileMark {
    return statSync(path, { throwIfNoEntry: false }) ?? ABSENT;
}

function sameMark(a: FileMark, b: FileMark): boolean {
    return a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** The bytes from `start` to the end, with the mark of the very file they were read from. */
function readFrom(path: string, start: number): { mark: FileMark; bytes: Buffer } {
    const fd = openSync(path, "r");
    try {
        const { ino, size, mtimeMs } = fstatSync(fd);
        const bytes = Buffer.alloc(Math.max(0, size - start));
        let filled = 0;
        while (filled < bytes.length) {
            const count = readSync(fd, bytes, filled, bytes.length - filled, start + filled);
            if (count === 0) {
                break;
            }
            filled += count;
        }
        return { mark: { ino, size, mtimeMs }, bytes: bytes.subarray(0, filled) };
    } finally {
        closeSync(fd);
    }
}

function isJson(text: string): boolean {
    try {
        JSON.parse(text);
        return true;
    } catch (error) {
        if (error instanceof SyntaxError) {
            return false;
        }
        throw error;
    }
}

function parseNewPredictions(
    view: View,
    entries: readonly Entry[],
    stored: ReadonlyMap<string, Prediction> | undefined,
): Prediction[] {
    const added = new Map<string, Prediction>();
    for (const entry of entries) {
        const prediction = within(entry.where, () => parsePrediction(entry.value, view.task, view.items));
        if (added.has(prediction.item) || stored?.has(prediction.item)) {
            const why = added.has(prediction.item) ? "is in this import twice" : "is already predicted in this run";
            throw new LabelError(`${entry.where}: item "${prediction.item}" ${why}`);
        }
        added.set(prediction.item, prediction);
    }
    return [...added.values()];
}

function activePredictions(view: View): ReadonlyMap<string, Prediction> {
    const active = view.ledger.run === null ? undefined : view.runs.get(view.ledger.run);
    return active?.predictions ?? new Map();
}

function eventContext(view: View): EventContext {
    return {
        task: view.task,
        items: view.items,
        runs: view.ledger.runs,
    };
}

function labelDir(root: string): string {
    return join(root, ".ac", "label");
}

function serializeTask(task: Task): string {
    return JSON.stringify(task, null, 2) + "\n";
}

function serializeLines(values: readonly unknown[]): string {
    return values.map((value) => JSON.stringify(value) + "\n").join("");
}

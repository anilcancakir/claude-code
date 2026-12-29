import {
    ITEM_STATUSES,
    parseDecision,
    parseGroup,
    parseHub,
    parseId,
    parseItem,
    parseOneOf,
    parsePins,
    ReviewError,
    TARGETS,
    VERDICTS,
} from "./review-model.ts";
import type {
    Artifact,
    Decision,
    DecisionOption,
    Group,
    Hub,
    Item,
    ItemStatus,
    Link,
    Note,
    Pin,
    RoundSummary,
    Target,
    Verdict,
    Version,
} from "./review-model.ts";
import type { ReviewStore } from "./review-store.ts";

/**
 * An item as the agent presents it. An omitted optional field keeps the stored value on update;
 * `links` and `meta` replace the stored ones when given; `status` defaults to `review` for a new
 * item. `note` appends an agent note.
 */
export interface ItemInput extends Artifact {
    id: string;
    /** Required for a new item; an update without it keeps the stored name. */
    name?: string;
    group?: string;
    status?: ItemStatus;
    body?: string;
    brief?: string;
    summary?: string;
    versions?: Version[];
    links?: Link[];
    meta?: Record<string, string>;
    note?: string;
}

/**
 * A decision as the agent presents it; same update rules as ItemInput, and omitted `options` keep the
 * stored ones. Given options replace them, but an option without a `src` keeps the artifact of the
 * stored option with its label. A new decision opens `open` and needs its options.
 */
export interface DecisionInput extends Artifact {
    id: string;
    title: string;
    group?: string;
    context?: string;
    example?: string;
    options?: DecisionOption[];
    note?: string;
}

/** The user's answer to one item or decision, as the browser or CLI sends it. */
/** Reads the page count of an artifact's PDF; undefined when it is no PDF or cannot be read. */
export type PageCounter = (artifact: Artifact) => number | undefined;

export interface AnswerInput {
    target: Target;
    id: string;
    verdict: Verdict;
    note?: string;
    pins?: Pin[];
    option?: string;
}

/** Adds a group or replaces the one with the same id in place. */
export function upsertGroup(store: ReviewStore, input: Group): Group {
    const group = parseGroup(input, "");
    return store.transact((hub) => {
        const index = hub.groups.findIndex((existing) => existing.id === group.id);
        if (index === -1) {
            hub.groups.push(group);
        } else {
            hub.groups[index] = group;
        }
        return {
            result: group,
            event: { type: "upsert", target: "hub", id: group.id, round: hub.round },
        };
    });
}

/**
 * Adds an item at the end, or updates the one with the same id in its position. A planned item that gets its
 * file and no explicit status moves to `review`: drawing it is what puts it in front of the user.
 */
export function upsertItem(store: ReviewStore, input: ItemInput): Item {
    const { note, ...fields } = input;
    return store.transact((hub) => {
        const index = hub.items.findIndex((existing) => existing.id === input.id);
        const existing = index === -1 ? undefined : hub.items[index];
        const drawn = existing?.status === "planned" && fields.src !== undefined;
        const item = parseItem({
            ...existing,
            ...definedFields(fields),
            status: fields.status ?? (drawn ? "review" : existing?.status) ?? "review",
            links: fields.links ?? existing?.links ?? [],
            meta: fields.meta ?? existing?.meta ?? {},
            notes: existing?.notes ?? [],
            updated: store.timestamp(),
        }, "");
        assertGroupExists(hub, item.group);
        if (note !== undefined && note.trim() !== "") {
            item.notes.push(makeNote(store, hub, "agent", "note", note));
        }
        if (index === -1) {
            hub.items.push(item);
        } else {
            hub.items[index] = item;
        }
        return {
            result: item,
            event: { type: "upsert", target: "item", id: item.id, round: hub.round },
        };
    });
}

/** Adds `link` to an item, or replaces the one with the same target and label; the other links stay. */
export function upsertLink(store: ReviewStore, id: string, link: Link): { added: boolean } {
    return store.transact((hub) => {
        const item = findItem(hub, id);
        const index = item.links.findIndex((existing) => existing.to === link.to && existing.label === link.label);
        const added = index === -1;
        if (added) {
            item.links.push(link);
        } else {
            item.links[index] = link;
        }
        item.updated = store.timestamp();
        return {
            result: { added },
            event: { type: "upsert", target: "item", id, round: hub.round },
        };
    });
}

/** Adds a decision at the end, or updates the one with the same id in its position. */
export function upsertDecision(store: ReviewStore, input: DecisionInput): Decision {
    const { note, ...fields } = input;
    return store.transact((hub) => {
        const index = hub.decisions.findIndex((existing) => existing.id === input.id);
        const existing = index === -1 ? undefined : hub.decisions[index];
        const decision = parseDecision({
            ...existing,
            ...definedFields(fields),
            options: fields.options === undefined
                ? existing?.options
                : keepOptionArtifacts(fields.options, existing?.options ?? []),
            status: existing?.status ?? "open",
            notes: existing?.notes ?? [],
            updated: store.timestamp(),
        }, "");
        assertGroupExists(hub, decision.group);
        if (note !== undefined && note.trim() !== "") {
            decision.notes.push(makeNote(store, hub, "agent", "note", note));
        }
        if (index === -1) {
            hub.decisions.push(decision);
        } else {
            hub.decisions[index] = decision;
        }
        return {
            result: decision,
            event: { type: "upsert", target: "decision", id: decision.id, round: hub.round },
        };
    });
}

/**
 * Applies the user's answer live, logs it as an `answer` event in the open round and clears the
 * target's draft, all under one lock. Items take `approved`, `revise` (which needs a note or a pin
 * with text) and `skipped`; decisions take `chose` (naming an option label) and `skipped`.
 * `pagesOf` bounds page pins by the PDF as it is on disk now.
 */
export function answer(
    store: ReviewStore,
    input: AnswerInput,
    pagesOf: PageCounter = () => undefined,
): Item | Decision {
    const target = parseOneOf(input.target, TARGETS, "target");
    const verdict = parseOneOf(input.verdict, VERDICTS, "verdict");
    const pins = input.pins === undefined ? [] : parsePins(input.pins, "pins");
    const text = input.note ?? "";
    return store.transact((hub) => {
        const entity = target === "item"
            ? answerItem(store, hub, input.id, verdict, text, pins, pagesOf)
            : answerDecision(store, hub, input.id, verdict, text, pins, input.option, pagesOf);
        entity.updated = store.timestamp();
        return {
            result: entity,
            event: {
                type: "answer",
                target,
                id: entity.id,
                round: hub.round,
                verdict,
                option: verdict === "chose" ? input.option : undefined,
                note: text === "" ? undefined : text,
                pins: pins.length === 0 ? undefined : pins,
            },
            clearDraft: `${target}:${entity.id}`,
        };
    });
}

/** Puts a revised item back in front of the reviewer with an agent note saying what changed. */
export function markRedrawn(store: ReviewStore, id: string, text: string): Item {
    return store.transact((hub) => {
        const item = findItem(hub, id);
        item.status = "review";
        item.notes.push(makeNote(store, hub, "agent", "redrawn", text));
        item.updated = store.timestamp();
        return {
            result: item,
            event: { type: "redrawn", target: "item", id, round: hub.round, note: text },
        };
    });
}

/** Appends an agent note to an item or decision without changing its status. */
export function addNote(store: ReviewStore, target: Target, id: string, text: string): Item | Decision {
    const checkedTarget = parseOneOf(target, TARGETS, "target");
    if (text.trim() === "") {
        throw new ReviewError("note must not be empty");
    }
    return store.transact((hub) => {
        const entity = checkedTarget === "item" ? findItem(hub, id) : findDecision(hub, id);
        entity.notes.push(makeNote(store, hub, "agent", "note", text));
        entity.updated = store.timestamp();
        return {
            result: entity,
            event: { type: "note", target: checkedTarget, id, round: hub.round, note: text },
        };
    });
}

/** Moves an item to `status` on the agent's behalf, recording why in a `status` note. */
export function setStatus(store: ReviewStore, id: string, status: ItemStatus, text = ""): Item {
    const checkedStatus = parseOneOf(status, ITEM_STATUSES, "status");
    return store.transact((hub) => {
        const item = findItem(hub, id);
        item.status = checkedStatus;
        item.notes.push(makeNote(store, hub, "agent", "status", text, { status: checkedStatus }));
        item.updated = store.timestamp();
        return {
            result: item,
            event: {
                type: "status",
                target: "item",
                id,
                round: hub.round,
                status: checkedStatus,
                note: text === "" ? undefined : text,
            },
        };
    });
}

/**
 * Closes the open round: counts its answers (only the last answer per target counts), logs a
 * `round` event carrying the summary and the closed round's number, and opens the next round.
 */
export function sendRound(store: ReviewStore): { round: number; summary: RoundSummary } {
    return store.transact((hub) => {
        const closing = hub.round;
        const latest = new Map<string, Verdict>();
        for (const event of store.events(0)) {
            if (event.type === "answer" && event.round === closing && event.verdict !== undefined) {
                latest.set(`${event.target}:${event.id}`, event.verdict);
            }
        }
        const summary: RoundSummary = {
            approved: 0,
            revise: 0,
            chose: 0,
            skipped: 0,
        };
        for (const verdict of latest.values()) {
            summary[verdict] += 1;
        }
        hub.round = closing + 1;
        return {
            result: { round: closing, summary },
            event: { type: "round", target: "hub", id: "round", round: closing, summary },
        };
    });
}

/**
 * Merges an untrusted hub document by id: an imported group, item or decision replaces the stored
 * one wholesale (notes included) and a new one is appended. The stored title, language and round
 * survive unless the hub holds no items and no decisions yet.
 */
export function importHub(store: ReviewStore, doc: unknown): { groups: number; items: number; decisions: number } {
    const incoming = parseHub(doc, "import");
    return store.transact((hub) => {
        if (hub.items.length === 0 && hub.decisions.length === 0) {
            hub.title = incoming.title;
            hub.lang = incoming.lang;
            hub.round = incoming.round;
        }
        hub.groups = mergeById(hub.groups, incoming.groups);
        hub.items = mergeById(hub.items, incoming.items);
        hub.decisions = mergeById(hub.decisions, incoming.decisions);
        for (const entity of [...hub.items, ...hub.decisions]) {
            assertGroupExists(hub, entity.group);
        }
        return {
            result: {
                groups: incoming.groups.length,
                items: incoming.items.length,
                decisions: incoming.decisions.length,
            },
            event: { type: "upsert", target: "hub", id: "import", round: hub.round },
        };
    });
}

/** The items the user sent back, each with the latest `revise` note telling the agent what to change. */
export function pendingRevisions(hub: Hub): Array<{ item: Item; note: Note | undefined }> {
    return hub.items
        .filter((item) => item.status === "redo")
        .map((item) => ({
            item,
            note: [...item.notes].reverse().find((note) => note.type === "revise"),
        }));
}

function answerItem(
    store: ReviewStore,
    hub: Hub,
    id: string,
    verdict: Verdict,
    text: string,
    pins: Pin[],
    pagesOf: PageCounter,
): Item {
    const item = findItem(hub, id);
    assertPagesExist(item, pins, `item "${id}"`, pagesOf);
    switch (verdict) {
        case "approved":
            item.status = "approved";
            item.notes.push(makeNote(store, hub, "user", "approved", text, { pins }));
            return item;
        case "revise":
            if (text.trim() === "" && !pins.some((pin) => pin.text.trim() !== "")) {
                throw new ReviewError(`a revision of item "${id}" needs a note or a pin with text`);
            }
            item.status = "redo";
            item.notes.push(makeNote(store, hub, "user", "revise", text, { pins }));
            return item;
        case "skipped":
            pushSkipNote(store, hub, item, text, pins);
            return item;
        case "chose":
            throw new ReviewError(`item "${id}" cannot take the verdict chose; it applies to decisions`);
    }
}

function answerDecision(
    store: ReviewStore,
    hub: Hub,
    id: string,
    verdict: Verdict,
    text: string,
    pins: Pin[],
    option: string | undefined,
    pagesOf: PageCounter,
): Decision {
    const decision = findDecision(hub, id);
    assertPagesExist(decision, pins, `decision "${id}"`, pagesOf);
    switch (verdict) {
        case "chose":
            if (option === undefined || !decision.options.some((candidate) => candidate.label === option)) {
                const labels = decision.options.map((candidate) => candidate.label).join(", ");
                throw new ReviewError(`decision "${id}" needs option to be one of ${labels}`);
            }
            decision.status = "decided";
            decision.chosen = option;
            decision.notes.push(makeNote(store, hub, "user", "chose", text, { pins, option }));
            return decision;
        case "skipped":
            pushSkipNote(store, hub, decision, text, pins);
            return decision;
        case "approved":
        case "revise":
            throw new ReviewError(`decision "${id}" cannot take the verdict ${verdict}; choose an option or skip`);
    }
}

/** A page pin must land on a page of the PDF when its page count can be read. */
function assertPagesExist(artifact: Artifact, pins: Pin[], label: string, pagesOf: PageCounter): void {
    const pagePins = pins.filter((pin) => pin.anchor.kind === "page");
    const pages = pagePins.length === 0 ? undefined : pagesOf(artifact);
    if (pages === undefined) {
        return;
    }
    for (const pin of pagePins) {
        if (pin.anchor.kind === "page" && pin.anchor.page > pages) {
            throw new ReviewError(`page ${pin.anchor.page} is past the last page of ${label} (${pages})`);
        }
    }
}

function pushSkipNote(store: ReviewStore, hub: Hub, entity: Item | Decision, text: string, pins: Pin[]): void {
    if (text !== "" || pins.length > 0) {
        entity.notes.push(makeNote(store, hub, "user", "skipped", text, { pins }));
    }
}

function makeNote(
    store: ReviewStore,
    hub: Hub,
    by: Note["by"],
    type: Note["type"],
    text: string,
    extra: Pick<Partial<Note>, "pins" | "option" | "status"> = {},
): Note {
    const note: Note = {
        at: store.timestamp(),
        by,
        type,
        text,
        pins: extra.pins ?? [],
        round: hub.round,
    };
    if (extra.option !== undefined) {
        note.option = extra.option;
    }
    if (extra.status !== undefined) {
        note.status = extra.status;
    }
    return note;
}

function findItem(hub: Hub, id: string): Item {
    const item = hub.items.find((candidate) => candidate.id === id);
    if (item === undefined) {
        throw new ReviewError(`unknown item "${parseId(id, "id")}"`);
    }
    return item;
}

function findDecision(hub: Hub, id: string): Decision {
    const decision = hub.decisions.find((candidate) => candidate.id === id);
    if (decision === undefined) {
        throw new ReviewError(`unknown decision "${parseId(id, "id")}"`);
    }
    return decision;
}

function assertGroupExists(hub: Hub, group: string | undefined): void {
    if (group !== undefined && !hub.groups.some((candidate) => candidate.id === group)) {
        throw new ReviewError(`unknown group "${group}"`);
    }
}

function mergeById<T extends { id: string }>(stored: T[], incoming: T[]): T[] {
    const merged = [...stored];
    for (const entity of incoming) {
        const index = merged.findIndex((candidate) => candidate.id === entity.id);
        if (index === -1) {
            merged.push(entity);
        } else {
            merged[index] = entity;
        }
    }
    return merged;
}

/** Gives each option that names no `src` the artifact of the stored option with the same label. */
function keepOptionArtifacts(options: DecisionOption[], stored: DecisionOption[]): DecisionOption[] {
    return options.map((option) => {
        const previous = stored.find((candidate) => candidate.label === option.label);
        if (option.src !== undefined || previous?.src === undefined) {
            return option;
        }
        const { kind, src, still, width } = previous;
        return { kind, src, still, width, ...definedFields(option), label: option.label };
    });
}

/** Drops undefined keys so an omitted input field leaves the stored value in place. */
function definedFields<T extends object>(fields: T): Partial<T> {
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

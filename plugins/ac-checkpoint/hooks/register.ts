import type {
    AgentInfo,
    EngineInterface,
    Register,
    SessionCompactResult,
    ToolCallResult,
    TurnCompleteInput,
} from 'claude-code'
import type { PendingCheckpoint } from '../types'

const TOOL = 'mcp__ac-checkpoint__checkpoint'
const PENDING = { plugin: 'ac-checkpoint', key: 'pending' } as const

const DEFAULT_MIN_TOKENS = 500_000
const MIN_PERCENT = 70
const SHOWN_PERCENT = 50
const PENDING_TTL_MS = 10 * 60 * 1000
const COMPACT_RETRY_MS = 500
const COMPACT_ATTEMPTS = 20

const DESCRIPTION = [
    'Checkpoint the session at a safe boundary: a slice, wave or step is done and nothing is left half-written.',
    'When the context is large and no background agent runs, the session compacts once this turn ends, then',
    '`resume` starts the next turn by itself. Under the threshold, or while an agent runs, it says to go on.',
    'A turn that ends to wait for running agents needs no call: over the threshold it compacts by itself.',
    'Follow the text it returns: on `Checkpoint scheduled:` end the turn at once with one short line.',
].join(' ')

const INPUT_SCHEMA = {
    type: 'object',
    properties: {
        resume: {
            type: 'string',
            description: 'The prompt that continues the work after compaction: a `/command args` line or plain text.',
        },
        instructions: {
            type: 'string',
            description: 'What the compaction summary must keep: the plan path, decisions taken, the next step.',
        },
    },
    required: [
        'resume',
        'instructions',
    ],
    additionalProperties: false,
}

/**
 * A compaction between its turn end and its resume; `isCancelled` turns true once any other prompt arrives.
 */
type Settling = {
    isCancelled: boolean;
};

/**
 * What to do at a turn end: `resume` is absent when running agents wake the session by themselves.
 */
type Boundary = {
    instructions: string;
    resume?: string;
};

/**
 * How full the context is against the compaction window; `isDue` once it is worth compacting at a boundary.
 */
type Fill = {
    tokens: number;
    window: number;
    percent: number;
    minTokens: number;
    isDue: boolean;
};

/**
 * Registers the checkpoint tool, answers its calls, and runs a scheduled checkpoint once the main loop's turn ends.
 *
 * The tool never compacts inside the turn that called it: it only records the checkpoint, and the compaction
 * happens after `turn.complete`, outside that hook's budget. A prompt that is not this plugin's own, arriving
 * before the resume is sent, cancels the rest: the person has acted, so nothing is compacted or sent for them.
 *
 * A turn that ends while agents still run is a boundary of its own: the session only waits for their reports, and
 * its prompt cache is still warm, so over the threshold it compacts there without being asked.
 */
export const register: Register = on => {
    let settling: Settling | undefined

    on('prompt.submit', async ($, e, next) => {
        const isOwn = e.origin.kind === 'plugin' && e.origin.name === $.plugin.name

        if (settling !== undefined && !isOwn) {
            settling.isCancelled = true
        }

        const note = await fillNote($).catch(() => undefined)

        return next(note === undefined ? e : { ...e, context: [...(e.context ?? []), note] })
    })

    on('session.start', async ($, e, next) => {
        const started = await next(e)

        await $.tool.register({ name: 'checkpoint', description: DESCRIPTION, inputSchema: INPUT_SCHEMA })
            .catch((error: unknown) => fail($, 'could not register the checkpoint tool', error))

        return started
    })

    on('tool.run', { tool: TOOL }, async ($, e) => {
        const resume = typeof e.resume === 'string' ? e.resume.trim() : ''
        const instructions = typeof e.instructions === 'string' ? e.instructions.trim() : ''

        if (resume === '') {
            return { deny: 'ac-checkpoint: `resume` must be a non-empty prompt or `/command args` line.' }
        }

        return answer(await schedule($, resume, instructions))
    }).catch(() => ({ deny: 'ac-checkpoint: the checkpoint could not be evaluated; continue in this turn.' }))

    on('turn.complete', async ($, e, next) => {
        const completed = await next(e)

        if (e.agentId !== undefined) {
            return completed
        }

        // One run at a time, listening for a prompt from here on: the calls below already take a moment.
        const run: Settling = { isCancelled: false }
        if (settling !== undefined) {
            settling.isCancelled = true
        }
        settling = run

        const boundary = await boundaryAt($, e).catch((error: unknown) => {
            fail($, 'the checkpoint was dropped', error)

            return undefined
        })

        if (boundary === undefined) {
            if (settling === run) {
                settling = undefined
            }

            return completed
        }

        // The turn is still winding down inside this hook, so compaction runs from a timer of its own.
        $.clock.after(0, () => {
            compactThenResume($, boundary, run)
                .catch((error: unknown) => fail($, 'the checkpoint did not compact', error))
                .finally(() => {
                    if (settling === run) {
                        settling = undefined
                    }
                })
        })

        return completed
    })
}

/**
 * Decides the tool's answer and records the checkpoint when it is due; the answer's prefix is a contract that
 * Stop hooks match in the transcript.
 */
async function schedule($: EngineInterface, resume: string, instructions: string): Promise<string> {
    const { tokens, window, percent, minTokens, isDue } = await fillOf($)

    if (!isDue) {
        return [
            `No checkpoint needed: the context holds ${tokens} tokens (${percent}% of the ${window}-token`,
            `compaction window), under ${minTokens} and ${MIN_PERCENT}%; continue in this turn.`,
        ].join(' ')
    }

    const active = (await activeAgents($)).length

    if (active > 0) {
        return `Checkpoint not now: ${active} agent(s) still running; continue; call again at the next boundary.`
    }

    await $.state.set(PENDING, { resume, instructions, at: await $.clock.now() })

    return [
        'Checkpoint scheduled: end your turn now with one short line.',
        `The session will compact and then resume with: ${resume}`,
    ].join(' ')
}

/**
 * The compaction this turn end calls for: a due checkpoint, or else a wait for running agents over the threshold.
 *
 * A checkpoint whose agents started after it was scheduled is a wait as well: it keeps its instructions, but not
 * its resume, because the first report starts the next turn and a resume prompt would start one ahead of it.
 */
async function boundaryAt($: EngineInterface, e: TurnCompleteInput): Promise<Boundary | undefined> {
    const pending = await due($, e)

    if (e.reason !== 'answer') {
        return undefined
    }

    const agents = await activeAgents($)

    if (agents.length === 0) {
        return pending
    }

    if (pending === undefined && !(await fillOf($)).isDue) {
        return undefined
    }

    return { instructions: waitInstructions(agents, pending) }
}

/**
 * What the summary keeps when nobody wrote instructions for it: enough to act on each report when it arrives.
 */
function waitInstructions(agents: readonly AgentInfo[], pending?: PendingCheckpoint): string {
    const planned = pending === undefined
        ? []
        : [pending.instructions, `Once the reports are in, the work continues with: ${pending.resume}`]

    return [
        ...planned,
        'The session is waiting for background agents; each report arrives later as a task notification.',
        'Keep, for every agent below, its id, what it was asked, and what to do with its report.',
        'Keep also: every standing rule of the user with its conditions, open work, decisions in force, the next',
        'steps, and the paths of the plan, notes and files in work.',
        // Writing the summary is what a compaction waits for, and one that copies the last grows every time.
        'Write the summary fresh and under 30,000 characters: do not copy the earlier one forward whole, and leave',
        'out finished work that the plan, the notes or git already hold.',
        'Running agents:',
        ...agents.map(agent => `- ${agent.id} (${agent.type}): ${agent.description}`),
    ].join('\n')
}

/**
 * Consumes the pending checkpoint at the end of a main-loop turn and answers it when it is due; `undefined` when
 * there is none, the turn did not end in an answer, or it went stale.
 */
async function due($: EngineInterface, e: TurnCompleteInput): Promise<PendingCheckpoint | undefined> {
    const { value: pending } = await $.state.get(PENDING)

    if (pending === undefined || pending === null) {
        return undefined
    }

    // 1. A checkpoint answers one turn end: whatever follows, it is consumed here.
    await $.state.set(PENDING, null)

    // 2. Only a turn the model ended by answering, soon after scheduling, is the boundary it asked for.
    if (e.reason !== 'answer' || await $.clock.now() - pending.at > PENDING_TTL_MS) {
        return undefined
    }

    return pending
}

/**
 * Compacts with the boundary's instructions, then sends its resume prompt when it has one. A vetoed compaction, or a prompt the
 * person sent meanwhile, sends nothing; a failed resume is reported once and never compacts again.
 */
async function compactThenResume($: EngineInterface, boundary: Boundary, run: Settling): Promise<void> {
    const { instructions, resume } = boundary
    const compacted = await compactWithRetry($, instructions, run)

    if (resume === undefined) {
        return
    }

    if (compacted === undefined) {
        cancelled($)

        return
    }

    if (compacted.skip !== undefined) {
        return
    }

    if (run.isCancelled) {
        cancelled($)

        return
    }

    await resumeWith($, resume)
        .catch((error: unknown) => fail($, `resume ${resume} failed`, error))
}

/**
 * Compacts, retrying while the engine refuses; `undefined` when another prompt arrived before it went through.
 */
async function compactWithRetry(
    $: EngineInterface,
    instructions: string,
    run: Settling,
): Promise<SessionCompactResult | undefined> {
    for (let attempt = 1; ; attempt++) {
        if (run.isCancelled) {
            return undefined
        }

        try {
            return await $.session.compact({ instructions })
        } catch (error: unknown) {
            // `compact` rejects while a turn runs, and the turn that scheduled it may not have released the loop yet.
            if (attempt >= COMPACT_ATTEMPTS) {
                throw error
            }

            await delay($, COMPACT_RETRY_MS)
        }
    }
}

function cancelled($: EngineInterface): void {
    $.ui.toast('ac-checkpoint: a prompt arrived before the resume, so the checkpoint was dropped and nothing was sent.')
}

async function resumeWith($: EngineInterface, resume: string): Promise<void> {
    if (!resume.startsWith('/')) {
        await $.prompt.submit({ text: resume, asUser: true })

        return
    }

    const line = resume.slice(1)
    const space = line.indexOf(' ')

    await $.command.run(space === -1
        ? { command: line }
        : { command: line.slice(0, space), args: line.slice(space + 1) })
}

async function fillOf($: EngineInterface): Promise<Fill> {
    const minTokens = await thresholdOf($)
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const tokens = context.tokens ?? 0

    // An autoCompactWindow setting can sit below the model's window, and the engine compacts against it.
    const window = context.breakdown?.rawMaxTokens ?? context.window
    const percent = Math.round((tokens / window) * 100)

    // A small window reaches auto-compaction before the token threshold, so its fill counts too.
    return { tokens, window, percent, minTokens, isDue: tokens >= minTokens || percent >= MIN_PERCENT }
}

/**
 * The line a prompt carries for the model alone once the context is half full; `undefined` below that.
 */
async function fillNote($: EngineInterface): Promise<string | undefined> {
    const { tokens, window, percent } = await fillOf($)

    if (percent < SHOWN_PERCENT) {
        return undefined
    }

    return [
        `ac-checkpoint: the context is ${percent}% full (${tokens} of ${window} tokens before auto-compaction).`,
        'Compaction keeps the work going, so do not cut the task short for it.',
    ].join(' ')
}

async function thresholdOf($: EngineInterface): Promise<number> {
    const configured = (await $.env.get('AC_CHECKPOINT_MIN_TOKENS'))?.trim() ?? ''
    const parsed = /^\d+$/.test(configured) ? Number(configured) : 0

    return parsed > 0 ? parsed : DEFAULT_MIN_TOKENS
}

/**
 * The agents whose report is still to come; an idle teammate has none, although its task counts as running.
 */
async function activeAgents($: EngineInterface): Promise<AgentInfo[]> {
    const agents = await $.agent.list()

    return agents.filter(agent => (
        agent.status !== 'idle' && (agent.taskStatus === 'running' || agent.taskStatus === 'pending')
    ))
}

function answer(text: string): ToolCallResult {
    return { result: text }
}

function delay($: EngineInterface, ms: number): Promise<void> {
    return new Promise(resolve => {
        $.clock.after(ms, resolve)
    })
}

function fail($: EngineInterface, what: string, error: unknown): void {
    $.ui.toast(`ac-checkpoint: ${what}: ${error instanceof Error ? error.message : String(error)}`)
}

import type {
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
const PENDING_TTL_MS = 10 * 60 * 1000
const COMPACT_RETRY_MS = 500
const COMPACT_ATTEMPTS = 20

const DESCRIPTION = [
    'Checkpoint the session at a safe boundary: a slice, wave or step is done and nothing is left half-written.',
    'When the context is large and no background agent runs, the session compacts once this turn ends, then',
    '`resume` starts the next turn by itself. Under the threshold, or while an agent runs, it says to go on.',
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
 * A checkpoint between its turn end and its resume; `isCancelled` turns true once the person sends a prompt.
 */
type Settling = {
    isCancelled: boolean;
};

/**
 * Registers the checkpoint tool, answers its calls, and runs a scheduled checkpoint once the main loop's turn ends.
 *
 * The tool never compacts inside the turn that called it: it only records the checkpoint, and the compaction
 * happens after `turn.complete`, outside that hook's budget. A prompt that is not this plugin's own, arriving
 * before the resume is sent, cancels the rest: the person has acted, so nothing is compacted or sent for them.
 */
export const register: Register = on => {
    let settling: Settling | undefined

    on('prompt.submit', ($, e, next) => {
        const isOwn = e.origin.kind === 'plugin' && e.origin.name === $.plugin.name

        if (settling !== undefined && !isOwn) {
            settling.isCancelled = true
        }

        return next(e)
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

        const pending = await due($, e).catch((error: unknown) => {
            fail($, 'the checkpoint was dropped', error)

            return undefined
        })

        if (pending === undefined) {
            return completed
        }

        const run: Settling = { isCancelled: false }
        settling = run

        // The turn is still winding down inside this hook, so compaction runs from a timer of its own.
        $.clock.after(0, () => {
            compactThenResume($, pending, run)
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
    const minTokens = await thresholdOf($)
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const tokens = context.tokens ?? 0

    // An autoCompactWindow setting can sit below the model's window, and the engine compacts against it.
    const compactWindow = context.breakdown?.rawMaxTokens ?? context.window
    const percent = Math.round((tokens / compactWindow) * 100)

    // A small window reaches auto-compaction before the token threshold, so its fill schedules too.
    if (tokens < minTokens && percent < MIN_PERCENT) {
        return [
            `No checkpoint needed: the context holds ${tokens} tokens (${percent}% of the ${compactWindow}-token`,
            `compaction window), under ${minTokens} and ${MIN_PERCENT}%; continue in this turn.`,
        ].join(' ')
    }

    const active = await activeAgents($)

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
 * Consumes the pending checkpoint at the end of a main-loop turn and answers it when it is due; `undefined` when
 * there is none, the turn did not end in an answer, it went stale, or an agent still runs (its notification wakes
 * the session instead).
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

    // 3. Compacting under a running agent would cut its report loose from the work it belongs to.
    return await activeAgents($) > 0 ? undefined : pending
}

/**
 * Compacts with the checkpoint's instructions, then sends its resume prompt. A vetoed compaction, or a prompt the
 * person sent meanwhile, sends nothing; a failed resume is reported once and never compacts again.
 */
async function compactThenResume($: EngineInterface, pending: PendingCheckpoint, run: Settling): Promise<void> {
    const compacted = await compactWithRetry($, pending.instructions, run)

    if (compacted === undefined || compacted.skip !== undefined) {
        return
    }

    if (run.isCancelled) {
        cancelled($)

        return
    }

    await resumeWith($, pending.resume)
        .catch((error: unknown) => fail($, `resume ${pending.resume} failed`, error))
}

/**
 * Compacts, retrying while the engine refuses; `undefined` when the person sent a prompt before it went through.
 */
async function compactWithRetry(
    $: EngineInterface,
    instructions: string,
    run: Settling,
): Promise<SessionCompactResult | undefined> {
    for (let attempt = 1; ; attempt++) {
        if (run.isCancelled) {
            cancelled($)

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

async function thresholdOf($: EngineInterface): Promise<number> {
    const configured = (await $.env.get('AC_CHECKPOINT_MIN_TOKENS'))?.trim() ?? ''
    const parsed = /^\d+$/.test(configured) ? Number(configured) : 0

    return parsed > 0 ? parsed : DEFAULT_MIN_TOKENS
}

async function activeAgents($: EngineInterface): Promise<number> {
    const agents = await $.agent.list()

    return agents.filter(agent => agent.taskStatus === 'running' || agent.taskStatus === 'pending').length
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

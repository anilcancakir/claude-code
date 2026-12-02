import type {
    AgentInfo,
    On,
    SessionCompactResult,
    SessionContextBreakdown,
    TurnCompleteInput,
} from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'

const TOOL = 'mcp__ac-checkpoint__checkpoint'

type World = {
    clock: MockClock;
    compactions: (string | undefined)[];
    commands: { command: string; args: string }[];
    prompts: { text: string; asUser: boolean }[];
    pendingWrites: unknown[];
    toasts: string[];
};

type WorldOptions = {
    tokens?: number;
    window?: number;
    compactWindow?: number;
    unknownCommand?: string;
    agents?: AgentInfo['taskStatus'][];
    compact?: SessionCompactResult;
    env?: Readonly<Record<string, string>>;
    compactRefusals?: number;
};

type TurnEndOverrides = {
    answer?: string;
    turnId?: string;
    agentId?: string;
    reason?: 'answer' | 'aborted' | 'error';
};

/**
 * The summary breakdown the engine answers, measured against the compaction window.
 */
function breakdownOf(tokens: number, compactWindow: number): SessionContextBreakdown {
    return {
        categories: [],
        totalTokens: tokens,
        maxTokens: compactWindow,
        rawMaxTokens: compactWindow,
        autocompactSource: 'settings',
        percentage: Math.round((tokens / compactWindow) * 100),
        gridRows: [],
        model: 'claude-opus-5-5',
        memoryFiles: [],
        mcpTools: [],
        agents: [],
        isAutoCompactEnabled: true,
        apiUsage: null,
    }
}

/**
 * Stands the engine up beneath the plugin and records what the plugin asks of it.
 */
function world(on: On, options: WorldOptions = {}): World {
    const recorded: World = {
        clock: mock.clock(on, { now: 1_000_000 }),
        compactions: [],
        commands: [],
        prompts: [],
        pendingWrites: [],
        toasts: [],
    }

    mock.env(on, options.env ?? {})
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('tool.register', () => ({ value: { tool: TOOL } }))
    on('session.usage', (_, e) => {
        const tokens = options.tokens ?? 600_000
        const window = options.window ?? 1_000_000
        const compactWindow = options.compactWindow ?? window

        return {
            value: {
                startedAt: 0,
                context: {
                    tokens,
                    window,
                    percent: Math.round((tokens / window) * 100),
                    ...(e.breakdown === undefined ? {} : { breakdown: breakdownOf(tokens, compactWindow) }),
                },
                rateLimits: [],
            },
        }
    })
    on('agent.list', () => ({ value: (options.agents ?? []).map(agent) }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('state.set', { plugin: 'ac-checkpoint', key: 'pending' }, (_, e, next) => {
        recorded.pendingWrites.push(e.value)

        return next(e)
    })
    let refusals = options.compactRefusals ?? 0
    on('session.compact', (_, e) => {
        if (refusals > 0) {
            refusals--

            throw new Error('a turn is running')
        }

        recorded.compactions.push(e.instructions)

        return options.compact ?? { messages: [{ role: 'user', text: 'Summary of the work so far.', toolUses: [] }] }
    })
    on('command.run', (_, e) => {
        if (e.command === options.unknownCommand) {
            throw new Error(`unknown command /${e.command}`)
        }

        recorded.commands.push({ command: e.command, args: e.args })

        return { text: '' }
    })
    on('ui.toast', (_, e) => {
        recorded.toasts.push(e.text)

        return { value: undefined }
    })
    on('prompt.submit', (_, e) => {
        recorded.prompts.push({ text: e.text, asUser: e.origin.kind === 'plugin' && e.origin.asUser === true })

        return { text: e.text }
    })

    return recorded
}

function agent(taskStatus: AgentInfo['taskStatus'], index: number): AgentInfo {
    return {
        id: `agent-${index}`,
        description: 'background work',
        type: 'general-purpose',
        status: taskStatus === 'paused' ? 'idle' : taskStatus,
        kind: 'local_agent',
        taskStatus,
        label: 'background work',
        startTime: 0,
        cwd: '/',
        tokenCount: 0,
        tokenSamples: [],
        hasRow: false,
    }
}

async function start($: Engine): Promise<void> {
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

async function checkpoint($: Engine, resume: string, instructions = 'keep the plan path'): Promise<string> {
    const answered = await $.tool.run({ tool: TOOL, tool_use_id: 'toolu_1', resume, instructions })

    return answered.deny ?? String(answered.result)
}

function turnEnd(overrides: TurnEndOverrides = {}): TurnCompleteInput {
    const reason = overrides.reason ?? 'answer'

    return {
        answer: overrides.answer ?? 'Checkpoint reached.',
        durationMs: 10,
        isAborted: reason === 'aborted',
        turnId: overrides.turnId ?? 'turn-1',
        reason,
        ...(overrides.agentId === undefined ? {} : { agentId: overrides.agentId }),
    }
}

test('under the threshold the tool says no checkpoint is needed', async ($, on) => {
    const seen = world(on, { tokens: 120_000 })
    await start($)

    const text = await checkpoint($, '/ac:execute plan.md')

    expect(text.startsWith('No checkpoint needed:')).toBe(true)
    expect(text).toContain('120000')
    expect(text).toContain('continue in this turn')
    expect(seen.pendingWrites).toEqual([])
})

test('the default threshold is 500000 tokens on a 1M window', async ($, on) => {
    world(on, { tokens: 400_000 })
    await start($)

    const text = await checkpoint($, '/ac:execute plan.md')

    expect(text.startsWith('No checkpoint needed:')).toBe(true)
    expect(text).toContain('under 500000')
})

test('the threshold follows AC_CHECKPOINT_MIN_TOKENS', async ($, on) => {
    world(on, { tokens: 120_000, env: { AC_CHECKPOINT_MIN_TOKENS: '100000' } })
    await start($)

    expect((await checkpoint($, 'go on')).startsWith('Checkpoint scheduled:')).toBe(true)
})

test('a running or pending agent defers the checkpoint', async ($, on) => {
    const seen = world(on, { agents: ['running', 'completed', 'pending'] })
    await start($)

    const text = await checkpoint($, '/ac:execute plan.md')

    expect(text.startsWith('Checkpoint not now:')).toBe(true)
    expect(text).toContain('2')
    expect(text).toContain('call again at the next boundary')
    expect(seen.pendingWrites).toEqual([])
})

test('over the threshold with no agent running the checkpoint is scheduled', async ($, on) => {
    const seen = world(on, { agents: ['completed'] })
    await start($)

    const text = await checkpoint($, '/ac:execute plan.md', 'plan at plan.md, next step 4')

    expect(text.startsWith('Checkpoint scheduled:')).toBe(true)
    expect(text).toContain('/ac:execute plan.md')
    expect(seen.pendingWrites).toEqual([
        {
            resume: '/ac:execute plan.md',
            instructions: 'plan at plan.md, next step 4',
            at: 1_000_000,
        },
    ])
    expect(seen.compactions).toEqual([])
})

test('an empty resume is refused', async ($, on) => {
    const seen = world(on)
    await start($)

    const answered = await $.tool.run({ tool: TOOL, tool_use_id: 'toolu_1', resume: '  ', instructions: 'x' })

    expect(answered.deny).toBeDefined()
    expect(seen.pendingWrites).toEqual([])
})

test('an answered main turn compacts, then runs a slash command resume', async ($, on) => {
    const seen = world(on)
    await start($)
    await checkpoint($, '/x y z', 'keep the plan')

    await $.turn.complete(turnEnd())
    expect(seen.compactions).toEqual([])

    await seen.clock.settle()

    expect(seen.compactions).toEqual(['keep the plan'])
    expect(seen.commands).toEqual([{ command: 'x', args: 'y z' }])
    expect(seen.prompts).toEqual([])
    expect(seen.pendingWrites.at(-1)).toBeNull()
})

test('an answered main turn compacts, then submits a plain resume as the user', async ($, on) => {
    const seen = world(on)
    await start($)
    await checkpoint($, 'continue with step 4')

    await $.turn.complete(turnEnd())
    await seen.clock.settle()

    expect(seen.compactions).toEqual(['keep the plan path'])
    expect(seen.prompts).toEqual([{ text: 'continue with step 4', asUser: true }])
    expect(seen.commands).toEqual([])
})

test('an aborted turn drops the checkpoint without compacting', async ($, on) => {
    const seen = world(on)
    await start($)
    await checkpoint($, '/x y')

    await $.turn.complete(turnEnd({ reason: 'aborted' }))
    await seen.clock.settle()
    await $.turn.complete(turnEnd({ turnId: 'turn-2' }))
    await seen.clock.settle()

    expect(seen.pendingWrites.at(-1)).toBeNull()
    expect(seen.compactions).toEqual([])
    expect(seen.commands).toEqual([])
})

test('a stale checkpoint is dropped without compacting', async ($, on) => {
    const seen = world(on)
    await start($)
    await checkpoint($, '/x y')

    await seen.clock.advance(10 * 60 * 1000 + 1)
    await $.turn.complete(turnEnd())
    await seen.clock.settle()

    expect(seen.pendingWrites.at(-1)).toBeNull()
    expect(seen.compactions).toEqual([])
})

test('a subagent turn end leaves the checkpoint for the main loop', async ($, on) => {
    const seen = world(on)
    await start($)
    await checkpoint($, '/x y')

    await $.turn.complete(turnEnd({ agentId: 'agent-1' }))
    await seen.clock.settle()

    expect(seen.compactions).toEqual([])
    expect(seen.pendingWrites).toHaveLength(1)

    await $.turn.complete(turnEnd({ turnId: 'turn-2' }))
    await seen.clock.settle()

    expect(seen.compactions).toEqual(['keep the plan path'])
})

test('a vetoed compaction does not resume', async ($, on) => {
    const seen = world(on, { compact: { skip: 'a hook vetoed it' } })
    await start($)
    await checkpoint($, '/x y')

    await $.turn.complete(turnEnd())
    await seen.clock.settle()

    expect(seen.compactions).toEqual(['keep the plan path'])
    expect(seen.commands).toEqual([])
    expect(seen.prompts).toEqual([])
})

test('a compaction refused while the turn winds down is retried', async ($, on) => {
    const seen = world(on, { compactRefusals: 2 })
    await start($)
    await checkpoint($, '/x y')

    await $.turn.complete(turnEnd())
    await seen.clock.settle()
    expect(seen.commands).toEqual([])

    await seen.clock.advance(1000)

    expect(seen.compactions).toEqual(['keep the plan path'])
    expect(seen.commands).toEqual([{ command: 'x', args: 'y' }])
})

test('70 percent of a small window schedules under the token threshold', async ($, on) => {
    const seen = world(on, { tokens: 150_000, window: 200_000 })
    await start($)

    expect((await checkpoint($, '/x y')).startsWith('Checkpoint scheduled:')).toBe(true)
    expect(seen.pendingWrites).toHaveLength(1)
})

test('70 percent of a smaller compaction window schedules under the token threshold', async ($, on) => {
    const seen = world(on, { tokens: 380_000, window: 1_000_000, compactWindow: 500_000 })
    await start($)

    expect((await checkpoint($, '/x y')).startsWith('Checkpoint scheduled:')).toBe(true)
    expect(seen.pendingWrites).toHaveLength(1)
})

test('the percentage in the answer is of the compaction window', async ($, on) => {
    world(on, { tokens: 300_000, window: 1_000_000, compactWindow: 500_000 })
    await start($)

    const text = await checkpoint($, '/x y')

    expect(text.startsWith('No checkpoint needed:')).toBe(true)
    expect(text).toContain('60% of the 500000-token compaction window')
})

test('under both the token threshold and 70 percent no checkpoint is needed', async ($, on) => {
    world(on, { tokens: 120_000, window: 200_000 })
    await start($)

    expect((await checkpoint($, '/x y')).startsWith('No checkpoint needed:')).toBe(true)
})

test('a prompt from the person while the checkpoint settles cancels the resume', async ($, on) => {
    const seen = world(on, { compactRefusals: 1 })
    await start($)
    await checkpoint($, '/x y')

    await $.turn.complete(turnEnd())
    await seen.clock.settle()
    await $.prompt.submit({ text: 'wait, change of plan', wait: false, origin: { kind: 'composer' } })
    await seen.clock.advance(1000)

    expect(seen.compactions).toEqual([])
    expect(seen.commands).toEqual([])
    expect(seen.prompts).toEqual([{ text: 'wait, change of plan', asUser: false }])
    expect(seen.toasts).toHaveLength(1)
})

test('a rejected resume toasts once and never compacts again', async ($, on) => {
    const seen = world(on, { unknownCommand: 'nope' })
    await start($)
    await checkpoint($, '/nope y')

    await $.turn.complete(turnEnd())
    await seen.clock.settle()
    await seen.clock.advance(20 * 500)

    expect(seen.compactions).toEqual(['keep the plan path'])
    expect(seen.toasts).toHaveLength(1)
    expect(seen.toasts[0]).toContain('resume /nope y failed:')
})

test('the turn answer passes through unchanged', async ($, on) => {
    world(on)
    await start($)

    expect(await $.turn.complete(turnEnd({ answer: 'done' }))).toEqual({ text: 'done' })
})

/**
 * A checkpoint the model scheduled: what resumes the work after compaction, what the summary keeps, and when
 * it was scheduled, in `$.clock.now()` milliseconds.
 */
export type PendingCheckpoint = {
    resume: string;
    instructions: string;
    at: number;
};

declare module 'claude-code' {
    interface PluginState {
        'ac-checkpoint': {
            /**
             * The checkpoint waiting for the main loop's turn to end; `null` once it ran or was dropped.
             */
            pending: PendingCheckpoint | null;
        };
    }
}

import type { RawN8nWorkflow, RunResult } from '@malharlakdawala/flowproof-core';

export class RunnerError extends Error {
  constructor(message: string, cause?: unknown) {
    // Matches ConnectError: use the standard Error `cause` option rather than
    // shadowing it with an own property.
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'RunnerError';
  }
}

/** The n8n binary or environment could not be found or started. */
export class RunnerUnavailableError extends RunnerError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = 'RunnerUnavailableError';
  }
}

/** The workflow could not be started — usually because it was never compiled. */
export class NotStartableError extends RunnerError {
  constructor(message: string) {
    super(message);
    this.name = 'NotStartableError';
  }
}

/**
 * An environment that can load and execute workflows.
 *
 * Sessions exist to amortize environment setup across scenarios. Note this
 * amortizes *environment* startup, not *n8n* startup: `n8n execute` is a
 * one-shot CLI that boots the app, runs migrations, executes, and exits, at
 * roughly 2s of fixed overhead per call. A session avoids paying container or
 * database setup repeatedly, not that 2s.
 */
export interface Session {
  /** Import a compiled workflow. Returns the id to execute it by. */
  load(workflow: RawN8nWorkflow): Promise<string>;
  /** Execute a previously loaded workflow. */
  execute(workflowId: string): Promise<RunResult>;
  /** Tear down. Safe to call more than once. */
  dispose(): Promise<void>;
}

export interface Runner {
  start(): Promise<Session>;
}

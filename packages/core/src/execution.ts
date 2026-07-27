/**
 * Execution results (spec Phase 3, issues #11 and #13).
 *
 * These live in core rather than in the runner because coverage mapping is a
 * core concern (#13) and core cannot depend on the runner. The runner produces
 * a {@link RunResult}; core interprets it against the workflow's forks.
 *
 * Plain data throughout — no methods — so results stay serializable and can be
 * cached, committed as fixtures, or shipped to a reporter.
 */

/** A single n8n item as it appears in execution output. */
export interface RunItem {
  json: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * One node's execution.
 *
 * A node that ran but emitted nothing on an output has an empty array in that
 * slot. A node that never ran has no {@link NodeRun} at all — the distinction
 * is load-bearing for branch coverage, so don't collapse it.
 */
export interface NodeRun {
  nodeName: string;
  status: 'success' | 'error';
  /**
   * Items per main output slot. `null` where n8n itself emitted null, which it
   * distinguishes from an empty array.
   */
  outputs: Array<RunItem[] | null>;
  /** Total items across all slots. */
  itemCount: number;
  error?: { message: string };
}

export interface RunResult {
  status: 'success' | 'error';
  /**
   * n8n reports `finished: true` on success and omits the field on error, so
   * this is normalized to a real boolean.
   */
  finished: boolean;
  /** Execution mode n8n reported. `'cli'` on the `n8n execute` path. */
  mode?: string;
  /** Nodes that actually executed. Absence from this list means "never ran". */
  runs: NodeRun[];
  /**
   * Top-level failure summary.
   *
   * `nodeName` is resolved from per-node run data, not from n8n's
   * `resultData.error.node` — that field is absent entirely when a Code node
   * throws, which includes every error injected by the mock compiler.
   */
  error?: { nodeName?: string; message: string };
}

/** Look up one node's execution, or `undefined` if it never ran. */
export function getRun(result: RunResult, nodeName: string): NodeRun | undefined {
  return result.runs.find((r) => r.nodeName === nodeName);
}

/** Whether a node executed at all. */
export function didRun(result: RunResult, nodeName: string): boolean {
  return result.runs.some((r) => r.nodeName === nodeName);
}

/**
 * Whether a given output slot of a node emitted anything.
 *
 * This is the primitive branch coverage is built on: for IF and Switch nodes,
 * the taken branch is the slot with items.
 */
export function didEmit(result: RunResult, nodeName: string, outputIndex: number): boolean {
  const run = getRun(result, nodeName);
  if (!run) return false;
  const slot = run.outputs[outputIndex];
  return Array.isArray(slot) && slot.length > 0;
}

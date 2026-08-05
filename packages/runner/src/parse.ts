/**
 * Turning n8n's raw execution payload into a {@link RunResult}.
 *
 * Shape (verified against n8n 2.31.7, captures in `examples/traces/`):
 *
 *     {
 *       "status": "success" | "error",
 *       "finished": true,            // omitted entirely on error
 *       "mode": "cli",
 *       "data": {
 *         "resultData": {
 *           "runData": { "<node name>": [ { "data": { "main": [[items]] }, "error"?: … } ] },
 *           "error"?: { message, node?: { name, type } }
 *         }
 *       }
 *     }
 */
import type { RunResult, NodeRun, RunItem } from '@malharlakdawala/flowproof-core';
import { parseJsonBlock } from './extract.js';

interface RawTaskData {
  data?: { main?: Array<unknown[] | null> };
  error?: { message?: string };
  executionStatus?: string;
}

interface RawPayload {
  status?: string;
  finished?: boolean;
  mode?: string;
  data?: {
    resultData?: {
      runData?: Record<string, RawTaskData[]>;
      error?: { message?: string; node?: { name?: string } };
    };
  };
}

function toItems(slot: unknown[] | null | undefined): RunItem[] | null {
  if (slot === null || slot === undefined) return null;
  return slot as RunItem[];
}

function toNodeRun(nodeName: string, runs: RawTaskData[]): NodeRun {
  // n8n records one entry per execution of the node; loops produce several.
  // Merge them so `outputs` reflects everything the node emitted across the run
  // — otherwise a branch taken only on the second loop iteration reads as
  // uncovered.
  const outputs: Array<RunItem[] | null> = [];
  let failed = false;
  let error: { message: string } | undefined;

  for (const run of runs) {
    const main = run.data?.main ?? [];
    main.forEach((slot, i) => {
      const items = toItems(slot);
      if (items === null) {
        // Only record a null if nothing has claimed the slot yet; a real array
        // from another iteration is strictly more informative.
        if (outputs[i] === undefined) outputs[i] = null;
        return;
      }
      const existing = outputs[i];
      outputs[i] = existing ? [...existing, ...items] : [...items];
    });
    // Trust either signal: `error` carries the message, but `executionStatus`
    // is what n8n itself calls the run, and error-branch coverage (#13) keys off
    // the status — a failure recorded without a message must not read as
    // success. The message stays optional.
    if (run.executionStatus === 'error' || run.error?.message) failed = true;
    if (run.error?.message && !error) error = { message: run.error.message };
  }

  const itemCount = outputs.reduce((n, slot) => n + (slot?.length ?? 0), 0);
  return {
    nodeName,
    status: failed ? 'error' : 'success',
    outputs,
    itemCount,
    ...(error ? { error } : {}),
  };
}

/** Build a {@link RunResult} from n8n's already-parsed execution payload. */
export function toRunResult(payload: unknown): RunResult {
  const p = (payload ?? {}) as RawPayload;
  const resultData = p.data?.resultData ?? {};
  const runData = resultData.runData ?? {};

  const runs = Object.entries(runData).map(([name, entries]) =>
    toNodeRun(name, Array.isArray(entries) ? entries : []),
  );

  const status: RunResult['status'] = p.status === 'success' ? 'success' : 'error';

  let error: RunResult['error'];
  if (resultData.error) {
    // Attribute via runData, not resultData.error.node: that field is absent
    // when a Code node throws, and the mock compiler emits Code nodes, so every
    // injected $error fixture would otherwise be unattributable.
    const failing = runs.find((r) => r.status === 'error');
    error = {
      nodeName: failing?.nodeName ?? resultData.error.node?.name,
      message: resultData.error.message ?? 'Unknown execution error',
    };
  }

  return {
    status,
    // n8n omits `finished` on error rather than setting it false.
    finished: p.finished === true,
    mode: p.mode,
    runs,
    ...(error ? { error } : {}),
  };
}

/** Extract the JSON payload from raw `--rawOutput` stdout and parse it. */
export function parseRunOutput(stdout: string): RunResult {
  return toRunResult(parseJsonBlock(stdout));
}

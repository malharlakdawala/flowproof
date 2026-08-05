/**
 * The prepare → compile → execute pipeline, shared by `run` and `coverage`.
 *
 * Lifted verbatim out of `runRunCommand` when `coverage` needed the same six
 * steps; the exit codes are unchanged, because they are the CLI's published
 * contract (2 = usage/IO or no usable n8n, 3 = fixtures scaffolded, 1 = the run
 * itself failed).
 */
import { compileWorkflow, assertCompiled } from '@malharlakdawala/flowproof-mock';
import type { RunResult, WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { WorkflowSource } from '@malharlakdawala/flowproof-connect';
import { LocalRunner, RunnerError } from '@malharlakdawala/flowproof-runner';
import { prepare, reportCompileError, type CompileCommandArgs } from './commands/compile.js';

export interface ExecuteArgs extends CompileCommandArgs {
  n8n?: string;
}

export type ExecuteOutcome =
  | { ok: true; model: WorkflowModel; source: WorkflowSource; result: RunResult }
  | { ok: false; code: number };

/** Resolve the source, compile a safe artifact, and execute it once. */
export async function compileAndExecute(args: ExecuteArgs): Promise<ExecuteOutcome> {
  const prepared = await prepare(args);
  if (!prepared.ok) return { ok: false, code: prepared.code };
  const { model, source, fixtures } = prepared;

  let compiled;
  try {
    compiled = compileWorkflow(model, fixtures as never);
    assertCompiled(compiled.workflow);
  } catch (err) {
    return { ok: false, code: reportCompileError(err) };
  }

  const n8nPath = args.n8n ?? process.env.FLOWPROOF_N8N_PATH ?? 'n8n';
  if (!(await LocalRunner.isAvailable(n8nPath))) {
    process.stderr.write(
      `flowproof: no usable n8n at "${n8nPath}".\n` +
        '  Install one (npm i -g n8n), or point at an existing binary with\n' +
        '  --n8n <path> or FLOWPROOF_N8N_PATH.\n',
    );
    return { ok: false, code: 2 };
  }

  const session = await new LocalRunner({ n8nPath }).start();
  let result: RunResult;
  try {
    result = await session.execute(await session.load(compiled.workflow));
  } catch (err) {
    const message =
      err instanceof RunnerError ? err.message : ((err as Error).stack ?? String(err));
    process.stderr.write(`flowproof: ${message}\n`);
    return { ok: false, code: 1 };
  } finally {
    await session.dispose();
  }

  return { ok: true, model, source, result };
}

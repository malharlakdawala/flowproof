/**
 * The prepare → compile → execute pipeline, shared by `run` and `coverage`.
 *
 * Lifted verbatim out of `runRunCommand` when `coverage` needed the same six
 * steps; the exit codes are unchanged, because they are the CLI's published
 * contract (2 = usage/IO or no usable n8n, 3 = fixtures scaffolded, 1 = the run
 * itself failed).
 */
import { compileWorkflow, assertCompiled } from '@malharlakdawala/flowproof-mock';
import type { RawN8nWorkflow, RunResult, WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { WorkflowSource } from '@malharlakdawala/flowproof-connect';
import { LocalRunner, RunnerError } from '@malharlakdawala/flowproof-runner';
import {
  compileOptionsFor,
  generateScenarios,
  type UnsolvableBranch,
} from '@malharlakdawala/flowproof-scenarios';
import { prepare, reportCompileError, type CompileCommandArgs } from './commands/compile.js';

export interface ExecuteArgs extends CompileCommandArgs {
  n8n?: string;
}

export type ExecuteOutcome =
  | { ok: true; model: WorkflowModel; source: WorkflowSource; result: RunResult }
  | { ok: false; code: number };

/** One executed scenario, named so a scorecard can attribute coverage to it. */
export interface NamedRun {
  name: string;
  result: RunResult;
}

export type ScenariosOutcome =
  | {
      ok: true;
      model: WorkflowModel;
      source: WorkflowSource;
      runs: NamedRun[];
      unsolvable: readonly UnsolvableBranch[];
    }
  | { ok: false; code: number };

/** Resolve the n8n binary, reporting the usual guidance if there isn't one. */
async function resolveN8n(args: ExecuteArgs): Promise<string | undefined> {
  const n8nPath = args.n8n ?? process.env.FLOWPROOF_N8N_PATH ?? 'n8n';
  if (await LocalRunner.isAvailable(n8nPath)) return n8nPath;
  process.stderr.write(
    `flowproof: no usable n8n at "${n8nPath}".\n` +
      '  Install one (npm i -g n8n), or point at an existing binary with\n' +
      '  --n8n <path> or FLOWPROOF_N8N_PATH.\n',
  );
  return undefined;
}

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

  const n8nPath = await resolveN8n(args);
  if (n8nPath === undefined) return { ok: false, code: 2 };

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

/**
 * Generate a scenario suite, then execute all of it in one n8n session.
 *
 * This is what makes a coverage number mean anything. Executing the workflow
 * once only ever exercises whichever branch the default input happens to take,
 * so `coverage` used to report a handful of percent on a workflow whose branches
 * were mostly solvable — the generator had already worked out the inputs and
 * nothing ran them.
 *
 * One session for the whole suite, deliberately. Every `n8n execute` pays a
 * fixed process boot, so a per-scenario session would make the suite cost grow
 * by seconds per branch; `Session.load` was given a batching shape for exactly
 * this (#11). Every scenario is compiled *before* the session starts, so a
 * compile error fails fast instead of after booting n8n.
 *
 * The user's fixture file is the baseline the generator builds on: it supplies
 * payloads for impure nodes that the solver has no business inventing, while the
 * solver overrides only the fields a branch actually requires.
 */
export async function compileAndExecuteScenarios(args: ExecuteArgs): Promise<ScenariosOutcome> {
  const prepared = await prepare(args);
  if (!prepared.ok) return { ok: false, code: prepared.code };
  const { model, source, fixtures } = prepared;

  let generated;
  try {
    generated = generateScenarios(model, { fixtures: fixtures as never });
  } catch (err) {
    // A solver crash must not sink the command, but it must not be silent
    // either: without a suite the scorecard would quietly describe a single
    // default run as though it were full coverage.
    process.stderr.write(
      `flowproof: could not generate scenarios (${(err as Error).message}).\n` +
        '  Falling back to a single default run; coverage will understate.\n',
    );
    const single = await compileAndExecute(args);
    if (!single.ok) return single;
    return {
      ok: true,
      model: single.model,
      source: single.source,
      runs: [{ name: 'default-run', result: single.result }],
      unsolvable: [],
    };
  }

  const compiled: { name: string; workflow: RawN8nWorkflow }[] = [];
  try {
    for (const scenario of generated.scenarios) {
      const { workflow } = compileWorkflow(
        model,
        scenario.fixtures,
        compileOptionsFor(scenario, model.name),
      );
      assertCompiled(workflow);
      compiled.push({ name: scenario.name, workflow });
    }
  } catch (err) {
    return { ok: false, code: reportCompileError(err) };
  }

  const n8nPath = await resolveN8n(args);
  if (n8nPath === undefined) return { ok: false, code: 2 };

  const plural = compiled.length === 1 ? 'scenario' : 'scenarios';
  process.stderr.write(`flowproof: executing ${compiled.length} ${plural}…\n`);

  const session = await new LocalRunner({ n8nPath }).start();
  const runs: NamedRun[] = [];
  try {
    for (const { name, workflow } of compiled) {
      const id = await session.load(workflow);
      runs.push({ name, result: await session.execute(id) });
    }
  } catch (err) {
    const message =
      err instanceof RunnerError ? err.message : ((err as Error).stack ?? String(err));
    process.stderr.write(`flowproof: ${message}\n`);
    return { ok: false, code: 1 };
  } finally {
    await session.dispose();
  }

  return { ok: true, model, source, runs, unsolvable: generated.unsolvable };
}

/** `flowproof run <source>` — compile, execute, and report what was exercised. */
import { compileWorkflow, assertCompiled } from '@malharlakdawala/flowproof-mock';
import {
  didRun,
  isAnnotationNode,
  type RunResult,
  type WorkflowModel,
} from '@malharlakdawala/flowproof-core';
import { LocalRunner, RunnerError } from '@malharlakdawala/flowproof-runner';
import { prepare, reportCompileError, type CompileCommandArgs } from './compile.js';

export interface RunCommandArgs extends CompileCommandArgs {
  n8n?: string;
  json?: boolean;
  color?: boolean;
}

const c = (on: boolean) => ({
  bold: (s: string) => (on ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (on ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s: string) => (on ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (on ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (on ? `\x1b[31m${s}\x1b[0m` : s),
});

/**
 * Nodes that exist in the workflow but never executed.
 *
 * Not a coverage scorecard — that needs fork mapping (#13, #15). It is the
 * honest subset available today, and it is already the most useful thing a
 * single run can tell you.
 */
function neverRan(model: WorkflowModel, result: RunResult): string[] {
  return model.nodes
    .filter((n) => !n.disabled && !isAnnotationNode(n.type) && !didRun(result, n.name))
    .map((n) => n.name);
}

function renderText(model: WorkflowModel, result: RunResult, color: boolean): string {
  const s = c(color);
  const lines: string[] = [];

  const status = result.status === 'success' ? s.green('success') : s.red('failed');
  lines.push(`${s.bold(model.name)} — ${status}`);
  if (result.error) {
    lines.push(`  ${s.red('error')} ${result.error.nodeName ?? '?'}: ${result.error.message}`);
  }
  lines.push('');

  for (const run of result.runs) {
    const slots = run.outputs.map((slot, i) => `[${i}]:${(slot ?? []).length}`).join(' ');
    const mark = run.status === 'error' ? s.red('✗') : s.green('✓');
    lines.push(`  ${mark} ${run.nodeName.padEnd(24)} ${slots.padEnd(16)} ${run.itemCount} item(s)`);
  }

  const missed = neverRan(model, result);
  lines.push('');
  if (missed.length === 0) {
    lines.push(s.green('  every node executed on this path'));
  } else {
    lines.push(s.bold('  Never executed on this path'));
    for (const name of missed) lines.push(`    ${s.yellow(name)}`);
    lines.push(s.dim('    Vary the fixtures to reach these; scenario generation is issue #14.'));
  }

  return lines.join('\n');
}

export async function runRunCommand(args: RunCommandArgs): Promise<number> {
  const prepared = await prepare(args);
  if (!prepared.ok) return prepared.code;
  const { model, fixtures } = prepared;

  let compiled;
  try {
    compiled = compileWorkflow(model, fixtures as never);
    assertCompiled(compiled.workflow);
  } catch (err) {
    return reportCompileError(err);
  }

  const n8nPath = args.n8n ?? process.env.FLOWPROOF_N8N_PATH ?? 'n8n';
  if (!(await LocalRunner.isAvailable(n8nPath))) {
    process.stderr.write(
      `flowproof: no usable n8n at "${n8nPath}".\n` +
        '  Install one (npm i -g n8n), or point at an existing binary with\n' +
        '  --n8n <path> or FLOWPROOF_N8N_PATH.\n',
    );
    return 2;
  }

  const session = await new LocalRunner({ n8nPath }).start();
  let result: RunResult;
  try {
    result = await session.execute(await session.load(compiled.workflow));
  } catch (err) {
    const message =
      err instanceof RunnerError ? err.message : ((err as Error).stack ?? String(err));
    process.stderr.write(`flowproof: ${message}\n`);
    return 1;
  } finally {
    await session.dispose();
  }

  if (args.json) {
    process.stdout.write(
      JSON.stringify({ ...result, neverRan: neverRan(model, result) }, null, 2) + '\n',
    );
  } else {
    process.stdout.write(renderText(model, result, args.color ?? false) + '\n');
  }

  return result.status === 'success' ? 0 : 1;
}

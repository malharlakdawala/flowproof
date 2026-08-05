/** `flowproof run <source>` — compile, execute, and report what was exercised. */
import {
  didRun,
  isAnnotationNode,
  type RunResult,
  type WorkflowModel,
} from '@malharlakdawala/flowproof-core';
import { compileAndExecute, type ExecuteArgs } from '../execute.js';

export interface RunCommandArgs extends ExecuteArgs {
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
  const executed = await compileAndExecute(args);
  if (!executed.ok) return executed.code;
  const { model, result } = executed;

  if (args.json) {
    process.stdout.write(
      JSON.stringify({ ...result, neverRan: neverRan(model, result) }, null, 2) + '\n',
    );
  } else {
    process.stdout.write(renderText(model, result, args.color ?? false) + '\n');
  }

  return result.status === 'success' ? 0 : 1;
}

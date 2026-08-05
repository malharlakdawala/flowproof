/** `flowproof coverage <source>` — execute, then score the branches (issue #15). */
import { writeFile } from 'node:fs/promises';
import {
  buildScorecard,
  formatScorecard,
  type ScorecardFormat,
  type UnsolvableBranch,
} from '@malharlakdawala/flowproof-assert';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import { generateScenarios } from '@malharlakdawala/flowproof-scenarios';
import { loadConfig } from '../config.js';
import { describeSource } from '../source.js';
import { compileAndExecute, type ExecuteArgs } from '../execute.js';

export interface CoverageCommandArgs extends ExecuteArgs {
  format: ScorecardFormat;
  color?: boolean;
  out?: string;
  /** `--threshold <0-100>`; overrides `config.coverage.branches`. */
  threshold?: number;
}

/**
 * Why a branch cannot be covered, from the scenario generator (#14).
 *
 * The solver is pure — no clock, no network, no execution — so asking it for
 * reasons costs nothing and turns "uncovered" into a next action. It is best
 * effort: a generator failure must not sink a scorecard that is otherwise
 * complete, so this degrades to no reasons at all.
 */
function unsolvableReasons(model: WorkflowModel): readonly UnsolvableBranch[] {
  try {
    return generateScenarios(model).unsolvable;
  } catch {
    return [];
  }
}

/**
 * Returns a process exit code: 0 = gates passed · 1 = below threshold,
 * unreachable branches, or the run itself failed · 2 = usage/IO error ·
 * 3 = fixtures template written, fill it in.
 */
export async function runCoverageCommand(args: CoverageCommandArgs): Promise<number> {
  let config;
  try {
    config = await loadConfig(args.config);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return 2;
  }

  // `--out` means two different things. For `compile` it is the compiled
  // artifact's path, which is what `fixturePaths` derives the fixtures template
  // from; for `coverage` and `lint` it is "write the report here instead of
  // stdout". Passing it straight through made `coverage wf.json --out card.json`
  // scaffold `card.fixtures.json` and tell the user to fill that in — a file a
  // later `flowproof run` would never look at. The report path stops here.
  const { out: _reportPath, ...executeArgs } = args;
  const executed = await compileAndExecute(executeArgs);
  if (!executed.ok) return executed.code;
  const { model, source, result } = executed;

  const card = buildScorecard(model, [result], {
    source: describeSource(source),
    coverage: {
      ...config.coverage,
      ...(args.threshold === undefined ? {} : { branches: args.threshold }),
    },
    unsolvable: unsolvableReasons(model),
  });

  const output = formatScorecard(card, args.format, args.color ?? false);
  if (args.out) {
    await writeFile(args.out, output, 'utf8');
    process.stderr.write(
      `flowproof: wrote ${args.format} scorecard to ${args.out} ` +
        `(${card.branchCounts.covered}/${card.branchCounts.coverable} branches, ${card.branchCounts.percent}%)\n`,
    );
  } else {
    process.stdout.write(output + '\n');
  }

  // A failed execution is reported separately from the coverage gate — the card
  // deliberately scores only coverage — but either one fails the command, so a
  // broken run can never masquerade as a clean scorecard.
  if (result.status !== 'success') {
    process.stderr.write(
      'flowproof: the execution failed, so this scorecard reflects a partial run.\n',
    );
    return 1;
  }
  return card.passed ? 0 : 1;
}

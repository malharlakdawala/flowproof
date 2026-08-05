/** `flowproof coverage <source>` — execute, then score the branches (issue #15). */
import { writeFile } from 'node:fs/promises';
import {
  buildScorecard,
  formatScorecard,
  type ScorecardFormat,
} from '@malharlakdawala/flowproof-assert';
import { loadConfig } from '../config.js';
import { describeSource } from '../source.js';
import { compileAndExecuteScenarios, type ExecuteArgs } from '../execute.js';

export interface CoverageCommandArgs extends ExecuteArgs {
  format: ScorecardFormat;
  color?: boolean;
  out?: string;
  /** `--threshold <0-100>`; overrides `config.coverage.branches`. */
  threshold?: number;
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
  const executed = await compileAndExecuteScenarios(executeArgs);
  if (!executed.ok) return executed.code;
  const { model, source, runs, unsolvable } = executed;

  const card = buildScorecard(model, runs, {
    source: describeSource(source),
    coverage: {
      ...config.coverage,
      ...(args.threshold === undefined ? {} : { branches: args.threshold }),
    },
    unsolvable,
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
  // broken run can never masquerade as a clean scorecard. With a suite, one bad
  // scenario is enough: the branches it was meant to cover went unexercised, so
  // any percentage computed over the rest understates nothing but overstates the
  // confidence in it.
  const failed = runs.filter((r) => r.result.status !== 'success');
  if (failed.length > 0) {
    const which = failed.map((r) => r.name).join(', ');
    process.stderr.write(
      `flowproof: ${failed.length} of ${runs.length} scenarios failed (${which}), ` +
        'so this scorecard reflects a partial run.\n',
    );
    return 1;
  }
  return card.passed ? 0 : 1;
}

/**
 * The coverage gate: counts in, verdict out.
 *
 * Deliberately a pure function of {@link CoverageCounts} — no model, no
 * `RunResult`, no rendering. That keeps the gate unit-testable on its own, and
 * lets the Phase-4 report package re-evaluate a persisted scorecard against a
 * different threshold without re-running anything.
 */
import type {
  CoverageConfig,
  CoverageCounts,
  NodeCounts,
  ResolvedThreshold,
  ThresholdFailure,
} from './types.js';

/**
 * Defaults. `branches: 100` is the issue's requested stance — "any uncovered
 * branch fails" — and it is only defensible because branches a trace cannot
 * decide are `excluded` rather than counted as misses (see `isObservable`). If
 * those ever move back into the denominator, this default has to move with them.
 */
export const DEFAULT_COVERAGE_CONFIG: Readonly<Required<Omit<CoverageConfig, 'nodes'>>> =
  Object.freeze({
    branches: 100,
    unreachable: 'error',
    exclude: [],
  });

export function resolveThreshold(config?: CoverageConfig): ResolvedThreshold {
  return {
    branches: config?.branches ?? DEFAULT_COVERAGE_CONFIG.branches,
    // Node coverage is ungated unless asked for: a single scenario legitimately
    // leaves half a branching workflow's nodes untouched.
    ...(config?.nodes === undefined ? {} : { nodes: config.nodes }),
    unreachable: config?.unreachable ?? DEFAULT_COVERAGE_CONFIG.unreachable,
    exclude: config?.exclude ?? [...DEFAULT_COVERAGE_CONFIG.exclude],
  };
}

/**
 * Exact integer comparison, never the rounded display `percent`.
 *
 * `999/1000` is 99.9% and displays as `99.9`, but a naive `Math.round(…, 1)`
 * pipeline can round 99.96 to `100.0` and sail through a 100 gate. Comparing
 * `part * 100 >= min * whole` cannot. An empty denominator passes: a workflow
 * with no branches is fully covered, not divided by zero.
 */
export function meetsPercent(part: number, whole: number, minPercent: number): boolean {
  if (whole === 0) return true;
  return part * 100 >= minPercent * whole;
}

/** Evaluate every gate. `passed` is false iff some failure has severity `'error'`. */
export function evaluateThreshold(
  branchCounts: CoverageCounts,
  nodeCounts: NodeCounts,
  threshold: ResolvedThreshold,
): { passed: boolean; failures: ThresholdFailure[] } {
  const failures: ThresholdFailure[] = [];

  if (!meetsPercent(branchCounts.covered, branchCounts.coverable, threshold.branches)) {
    failures.push({
      gate: 'branches',
      severity: 'error',
      message:
        `branch coverage ${branchCounts.percent}% is below the ${threshold.branches}% ` +
        `threshold (${branchCounts.covered}/${branchCounts.coverable} covered)`,
      hint: 'Add scenarios for the branches listed above, or lower coverage.branches in flowproof.config.json.',
      actual: branchCounts.percent,
      expected: threshold.branches,
    });
  }

  if (
    threshold.nodes !== undefined &&
    !meetsPercent(nodeCounts.ran, nodeCounts.total, threshold.nodes)
  ) {
    failures.push({
      gate: 'nodes',
      severity: 'error',
      message:
        `node coverage ${nodeCounts.percent}% is below the ${threshold.nodes}% threshold ` +
        `(${nodeCounts.ran}/${nodeCounts.total} executed)`,
      hint: 'Vary the fixtures so the remaining nodes are reached, or lower coverage.nodes.',
      actual: nodeCounts.percent,
      expected: threshold.nodes,
    });
  }

  if (branchCounts.unreachable > 0 && threshold.unreachable !== 'off') {
    const n = branchCounts.unreachable;
    failures.push({
      gate: 'unreachable',
      severity: threshold.unreachable,
      message: `${n} branch${n === 1 ? '' : 'es'} cannot be reached from any trigger`,
      hint: 'Wire the fork up on the canvas, or delete it. No test can cover this.',
    });
  }

  return { passed: !failures.some((f) => f.severity === 'error'), failures };
}

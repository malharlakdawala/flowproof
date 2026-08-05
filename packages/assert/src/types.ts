/**
 * The coverage scorecard's data model (spec Phase 3, issue #15).
 *
 * Plain serializable data only — no functions, no rendering, nothing imported
 * beyond a handful of type aliases from core. That is the architectural
 * requirement the issue puts on this package: the Phase-4 report package
 * (JUnit, HTML) has to be able to consume a {@link Scorecard} as-is, so a card
 * must survive `JSON.parse(JSON.stringify(card))` with nothing lost and nothing
 * about terminals baked in.
 *
 * The names here are `…Score` rather than `…Coverage` to stay out of core's way:
 * core already exports a `BranchCoverage`, which is a *per-run verdict* for one
 * branch. A {@link BranchScore} is the aggregate across every scenario, plus why
 * it looks the way it does. Both types are in scope at once inside this package,
 * so they cannot share a name.
 */
import type { BranchKey, CoverageEvidence, ForkKind } from '@malharlakdawala/flowproof-core';

/**
 * The four verdicts, and the distinction the whole feature exists for.
 *
 * - `covered`     — at least one scenario exercised it.
 * - `uncovered`   — nothing exercised it. A **test gap**: write a scenario.
 * - `unreachable` — nothing *can* exercise it, because no path from a trigger
 *                   reaches the fork node. A **bug in the workflow**, and not
 *                   the user's failure to test. Kept out of the coverage
 *                   denominator and failed under its own gate, so fixing tests
 *                   can still reach 100%.
 * - `excluded`    — deliberately out of the denominator: either an execution
 *                   trace provably cannot decide it, or config said so.
 */
export type CoverageStatus = 'covered' | 'uncovered' | 'unreachable' | 'excluded';

export type CoverageReasonCode =
  /** → `uncovered`: no scenario took it, and nothing else is known. */
  | 'not-exercised'
  /**
   * → `uncovered`: the scenario generator (#14) could not construct an input
   * for it. `CoverageReason.generatorCode` carries its own finer code.
   */
  | 'unsolvable'
  /** → `unreachable`: no path from a declared trigger reaches the fork node. */
  | 'no-path-from-trigger'
  /** → `excluded`: no execution trace can decide it, whatever the input. */
  | 'not-observable'
  /** → `excluded`: `coverage.exclude` named the branch or its fork node. */
  | 'excluded-by-config';

/** Which layer decided. `'generator'` means the reason came from #14. */
export type ReasonSource = 'static' | 'generator' | 'config';

/** Same message/hint vocabulary as lint's `RuleFinding`, for consistency. */
export interface CoverageReason {
  code: CoverageReasonCode;
  /** One line, lower case, no trailing period. */
  message: string;
  /** The next action the user should take. */
  hint?: string;
  source: ReasonSource;
  /**
   * The generator's own code, verbatim, when `source` is `'generator'` — e.g.
   * `'ambiguous-producer'`, `'cardinality-uncontrollable'`. Kept opaque rather
   * than re-coded into this file's vocabulary: #14 owns that list and grows it,
   * and a lossy translation would strip the very detail that makes the reason
   * actionable.
   */
  generatorCode?: string;
}

/**
 * What the scenario generator reports for a branch it cannot construct an input
 * for. A structural subset of `@malharlakdawala/flowproof-scenarios`'s own
 * `UnsolvableBranch`, so `generateScenarios(model).unsolvable` can be handed
 * straight to `buildScorecard` with no adapter — and so this package does not
 * have to depend on that one.
 *
 * `buildScorecard` stamps `source: 'generator'` onto these, exactly as
 * `lintWorkflow` stamps `ruleId`/`severity` onto a bare `RuleFinding`.
 */
export interface UnsolvableBranch {
  /** `"<fork node name>::<branch id>"`, as core's `branchKey` builds it. */
  target: BranchKey;
  /** The generator's stable category, e.g. `'unsupported-operator'`. */
  code: string;
  /** Short lowercase phrase, no trailing period. */
  reason: string;
  /** What the user can do instead. */
  hint?: string;
}

/** One branch of one fork, aggregated over every scenario in the card. */
export interface BranchScore {
  key: BranchKey;
  nodeName: string;
  forkKind: ForkKind;
  branchId: string;
  /** Core's human label: "true", "case 0", "onError", "zero items". */
  label: string;
  outputIndex?: number;
  /** `ConditionSpec.description`, when core could derive one. */
  condition?: string;
  status: CoverageStatus;
  /** Scenario names that exercised it. Empty unless status is `'covered'`. */
  coveredBy: string[];
  /** Absent iff status is `'covered'`. */
  reason?: CoverageReason;
  /**
   * How well founded the run data is, at its strongest across scenarios: an
   * IF output slot is `'observed'`, a loop's item count only `'inferred'`.
   * Absent when there were no scenarios, or when a caller supplied its own
   * branch mapper (which reports set membership and nothing else).
   */
  evidence?: CoverageEvidence;
  /**
   * Core's one-phrase account of the run data — `"output 1 emitted nothing"`,
   * `"3 items in, 1 kept"`. Evidence for the verdict, not a reason for it.
   */
  detail?: string;
  /**
   * The branch fires into nothing — no main edge leaves this output slot.
   * `undefined` for branches with no `outputIndex`, because error routing uses
   * a different output numbering and a wrong claim here would be worse than
   * silence.
   */
  deadEnd?: boolean;
}

export interface CoverageCounts {
  total: number;
  covered: number;
  uncovered: number;
  unreachable: number;
  excluded: number;
  /** `total - unreachable - excluded`: what a test suite could actually hit. */
  coverable: number;
  /**
   * `covered / coverable` as a percentage, 1dp; 100 when coverable is 0.
   * Display only — threshold gates compare exact counts.
   */
  percent: number;
}

/**
 * One fork, keyed by (nodeName, kind). A single node can own two forks — an IF
 * with `onError: 'continueErrorOutput'` yields both an `'if'` and an `'error'`
 * fork — so grouping by node name alone would merge them.
 */
export interface ForkScore {
  nodeName: string;
  kind: ForkKind;
  branches: BranchScore[];
  counts: CoverageCounts;
}

export interface NodeScore {
  nodeName: string;
  ran: boolean;
  /** Scenario names in which it executed. */
  ranIn: string[];
}

export interface ScenarioOutcome {
  name: string;
  status: 'success' | 'error';
  /** Top-level failure message when the run errored. */
  error?: string;
  /** Branch keys this scenario covered on its own. */
  covered: BranchKey[];
}

/** Mirrors lint's `Severity` without making assert depend on lint. */
export type UnreachablePolicy = 'error' | 'warn' | 'off';

/** The `coverage` block of flowproof.config.json. */
export interface CoverageConfig {
  /**
   * Minimum percent of *coverable* branches. Default 100 — "any uncovered
   * branch fails", the same stance lint takes on an error finding.
   */
  branches?: number;
  /** Minimum percent of runnable nodes that must execute. Default: ungated. */
  nodes?: number;
  /** Default `'error'` — an unreachable branch is a workflow bug. */
  unreachable?: UnreachablePolicy;
  /** Branch keys, or bare fork node names, to drop from the denominator. */
  exclude?: string[];
}

export interface ResolvedThreshold {
  branches: number;
  nodes?: number;
  unreachable: UnreachablePolicy;
  exclude: string[];
}

export interface ThresholdFailure {
  gate: 'branches' | 'nodes' | 'unreachable';
  severity: 'error' | 'warn';
  message: string;
  hint?: string;
  /** Percentage gates only. */
  actual?: number;
  expected?: number;
}

export interface NodeCounts {
  total: number;
  ran: number;
  percent: number;
}

export interface Scorecard {
  /** Shape version; bump on any breaking change so persisted cards can migrate. */
  version: 1;
  workflowName: string;
  /** `describeSource()` output, as `LintReport.source`. */
  source?: string;
  /** ISO timestamp. Never rendered by the terminal reporter. */
  generatedAt: string;
  scenarios: ScenarioOutcome[];
  /** Canonical branch data, grouped. Use `allBranches()` for a flat view. */
  forks: ForkScore[];
  nodes: NodeScore[];
  branchCounts: CoverageCounts;
  nodeCounts: NodeCounts;
  threshold: ResolvedThreshold;
  /**
   * False when any gate failed at severity `'error'`. Scoped to coverage gates
   * only: whether a scenario itself errored lives in {@link Scorecard.scenarios},
   * so a reporter can present "coverage gate" and "run outcome" independently.
   */
  passed: boolean;
  failures: ThresholdFailure[];
  /**
   * `'skipped-no-trigger'` means the workflow declares no trigger-typed node,
   * so reachability was not computed and nothing is reported `unreachable` —
   * see core's `reachabilityFromTriggers`.
   */
  analysis: { reachability: 'analyzed' | 'skipped-no-trigger' };
}

/**
 * Scorecard construction (spec Phase 3, issue #15).
 *
 * Takes the forks core discovered, the branch verdicts core mapped out of each
 * execution trace (#13), and the refusals the scenario generator produced (#14),
 * and folds them into one {@link Scorecard} — the "X of Y branches covered"
 * artifact, plus, for every branch that is not covered, why.
 *
 * The classification order in {@link statusFor} is the whole design, so it is
 * worth stating plainly:
 *
 *  1. **Observed coverage beats everything.** If a run took the branch, no
 *     static analysis gets to contradict it. This is the guard that keeps a
 *     false `unreachable` — the worst output this feature can produce, since it
 *     tells the user their workflow is broken when it is not — out of the card.
 *  2. **Config wins over our own judgement.** An explicitly excluded branch
 *     reads as `excluded-by-config`, not as whatever we would have said.
 *  3. **Root cause before symptom.** A structurally unreachable branch is
 *     reported as unreachable, not as "the solver could not build an input for
 *     it": the unwired fork is the actionable fact, the solver's failure is
 *     downstream of it.
 *
 * `unreachable` branches leave the coverage denominator entirely and fail their
 * own gate instead, so a user who fixes their tests can still reach 100% while a
 * genuine workflow bug still fails the build.
 */
import {
  branchCoverage,
  branchKey,
  didRun,
  isAnnotationNode,
  reachabilityFromTriggers,
  type Branch,
  type BranchKey,
  type CoverageEvidence,
  type Fork,
  type RunResult,
  type WorkflowModel,
} from '@malharlakdawala/flowproof-core';
import { evaluateThreshold, resolveThreshold } from './threshold.js';
import type {
  BranchScore,
  CoverageConfig,
  CoverageCounts,
  CoverageReason,
  CoverageStatus,
  ForkScore,
  NodeCounts,
  NodeScore,
  ScenarioOutcome,
  Scorecard,
  UnsolvableBranch,
} from './types.js';

/** A named run. Names appear in `coveredBy`, so they should be stable. */
export interface ScenarioRun {
  name: string;
  result: RunResult;
}

export interface BuildScorecardOptions {
  source?: string;
  coverage?: CoverageConfig;
  /**
   * From #14's `generateScenarios(model).unsolvable`. Consulted only for
   * branches that stayed uncovered — a reason for a branch a run actually took
   * would be noise at best and wrong at worst.
   */
  unsolvable?: readonly UnsolvableBranch[];
  /** Injectable clock so tests can pin `generatedAt`. Defaults to `new Date()`. */
  now?: Date;
  /**
   * Override the branch mapper. Defaults to core's `branchCoverage` (#13).
   * A caller supplying its own mapper gets set membership and nothing else —
   * `evidence` and `detail` stay absent, because only core's mapper knows
   * whether a verdict was observed or inferred.
   */
  mapCovered?: (model: WorkflowModel, result: RunResult) => ReadonlySet<BranchKey>;
}

/** How well founded a verdict is, for picking the best one across scenarios. */
const EVIDENCE_RANK: Record<CoverageEvidence, number> = {
  observed: 2,
  inferred: 1,
  unobservable: 0,
};

/** What one branch looked like across every scenario. */
interface Aggregate {
  coveredBy: string[];
  evidence?: CoverageEvidence;
  detail?: string;
  /** Whether `evidence`/`detail` came from a run that took the branch. */
  fromCovering?: boolean;
}

/**
 * Whether run data can decide this branch at all.
 *
 * Not the same question as "did a run decide it": this is static, so a branch
 * nothing reached still counts as a genuine miss rather than quietly leaving the
 * denominator. Only one branch kind is provably undecidable — a loop's
 * `zero-items`, because an empty item set never reaches the loop and n8n records
 * no run to read (core's `loopVerdict` and #14 independently reach the same
 * conclusion). Everything else is either observed from an output slot or
 * inferred from item arithmetic by #13.
 *
 * Error branches carry no `outputIndex` but *are* observable, via
 * `NodeRun.status`; excluding them would throw away the entire error-path
 * coverage story. Relax this predicate only in step with the denominator.
 */
export function isObservable(fork: Fork, branch: Branch): boolean {
  if (fork.kind === 'error') return true;
  if (fork.kind === 'loop') return branch.id !== 'zero-items';
  if (fork.kind === 'filter') return true;
  return branch.outputIndex !== undefined;
}

/** Flat, fork-order view of every branch. */
export function allBranches(card: Scorecard): BranchScore[] {
  return card.forks.flatMap((f) => f.branches);
}

/** Branches that nothing can reach — workflow bugs, not test gaps. */
export function unreachableBranches(card: Scorecard): BranchScore[] {
  return allBranches(card).filter((b) => b.status === 'unreachable');
}

/**
 * Build the scorecard.
 *
 * Bare `RunResult`s are accepted and auto-named `scenario-1…n`; anything with a
 * `result` property is taken as an already-named {@link ScenarioRun}.
 */
export function buildScorecard(
  model: WorkflowModel,
  results: readonly (RunResult | ScenarioRun)[],
  options: BuildScorecardOptions = {},
): Scorecard {
  const runs: ScenarioRun[] = results.map((r, i) =>
    'result' in r ? r : { name: `scenario-${i + 1}`, result: r },
  );
  const threshold = resolveThreshold(options.coverage);
  const reachability = reachabilityFromTriggers(model);
  const unsolvable = new Map((options.unsolvable ?? []).map((u) => [u.target, u]));

  const aggregate = new Map<BranchKey, Aggregate>();
  const scenarios: ScenarioOutcome[] = [];

  for (const { name, result } of runs) {
    const covered = collect(model, result, options.mapCovered, aggregate, name);
    scenarios.push({
      name,
      status: result.status,
      ...(result.error === undefined ? {} : { error: result.error.message }),
      covered,
    });
  }

  const forks: ForkScore[] = model.forks.map((fork) => {
    const branches = fork.branches.map((branch) => {
      const key = branchKey(fork.nodeName, branch.id);
      return scoreBranch(model, fork, branch, {
        key,
        aggregate: aggregate.get(key),
        exclude: threshold.exclude,
        unsolvable: unsolvable.get(key),
        reachable: reachability.analyzable ? reachability.reachable : undefined,
      });
    });
    return { nodeName: fork.nodeName, kind: fork.kind, branches, counts: countBranches(branches) };
  });

  const branchCounts = countBranches(forks.flatMap((f) => f.branches));
  const nodes = scoreNodes(model, runs);
  const nodeCounts = countNodes(nodes);
  const { passed, failures } = evaluateThreshold(branchCounts, nodeCounts, threshold);

  return {
    version: 1,
    workflowName: model.name,
    ...(options.source === undefined ? {} : { source: options.source }),
    generatedAt: (options.now ?? new Date()).toISOString(),
    scenarios,
    forks,
    nodes,
    branchCounts,
    nodeCounts,
    threshold,
    passed,
    failures,
    analysis: {
      reachability: reachability.analyzable ? 'analyzed' : 'skipped-no-trigger',
    },
  };
}

// ---------------------------------------------------------------------------
// Per-scenario aggregation
// ---------------------------------------------------------------------------

/**
 * Fold one run into `aggregate`, returning the keys it covered.
 *
 * With core's mapper this also carries each branch's evidence and one-phrase
 * detail across; the covering run's account wins, and failing that the best
 * founded one, so `"output 1 emitted nothing"` beats `"node never ran"`.
 */
function collect(
  model: WorkflowModel,
  result: RunResult,
  mapCovered: BuildScorecardOptions['mapCovered'],
  aggregate: Map<BranchKey, Aggregate>,
  name: string,
): BranchKey[] {
  const at = (key: BranchKey): Aggregate => {
    const existing = aggregate.get(key);
    if (existing) return existing;
    const fresh: Aggregate = { coveredBy: [] };
    aggregate.set(key, fresh);
    return fresh;
  };

  if (mapCovered) {
    const covered = [...mapCovered(model, result)];
    for (const key of covered) at(key).coveredBy.push(name);
    return covered;
  }

  const covered: BranchKey[] = [];
  for (const entry of branchCoverage(model, result)) {
    const agg = at(entry.key);
    if (entry.covered) {
      covered.push(entry.key);
      agg.coveredBy.push(name);
    }
    // A covering run's account wins outright; among the rest, the best founded.
    const better =
      agg.evidence === undefined ||
      (entry.covered && agg.fromCovering !== true) ||
      (agg.fromCovering !== true && EVIDENCE_RANK[entry.evidence] > EVIDENCE_RANK[agg.evidence]);
    if (better) {
      agg.evidence = entry.evidence;
      agg.detail = entry.reason;
      agg.fromCovering = entry.covered;
    }
  }
  return covered;
}

// ---------------------------------------------------------------------------
// Per-branch classification
// ---------------------------------------------------------------------------

interface BranchInputs {
  key: BranchKey;
  aggregate?: Aggregate;
  exclude: string[];
  unsolvable?: UnsolvableBranch;
  /** Reachable node names, or `undefined` when reachability was not analyzable. */
  reachable?: ReadonlySet<string>;
}

function scoreBranch(
  model: WorkflowModel,
  fork: Fork,
  branch: Branch,
  inputs: BranchInputs,
): BranchScore {
  const { status, reason } = statusFor(fork, branch, inputs);

  return {
    key: inputs.key,
    nodeName: fork.nodeName,
    forkKind: fork.kind,
    branchId: branch.id,
    label: branch.label,
    ...(branch.outputIndex === undefined ? {} : { outputIndex: branch.outputIndex }),
    ...(branch.condition === undefined ? {} : { condition: branch.condition.description }),
    status,
    coveredBy: inputs.aggregate?.coveredBy ?? [],
    ...(reason === undefined ? {} : { reason }),
    ...(inputs.aggregate?.evidence === undefined ? {} : { evidence: inputs.aggregate.evidence }),
    ...(inputs.aggregate?.detail === undefined ? {} : { detail: inputs.aggregate.detail }),
    ...(branch.outputIndex === undefined
      ? {}
      : { deadEnd: !isWired(model, fork.nodeName, branch.outputIndex) }),
  };
}

function statusFor(
  fork: Fork,
  branch: Branch,
  inputs: BranchInputs,
): { status: CoverageStatus; reason?: CoverageReason } {
  // 1. Runtime evidence, first and unconditionally.
  if ((inputs.aggregate?.coveredBy.length ?? 0) > 0) return { status: 'covered' };

  // 2. Config, before any judgement of our own.
  if (inputs.exclude.includes(inputs.key) || inputs.exclude.includes(fork.nodeName)) {
    return {
      status: 'excluded',
      reason: {
        code: 'excluded-by-config',
        message: 'excluded by coverage.exclude',
        source: 'config',
      },
    };
  }

  // 3. Provably undecidable from a trace, either by our own predicate or
  //    because the generator said so.
  if (!isObservable(fork, branch)) {
    return {
      status: 'excluded',
      reason: {
        code: 'not-observable',
        message: 'no execution trace can decide this branch',
        hint: 'n8n records no run for a node it never fed, so there is nothing to read.',
        source: 'static',
      },
    };
  }
  if (inputs.unsolvable?.code === 'not-observable') {
    return {
      status: 'excluded',
      reason: {
        code: 'not-observable',
        message: inputs.unsolvable.reason,
        ...(inputs.unsolvable.hint === undefined ? {} : { hint: inputs.unsolvable.hint }),
        source: 'generator',
        generatorCode: inputs.unsolvable.code,
      },
    };
  }

  // 4. Root cause before symptom: an unwired fork is the actionable fact.
  if (inputs.reachable !== undefined && !inputs.reachable.has(fork.nodeName)) {
    return {
      status: 'unreachable',
      reason: {
        code: 'no-path-from-trigger',
        // Deliberately not "the others are reachable": this analysis only
        // catches "no path to the fork node", not a contradictory condition or
        // a fork behind another fork's dead branch.
        message: `no path from a trigger reaches "${fork.nodeName}"`,
        hint: 'Wire the node up on the canvas, or delete it. No test can cover this.',
        source: 'static',
      },
    };
  }

  // 5. A genuine gap. The generator's refusal, when it has one, is the reason.
  if (inputs.unsolvable) {
    return {
      status: 'uncovered',
      reason: {
        code: 'unsolvable',
        message: inputs.unsolvable.reason,
        ...(inputs.unsolvable.hint === undefined ? {} : { hint: inputs.unsolvable.hint }),
        source: 'generator',
        generatorCode: inputs.unsolvable.code,
      },
    };
  }
  return {
    status: 'uncovered',
    reason: {
      code: 'not-exercised',
      message: 'no scenario exercised this branch',
      hint: 'Add a scenario that routes here (flowproof generate proposes inputs).',
      source: 'static',
    },
  };
}

/** Whether anything is wired to a node's output slot. Main connections only. */
function isWired(model: WorkflowModel, nodeName: string, outputIndex: number): boolean {
  return model.edges.some(
    (e) => e.from === nodeName && e.fromOutputIndex === outputIndex && e.connectionType === 'main',
  );
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

function countBranches(branches: readonly BranchScore[]): CoverageCounts {
  const of = (status: CoverageStatus): number => branches.filter((b) => b.status === status).length;
  const covered = of('covered');
  const unreachable = of('unreachable');
  const excluded = of('excluded');
  const coverable = branches.length - unreachable - excluded;
  return {
    total: branches.length,
    covered,
    uncovered: of('uncovered'),
    unreachable,
    excluded,
    coverable,
    percent: percent(covered, coverable),
  };
}

/**
 * Nodes that could have run, and whether they did.
 *
 * Disabled nodes and sticky notes are not workflow logic and must not dilute
 * the denominator — the same rule `flowproof run`'s "never executed" list and
 * lint's `orphan-node` already apply.
 */
function scoreNodes(model: WorkflowModel, runs: readonly ScenarioRun[]): NodeScore[] {
  return model.nodes
    .filter((n) => !n.disabled && !isAnnotationNode(n.type))
    .map((n) => {
      const ranIn = runs.filter((r) => didRun(r.result, n.name)).map((r) => r.name);
      return { nodeName: n.name, ran: ranIn.length > 0, ranIn };
    });
}

function countNodes(nodes: readonly NodeScore[]): NodeCounts {
  const ran = nodes.filter((n) => n.ran).length;
  return { total: nodes.length, ran, percent: percent(ran, nodes.length) };
}

/** 1dp, and 100 for an empty denominator: nothing to cover is fully covered. */
function percent(part: number, whole: number): number {
  if (whole === 0) return 100;
  return Math.round((part / whole) * 1000) / 10;
}

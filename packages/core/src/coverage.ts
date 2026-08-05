/**
 * Execution trace → fork coverage mapping (spec Phase 3, issue #13).
 *
 * Turns "it ran" into "here is what was tested": given a {@link WorkflowModel}
 * and the {@link RunResult} the runner parsed out of `n8n execute --rawOutput`,
 * decide which branch of which fork the run actually exercised.
 *
 * Two kinds of verdict come out of this, and they must not be confused —
 * see {@link CoverageEvidence}:
 *
 *  - **Observed.** IF, Switch, loop `done`/`loop` and error routing are read
 *    straight off the trace. n8n records one item array per main output slot,
 *    and a node that never ran is absent from `runData` entirely, so
 *    "output 1 fired", "output 1 ran and emitted nothing" and "never reached"
 *    are three distinguishable states (see examples/traces/README.md).
 *  - **Inferred.** Filter drops and loop cardinality are *not* recorded. n8n
 *    stores no input-item count anywhere in `runData`, and the filtered-out
 *    items simply do not appear, so both are reconstructed by arithmetic over
 *    neighbouring nodes' output slots. Presenting that as observation would be
 *    a lie, hence the `evidence` field on every entry.
 *
 * Two deliberate non-obvious choices:
 *
 *  - **Loop cardinality reads the loop node's own dispatch slot, never
 *    {@link inputItemCount}.** In the standard splitInBatches pattern the body
 *    tail wires back into the loop node's input (examples/workflows/branching.json
 *    does exactly this), so an edges-based input count double-counts: a
 *    one-item loop reads as two items in and would be reported `many-items`.
 *    Output 1 ("loop") dispatches each item exactly once across iterations,
 *    which is the number we want. Do not "fix" this to use the input count.
 *  - **Filter is treated as single-output.** forks.ts gives the `filtered-out`
 *    branch no `outputIndex` because n8n's Filter emits only the kept items.
 *    Reading a slot 1 as "the discards" was considered and rejected: a Filter
 *    with `onError: continueErrorOutput` also grows a second slot (#22) and
 *    would be misread as drops.
 *
 * Where the trace genuinely cannot decide, the verdict is `covered: false` with
 * evidence `'unobservable'` rather than a fabricated miss — a reporter must not
 * count those as failures.
 */
import type { Branch, Fork, ForkKind, WorkflowModel } from './types.js';
import type { NodeRun, RunResult } from './execution.js';
import { didEmit, didRun, getRun } from './execution.js';

/**
 * How a branch's coverage verdict was reached.
 *
 * - `'observed'`     — read straight off the trace: an output slot held items,
 *                      or the node's status said so. Both `true` and `false`
 *                      verdicts are trustworthy.
 * - `'inferred'`     — deduced from item arithmetic, not from routing. Filter
 *                      drops and loop cardinality are the only cases; n8n
 *                      records neither directly.
 * - `'unobservable'` — the trace cannot decide. `covered` is `false`, but a
 *                      reporter must not present it as a genuine miss.
 */
export type CoverageEvidence = 'observed' | 'inferred' | 'unobservable';

/**
 * `"<fork node name>::<branch id>"`.
 *
 * A plain alias rather than a template-literal type on purpose: this is
 * `Set<string>` in every producer and consumer (`coveredBranches`, #14's
 * targets, #15's scorecard), and `Set<string>` is not assignable to
 * `Set<`${string}::${string}`>`. The alias exists so those three packages can
 * name the same contract.
 */
export type BranchKey = string;

export interface BranchCoverage {
  /** `"<fork node name>::<branch id>"` — the stable coverage key. */
  key: BranchKey;
  nodeName: string;
  kind: ForkKind;
  branchId: string;
  covered: boolean;
  evidence: CoverageEvidence;
  /** Why, in one phrase: `"3 items in, 1 kept"`, `"output 1 emitted nothing"`. */
  reason: string;
}

/** The separator between node name and branch id in a coverage key. Public contract. */
const SEP = '::';

/** Build the coverage key for a branch. The `"::"` separator is a public contract. */
export function branchKey(nodeName: string, branchId: string): BranchKey {
  return `${nodeName}${SEP}${branchId}`;
}

/**
 * Split a coverage key back apart, or `undefined` if it isn't one.
 *
 * Splits at the *last* `"::"`: branch ids come from a closed set
 * (`true`/`false`/`case-N`/`fallback`/`passed`/`filtered-out`/`done`/`loop`/
 * `*-items`) and never contain the separator, while node names are free text
 * and may. So the last separator is always the real one.
 */
export function parseBranchKey(key: string): { nodeName: string; branchId: string } | undefined {
  const at = key.lastIndexOf(SEP);
  if (at <= 0 || at + SEP.length >= key.length) return undefined;
  return { nodeName: key.slice(0, at), branchId: key.slice(at + SEP.length) };
}

/**
 * Total items a node received, summed over its incoming `main` edges.
 *
 * n8n records no input count, so this is reconstructed from the producing
 * nodes' output slots. `undefined` when the node never ran, when it has no
 * incoming main edge, or when nothing upstream ran — i.e. when there is
 * genuinely nothing to count against, as opposed to a real zero.
 *
 * Totals are merged across all runs of both ends, because {@link NodeRun}
 * merges a node's runs. That makes this safe for a single-input node on a
 * straight path (Filter, its only consumer today) and wrong for anything on a
 * cycle — see the loop-back note in the file header. It also ignores
 * `toInputIndex`, so don't repurpose it for Merge without adding that filter.
 */
export function inputItemCount(
  model: WorkflowModel,
  result: RunResult,
  nodeName: string,
): number | undefined {
  if (!didRun(result, nodeName)) return undefined;
  const incoming = model.edges.filter((e) => e.to === nodeName && e.connectionType === 'main');
  if (incoming.length === 0) return undefined;

  let total = 0;
  let counted = false;
  for (const edge of incoming) {
    const producer = getRun(result, edge.from);
    if (!producer) continue;
    counted = true;
    total += producer.outputs[edge.fromOutputIndex]?.length ?? 0;
  }
  return counted ? total : undefined;
}

/**
 * Every branch of every fork, with a verdict and its provenance. One entry per
 * branch of `model.forks`, in fork order then branch order.
 */
export function branchCoverage(model: WorkflowModel, result: RunResult): BranchCoverage[] {
  const out: BranchCoverage[] = [];
  for (const fork of model.forks) {
    for (const branch of fork.branches) {
      const verdict = verdictFor(model, result, fork, branch);
      out.push({
        key: branchKey(fork.nodeName, branch.id),
        nodeName: fork.nodeName,
        kind: fork.kind,
        branchId: branch.id,
        ...verdict,
      });
    }
  }
  return out;
}

/** Keys of the branches this run exercised. The headline API for #13/#14. */
export function coveredBranches(model: WorkflowModel, result: RunResult): Set<string> {
  return new Set(
    branchCoverage(model, result)
      .filter((b) => b.covered)
      .map((b) => b.key),
  );
}

// ---------------------------------------------------------------------------
// Per-kind rules
// ---------------------------------------------------------------------------

type Verdict = Pick<BranchCoverage, 'covered' | 'evidence' | 'reason'>;

const NEVER_RAN: Verdict = { covered: false, evidence: 'observed', reason: 'node never ran' };

function verdictFor(model: WorkflowModel, result: RunResult, fork: Fork, branch: Branch): Verdict {
  switch (fork.kind) {
    case 'if':
    case 'switch':
      return slotVerdict(result, fork.nodeName, branch);
    case 'error':
      return errorVerdict(model, result, fork.nodeName);
    case 'filter':
      return filterVerdict(model, result, fork.nodeName, branch);
    case 'loop':
      return loopVerdict(model, result, fork.nodeName, branch);
    default:
      // A fork kind added to ForkKind but not here: say so rather than guess.
      return { covered: false, evidence: 'unobservable', reason: 'unsupported fork kind' };
  }
}

/** Items in one output slot, or `undefined` if n8n recorded no such slot. */
function slotSize(run: NodeRun, outputIndex: number): number | undefined {
  const slot = run.outputs[outputIndex];
  if (slot === undefined) return undefined;
  // null is n8n's own "nothing here", distinct from [] but equivalent for counting.
  return slot === null ? 0 : slot.length;
}

/**
 * IF / Switch: the taken branch is the output slot that held items. Directly
 * observed — no inference — including "ran and emitted nothing on this output",
 * which is a real miss rather than an unknown.
 */
function slotVerdict(result: RunResult, nodeName: string, branch: Branch): Verdict {
  const run = getRun(result, nodeName);
  if (!run) return NEVER_RAN;
  if (branch.outputIndex === undefined) {
    // switchBranches() always assigns one; a future branch without a slot has
    // no trace evidence at all, so don't claim a miss.
    return { covered: false, evidence: 'unobservable', reason: 'branch has no output slot' };
  }
  const size = slotSize(run, branch.outputIndex);
  if (size === undefined) {
    // Wired (or backfilled) on the canvas but never produced by n8n.
    return {
      covered: false,
      evidence: 'observed',
      reason: `output ${branch.outputIndex} was never recorded`,
    };
  }
  return {
    covered: size > 0,
    evidence: 'observed',
    reason:
      size > 0
        ? `output ${branch.outputIndex} emitted ${items(size)}`
        : `output ${branch.outputIndex} emitted nothing`,
  };
}

/**
 * Which main output slot carries a node's error output.
 *
 * n8n has no "error" connection type: `onError: "continueErrorOutput"` appends
 * one extra *main* output after the node's regular ones (#22), so the index is
 * the node's regular output count — 1 for an ordinary node, 2 for an IF, one
 * per case for a Switch. Mirrors the same helper in the lint package.
 */
function errorOutputSlot(model: WorkflowModel, nodeName: string): number {
  const fork = model.forks.find((f) => f.nodeName === nodeName && f.kind !== 'error');
  const slots = (fork?.branches ?? []).map((b) => (b.outputIndex ?? -1) + 1);
  return Math.max(1, ...slots);
}

/**
 * Error routing: covered when the node failed *and* the failure was routed
 * rather than fatal.
 *
 * Slot-based detection can't be the primary signal here, because a node that
 * aborts records no `data` key whatsoever — `examples/traces/http-error.json`
 * has `Fetch Customer` with an `error` object and zero output slots. So the
 * status is what decides, with the error slot as a second limb for the case
 * where n8n routes the failed items on without marking the run errored.
 */
function errorVerdict(model: WorkflowModel, result: RunResult, nodeName: string): Verdict {
  const run = getRun(result, nodeName);
  if (!run) return NEVER_RAN;
  const node = model.getNode(nodeName);
  const routes = node?.hasErrorOutput === true;

  if (run.status === 'error') {
    if (routes) {
      return {
        covered: true,
        evidence: 'observed',
        reason: 'node failed with onError=continueErrorOutput',
      };
    }
    // The fork exists because a connection is keyed "error", but n8n ignores
    // that key (#22) and onError is unset, so the failure aborted the run: the
    // handler never ran and the branch genuinely was not taken.
    return {
      covered: false,
      evidence: 'observed',
      reason: 'node failed but onError is unset, so the run aborted',
    };
  }

  const slot = errorOutputSlot(model, nodeName);
  if (routes && didEmit(result, nodeName, slot)) {
    return {
      covered: true,
      evidence: 'observed',
      reason: `error output (main ${slot}) emitted items`,
    };
  }
  return { covered: false, evidence: 'observed', reason: 'node succeeded' };
}

/**
 * Filter: `passed` is observed from slot 0, `filtered-out` is INFERRED.
 *
 * The dropped items leave no trace, so the only available evidence is that
 * fewer items came out than went in — and the input count is itself
 * reconstructed. When the arithmetic doesn't support a conclusion (unknown
 * input, or more out than in, which merged multi-run totals can produce) the
 * verdict degrades to `'unobservable'`: better to say "don't know" than to
 * report a drop that never happened or a miss we can't stand behind.
 */
function filterVerdict(
  model: WorkflowModel,
  result: RunResult,
  nodeName: string,
  branch: Branch,
): Verdict {
  const run = getRun(result, nodeName);
  if (!run) return NEVER_RAN;
  const kept = slotSize(run, 0) ?? 0;

  if (branch.id === 'passed') {
    return {
      covered: kept > 0,
      evidence: 'observed',
      reason: kept > 0 ? `kept ${items(kept)}` : 'kept nothing',
    };
  }

  const ins = inputItemCount(model, result, nodeName);
  if (ins === undefined) {
    return {
      covered: false,
      evidence: 'unobservable',
      reason: 'input item count unknown, so a drop cannot be inferred',
    };
  }
  // A Filter that *failed* is not a Filter that *rejected*. If the node errored,
  // the missing items may have been routed to its error output rather than
  // dropped by the predicate, and totals alone cannot tell those apart — so the
  // shortfall stops being evidence of a drop.
  //
  // The same caveat applies to any setting that changes item count without
  // filtering (`executeOnce`, `alwaysOutputData`). Neither is carried on
  // NodeModel today, so neither can be excluded here; documented rather than
  // silently mis-inferred.
  if (run.status === 'error') {
    return {
      covered: false,
      evidence: 'unobservable',
      reason: 'the filter failed, so a shortfall cannot be attributed to the predicate',
    };
  }
  if (ins > kept) {
    return { covered: true, evidence: 'inferred', reason: `${items(ins)} in, ${kept} kept` };
  }
  if (ins === kept) {
    return { covered: false, evidence: 'inferred', reason: `${items(ins)} in, ${kept} kept` };
  }
  return {
    covered: false,
    evidence: 'unobservable',
    reason: `item accounting inconsistent: ${items(ins)} in, ${kept} kept`,
  };
}

/**
 * Loop: `done` / `loop` are observed slots; the cardinality targets are
 * INFERRED from how many items the loop dispatched.
 *
 * Cardinality counts output 1 ("loop"), where every item passes exactly once
 * across all iterations, falling back to output 0 ("done") when n8n recorded
 * no loop slot at all. `done` is the weaker signal — it carries the loop
 * *body's* output, whose item count need not match the input's.
 *
 * When the loop node is absent from the trace, cardinality is genuinely
 * undecidable: n8n does not record a "skipped" status anywhere, so a loop fed
 * an empty item set is indistinguishable from one that was never reached, and
 * `zero-items` must not be claimed.
 */
function loopVerdict(
  model: WorkflowModel,
  result: RunResult,
  nodeName: string,
  branch: Branch,
): Verdict {
  const run = getRun(result, nodeName);

  // splitInBatches only grew a separate "done" output at v3. On v1/v2 there is a
  // single main output and it is the *loop* output, so the done=0 / loop=1
  // numbering buildForks assumes is off by one, and reading slot 0 as completion
  // would report `done` covered on a loop that never finished.
  const legacy = (model.getNode(nodeName)?.typeVersion ?? 3) < 3;

  if (branch.id === 'done') {
    if (legacy) {
      return {
        covered: false,
        evidence: 'unobservable',
        reason: 'splitInBatches v1/v2 has no separate done output',
      };
    }
    return slotVerdict(result, nodeName, branch);
  }
  if (branch.id === 'loop') {
    return slotVerdict(result, nodeName, legacy ? { ...branch, outputIndex: 0 } : branch);
  }

  if (!run) {
    return {
      covered: false,
      evidence: 'unobservable',
      reason: 'loop never ran; zero items is indistinguishable from never reached',
    };
  }

  // `??`, not `||`: a loop slot that was *recorded and empty* is the single
  // strongest piece of evidence for zero-items, and `||` would discard it as
  // falsy and fall through to the done slot — reporting many-items off the loop
  // body's output instead. Fall back only when n8n recorded no loop slot at all.
  const dispatched = (legacy ? slotSize(run, 0) : slotSize(run, 1)) ?? slotSize(run, 0) ?? 0;
  const reason = `loop dispatched ${items(dispatched)}`;
  switch (branch.id) {
    case 'zero-items':
      return { covered: dispatched === 0, evidence: 'inferred', reason };
    case 'one-item':
      return { covered: dispatched === 1, evidence: 'inferred', reason };
    case 'many-items':
      return { covered: dispatched >= 2, evidence: 'inferred', reason };
    default:
      return { covered: false, evidence: 'unobservable', reason: 'unknown loop branch' };
  }
}

function items(n: number): string {
  return `${n} item${n === 1 ? '' : 's'}`;
}

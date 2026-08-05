import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflowModel } from './model.js';
import {
  branchCoverage,
  branchKey,
  coveredBranches,
  inputItemCount,
  parseBranchKey,
} from './coverage.js';
import type { BranchCoverage } from './coverage.js';
import type { NodeRun, RunItem, RunResult } from './execution.js';
import type { RawN8nWorkflow } from './types.js';

const NB = 'n8n-nodes-base.';
const WORKFLOWS = join(__dirname, '../../../examples/workflows');

const workflow = (name: string) =>
  JSON.parse(readFileSync(join(WORKFLOWS, `${name}.json`), 'utf8')) as RawN8nWorkflow;

/** `n` items, shaped like the ones in a real `runData` slot. */
const items = (n: number): RunItem[] => Array.from({ length: n }, (_, i) => ({ json: { i } }));

/**
 * A hand-built {@link RunResult}.
 *
 * The real parser lives in the runner (`parseRunOutput`), and core must not
 * depend on the runner — that would invert the dependency graph — so these are
 * built straight against the {@link NodeRun} contract the parser produces. The
 * fixture-grounded half of #13's tests lives in `packages/runner`, against the
 * actual captures in `examples/traces/`.
 */
function runResult(specs: Array<Partial<NodeRun> & { nodeName: string }>): RunResult {
  return {
    status: 'success',
    finished: true,
    mode: 'cli',
    runs: specs.map((spec) => {
      const outputs = spec.outputs ?? [];
      const run: NodeRun = {
        nodeName: spec.nodeName,
        status: spec.status ?? 'success',
        outputs,
        itemCount: outputs.reduce((n, slot) => n + (slot?.length ?? 0), 0),
      };
      if (spec.error) run.error = spec.error;
      return run;
    }),
  };
}

const entry = (all: BranchCoverage[], key: string): BranchCoverage =>
  all.find((b) => b.key === key)!;

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

describe('branchKey / parseBranchKey', () => {
  it('round-trips an ordinary key', () => {
    const key = branchKey('Check Amount', 'true');
    expect(key).toBe('Check Amount::true');
    expect(parseBranchKey(key)).toEqual({ nodeName: 'Check Amount', branchId: 'true' });
  });

  it('round-trips a node name containing a colon', () => {
    const key = branchKey('Route: By Tier', 'case-2');
    expect(parseBranchKey(key)).toEqual({ nodeName: 'Route: By Tier', branchId: 'case-2' });
  });

  it('resolves a node name containing the separator at the last one', () => {
    // Branch ids never contain "::", so the last separator is always the real
    // split point — which is what makes a node named like a key survive.
    const key = branchKey('Weird::Node', 'false');
    expect(key).toBe('Weird::Node::false');
    expect(parseBranchKey(key)).toEqual({ nodeName: 'Weird::Node', branchId: 'false' });
  });

  it('rejects strings that are not coverage keys', () => {
    expect(parseBranchKey('Check Amount')).toBeUndefined();
    expect(parseBranchKey('Check Amount::')).toBeUndefined();
    expect(parseBranchKey('::true')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// IF / Switch — observed from output slots
// ---------------------------------------------------------------------------

describe('branchCoverage: switch', () => {
  const model = buildWorkflowModel(workflow('branching'));

  it('covers only the case whose slot held items', () => {
    // 'Route By Tier' has 3 rules plus options.fallbackOutput 'extra'.
    const result = runResult([{ nodeName: 'Route By Tier', outputs: [[], items(1), [], []] }]);
    expect(coveredBranches(model, result)).toEqual(new Set(['Route By Tier::case-1']));

    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Route By Tier::case-1').evidence).toBe('observed');
    expect(entry(cov, 'Route By Tier::case-0').reason).toBe('output 0 emitted nothing');
  });

  it('covers the fallback branch, whose slot follows the rules', () => {
    const result = runResult([{ nodeName: 'Route By Tier', outputs: [[], [], [], items(2)] }]);
    expect(coveredBranches(model, result)).toEqual(new Set(['Route By Tier::fallback']));
    expect(entry(branchCoverage(model, result), 'Route By Tier::fallback').reason).toBe(
      'output 3 emitted 2 items',
    );
  });

  it('does not throw when n8n recorded fewer slots than the fork has branches', () => {
    const result = runResult([{ nodeName: 'Route By Tier', outputs: [items(1), []] }]);
    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Route By Tier::case-0').covered).toBe(true);
    expect(entry(cov, 'Route By Tier::case-2').covered).toBe(false);
    expect(entry(cov, 'Route By Tier::case-2').reason).toBe('output 2 was never recorded');
    expect(entry(cov, 'Route By Tier::fallback').covered).toBe(false);
  });

  it('reports every branch of a node that never ran as an observed miss', () => {
    const result = runResult([{ nodeName: 'Webhook', outputs: [items(1)] }]);
    for (const b of branchCoverage(model, result).filter((c) => c.nodeName === 'Is Active')) {
      expect(b.covered).toBe(false);
      expect(b.evidence).toBe('observed');
      expect(b.reason).toBe('node never ran');
    }
  });

  it('ignores nodes in the trace that are not in the model', () => {
    // e.g. a node renamed between capture and analysis.
    const result = runResult([{ nodeName: 'Renamed Since Capture', outputs: [items(3)] }]);
    expect(coveredBranches(model, result)).toEqual(new Set());
  });
});

// ---------------------------------------------------------------------------
// Error routing — observed from status, not from slots
// ---------------------------------------------------------------------------

describe('branchCoverage: error', () => {
  const model = buildWorkflowModel(workflow('heavy-io'));

  it('has exactly one error fork to reason about', () => {
    // 'Upsert Postgres' is the only node with onError=continueErrorOutput.
    expect(model.forks.map((f) => `${f.nodeName}/${f.kind}`)).toEqual(['Upsert Postgres/error']);
  });

  it('covers the error branch when the node failed with the error output configured', () => {
    // The aborting node in examples/traces/http-error.json records no `data`
    // key at all, so there is no slot to read — status is the evidence.
    const result = runResult([
      { nodeName: 'Fetch Orders', outputs: [items(2)] },
      {
        nodeName: 'Upsert Postgres',
        outputs: [],
        status: 'error',
        error: { message: 'duplicate key' },
      },
      { nodeName: 'Handle DB Error', outputs: [items(1)] },
    ]);
    expect(coveredBranches(model, result)).toEqual(new Set(['Upsert Postgres::error']));
    expect(entry(branchCoverage(model, result), 'Upsert Postgres::error')).toMatchObject({
      evidence: 'observed',
      reason: 'node failed with onError=continueErrorOutput',
    });
  });

  it('does not cover the error branch on a successful run', () => {
    const result = runResult([{ nodeName: 'Upsert Postgres', outputs: [items(2), []] }]);
    const cov = entry(branchCoverage(model, result), 'Upsert Postgres::error');
    expect(cov).toMatchObject({ covered: false, evidence: 'observed', reason: 'node succeeded' });
  });

  it('covers the error branch when items were routed to the error main slot', () => {
    // onError=continueErrorOutput appends the error output as an extra *main*
    // slot (#22) — slot 1 for a single-output node. Covered even if n8n did not
    // mark the run itself as errored.
    const result = runResult([{ nodeName: 'Upsert Postgres', outputs: [items(2), items(1)] }]);
    expect(entry(branchCoverage(model, result), 'Upsert Postgres::error')).toMatchObject({
      covered: true,
      evidence: 'observed',
      reason: 'error output (main 1) emitted items',
    });
  });

  it('does not cover the error branch of a node that never ran', () => {
    const result = runResult([{ nodeName: 'Fetch Orders', outputs: [items(1)] }]);
    expect(entry(branchCoverage(model, result), 'Upsert Postgres::error')).toMatchObject({
      covered: false,
      reason: 'node never ran',
    });
  });

  it('treats a failure with onError unset as a genuine miss', () => {
    // The fork exists only because a connection is keyed "error". n8n ignores
    // that key (#22) and onError is unset, so the failure aborted the run and
    // the handler never ran — the branch is not covered, and that verdict is
    // observed rather than merely unknown.
    const wired: RawN8nWorkflow = {
      name: 'Dead error key',
      nodes: [
        { id: '1', name: 'Trigger', type: `${NB}manualTrigger`, typeVersion: 1 },
        { id: '2', name: 'Call API', type: `${NB}httpRequest`, typeVersion: 4, parameters: {} },
        { id: '3', name: 'Handle', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
      ],
      connections: {
        Trigger: { main: [[{ node: 'Call API', type: 'main', index: 0 }]] },
        'Call API': { error: [[{ node: 'Handle', type: 'main', index: 0 }]] },
      },
    };
    const m = buildWorkflowModel(wired);
    expect(m.getNode('Call API')?.hasErrorOutput).toBe(false);
    expect(m.forks.map((f) => f.kind)).toEqual(['error']);

    const result = runResult([
      { nodeName: 'Trigger', outputs: [items(1)] },
      { nodeName: 'Call API', outputs: [], status: 'error', error: { message: 'ECONNREFUSED' } },
    ]);
    expect(entry(branchCoverage(m, result), 'Call API::error')).toMatchObject({
      covered: false,
      evidence: 'observed',
      reason: 'node failed but onError is unset, so the run aborted',
    });
  });
});

// ---------------------------------------------------------------------------
// Filter — drops are INFERRED
// ---------------------------------------------------------------------------

/** No committed example workflow contains a Filter node, so build one inline. */
function filterWorkflow(opts: { wired?: boolean } = {}): RawN8nWorkflow {
  const wired = opts.wired !== false;
  return {
    name: 'Filter',
    nodes: [
      { id: '1', name: 'Trigger', type: `${NB}manualTrigger`, typeVersion: 1 },
      { id: '2', name: 'Seed', type: `${NB}set`, typeVersion: 3, parameters: {} },
      { id: '3', name: 'Filter', type: `${NB}filter`, typeVersion: 2, parameters: {} },
    ],
    connections: {
      Trigger: { main: [[{ node: 'Seed', type: 'main', index: 0 }]] },
      ...(wired ? { Seed: { main: [[{ node: 'Filter', type: 'main', index: 0 }]] } } : {}),
    },
  };
}

describe('branchCoverage: filter', () => {
  const model = buildWorkflowModel(filterWorkflow());

  const seedAndFilter = (seeded: number, kept: number) =>
    runResult([
      { nodeName: 'Trigger', outputs: [items(1)] },
      { nodeName: 'Seed', outputs: [items(seeded)] },
      { nodeName: 'Filter', outputs: [items(kept)] },
    ]);

  it('infers a drop when fewer items came out than went in', () => {
    const result = seedAndFilter(3, 1);
    expect(coveredBranches(model, result)).toEqual(
      new Set(['Filter::passed', 'Filter::filtered-out']),
    );
    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Filter::passed')).toMatchObject({
      evidence: 'observed',
      reason: 'kept 1 item',
    });
    // The dropped items leave no trace; this verdict is arithmetic, not routing.
    expect(entry(cov, 'Filter::filtered-out')).toMatchObject({
      evidence: 'inferred',
      reason: '3 items in, 1 kept',
    });
  });

  it('infers no drop when everything was kept', () => {
    const cov = branchCoverage(model, seedAndFilter(3, 3));
    expect(entry(cov, 'Filter::passed').covered).toBe(true);
    expect(entry(cov, 'Filter::filtered-out')).toMatchObject({
      covered: false,
      evidence: 'inferred',
      reason: '3 items in, 3 kept',
    });
  });

  it('covers only the drop when everything was filtered out', () => {
    const cov = branchCoverage(model, seedAndFilter(3, 0));
    expect(entry(cov, 'Filter::passed')).toMatchObject({
      covered: false,
      reason: 'kept nothing',
    });
    expect(entry(cov, 'Filter::filtered-out')).toMatchObject({
      covered: true,
      evidence: 'inferred',
    });
  });

  it('refuses to infer a miss the arithmetic cannot support', () => {
    // Merged multi-run totals can skew: NodeRun collapses every run of a node,
    // so a filter downstream of a loop can show more out than in. Saying
    // "nothing was dropped" there would be a fabricated miss.
    const cov = branchCoverage(model, seedAndFilter(2, 5));
    expect(entry(cov, 'Filter::filtered-out')).toMatchObject({
      covered: false,
      evidence: 'unobservable',
      reason: 'item accounting inconsistent: 2 items in, 5 kept',
    });
  });

  it('reports the drop as unobservable when the input count is unknown', () => {
    const unwired = buildWorkflowModel(filterWorkflow({ wired: false }));
    const result = runResult([{ nodeName: 'Filter', outputs: [items(2)] }]);
    expect(inputItemCount(unwired, result, 'Filter')).toBeUndefined();
    expect(entry(branchCoverage(unwired, result), 'Filter::filtered-out')).toMatchObject({
      covered: false,
      evidence: 'unobservable',
      reason: 'input item count unknown, so a drop cannot be inferred',
    });
  });

  it('reports both branches as observed misses when the filter never ran', () => {
    const result = runResult([{ nodeName: 'Trigger', outputs: [items(1)] }]);
    for (const b of branchCoverage(model, result)) {
      expect(b).toMatchObject({ covered: false, evidence: 'observed', reason: 'node never ran' });
    }
  });
});

describe('inputItemCount', () => {
  const model = buildWorkflowModel(filterWorkflow());

  it('sums the producing slots of the incoming main edges', () => {
    const result = runResult([
      { nodeName: 'Seed', outputs: [items(4)] },
      { nodeName: 'Filter', outputs: [items(4)] },
    ]);
    expect(inputItemCount(model, result, 'Filter')).toBe(4);
  });

  it('is undefined for a node that never ran, and for one whose producer never ran', () => {
    expect(inputItemCount(model, runResult([]), 'Filter')).toBeUndefined();
    expect(
      inputItemCount(model, runResult([{ nodeName: 'Filter', outputs: [items(1)] }]), 'Filter'),
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Loop — done/loop observed, cardinality INFERRED
// ---------------------------------------------------------------------------

describe('branchCoverage: loop', () => {
  const model = buildWorkflowModel(workflow('branching'));

  it('covers done, loop and many-items for a multi-item loop', () => {
    const result = runResult([{ nodeName: 'Batch Items', outputs: [items(3), items(3)] }]);
    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Batch Items::done')).toMatchObject({ covered: true, evidence: 'observed' });
    expect(entry(cov, 'Batch Items::loop')).toMatchObject({ covered: true, evidence: 'observed' });
    expect(entry(cov, 'Batch Items::many-items')).toMatchObject({
      covered: true,
      evidence: 'inferred',
      reason: 'loop dispatched 3 items',
    });
    expect(entry(cov, 'Batch Items::zero-items').covered).toBe(false);
    expect(entry(cov, 'Batch Items::one-item').covered).toBe(false);
  });

  it('reads cardinality off the dispatch slot, not the input count', () => {
    // branching.json closes a cycle: Batch Items main[1] → Route By Tier →
    // Batch Items. So a one-item loop runs twice and its upstream shows two
    // items *in*, while only one item was ever dispatched. Counting inputs
    // would misreport this as 'many-items' — which is why cardinality reads
    // output 1 instead.
    const result = runResult([
      { nodeName: 'Route By Tier', outputs: [items(2), [], [], []] },
      { nodeName: 'Batch Items', outputs: [items(1), items(1)] },
    ]);
    expect(inputItemCount(model, result, 'Batch Items')).toBe(2);

    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Batch Items::one-item')).toMatchObject({
      covered: true,
      evidence: 'inferred',
      reason: 'loop dispatched 1 item',
    });
    expect(entry(cov, 'Batch Items::many-items').covered).toBe(false);
  });

  it('covers zero-items for a loop that ran and dispatched nothing', () => {
    const result = runResult([{ nodeName: 'Batch Items', outputs: [[], []] }]);
    const cov = branchCoverage(model, result);
    expect(entry(cov, 'Batch Items::zero-items')).toMatchObject({
      covered: true,
      evidence: 'inferred',
    });
    expect(entry(cov, 'Batch Items::done').covered).toBe(false);
    expect(entry(cov, 'Batch Items::loop').covered).toBe(false);
  });

  it('calls cardinality unobservable when the loop never ran', () => {
    // n8n has no "skipped" status: a loop fed an empty item set and a loop that
    // was never reached look identical. Claiming zero-items here would invent
    // coverage, and claiming a miss would invent a failure.
    const result = runResult([{ nodeName: 'Webhook', outputs: [items(1)] }]);
    const cov = branchCoverage(model, result).filter((b) => b.nodeName === 'Batch Items');
    for (const b of cov) expect(b.covered).toBe(false);
    expect(entry(cov, 'Batch Items::done').evidence).toBe('observed');
    expect(entry(cov, 'Batch Items::loop').evidence).toBe('observed');
    for (const id of ['zero-items', 'one-item', 'many-items']) {
      expect(entry(cov, `Batch Items::${id}`)).toMatchObject({
        evidence: 'unobservable',
        reason: 'loop never ran; zero items is indistinguishable from never reached',
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Whole-model invariants
// ---------------------------------------------------------------------------

describe('coveredBranches', () => {
  const model = buildWorkflowModel(workflow('branching'));

  it('reports one entry per branch of every fork', () => {
    // 2 (IF) + 4 (Switch: 3 rules + fallback) + 5 (loop) = 11.
    const cov = branchCoverage(model, runResult([]));
    expect(cov).toHaveLength(11);
    expect(new Set(cov.map((b) => b.key)).size).toBe(11);
  });

  it('is exactly the covered subset of branchCoverage', () => {
    const result = runResult([
      { nodeName: 'Webhook', outputs: [items(2)] },
      { nodeName: 'Is Active', outputs: [items(2), []] },
      { nodeName: 'Route By Tier', outputs: [items(2), [], [], []] },
      { nodeName: 'Batch Items', outputs: [items(2), items(2)] },
    ]);
    const cov = branchCoverage(model, result);
    expect(coveredBranches(model, result)).toEqual(
      new Set(cov.filter((b) => b.covered).map((b) => b.key)),
    );
    expect(coveredBranches(model, result)).toEqual(
      new Set([
        'Is Active::true',
        'Route By Tier::case-0',
        'Batch Items::done',
        'Batch Items::loop',
        'Batch Items::many-items',
      ]),
    );
  });
});

/**
 * Regressions for defects the first pass shipped. Each of these passed the whole
 * suite while being wrong, so each asserts the *distinction* that was collapsed
 * rather than just a happy path.
 */
describe('coverage regressions', () => {
  const verdict = entry;

  it('reads a recorded-but-empty loop slot as zero items, not many', () => {
    // The bug was `||` where `??` was meant: an empty slot 1 is falsy, so the
    // count fell through to slot 0 — the loop *body's* output — and reported
    // many-items covered off evidence for something else entirely.
    const model = buildWorkflowModel(workflow('branching'));
    const cov = branchCoverage(
      model,
      runResult([{ nodeName: 'Batch Items', outputs: [items(3), []] }]),
    );

    expect(verdict(cov, 'Batch Items::zero-items').covered).toBe(true);
    expect(verdict(cov, 'Batch Items::many-items').covered).toBe(false);
    expect(verdict(cov, 'Batch Items::one-item').covered).toBe(false);
  });

  it('still falls back to slot 0 when no loop slot was recorded at all', () => {
    // The fallback itself is wanted — only the falsy-vs-absent conflation was not.
    const model = buildWorkflowModel(workflow('branching'));
    const cov = branchCoverage(
      model,
      runResult([{ nodeName: 'Batch Items', outputs: [items(3)] }]),
    );

    expect(verdict(cov, 'Batch Items::many-items').covered).toBe(true);
    expect(verdict(cov, 'Batch Items::zero-items').covered).toBe(false);
  });

  it('will not claim `done` on a splitInBatches older than v3', () => {
    // v1/v2 have a single main output and it is the *loop* output, so slot 0 is
    // not completion. Claiming it was reported a loop that never finished as done.
    const raw: RawN8nWorkflow = {
      name: 'legacy loop',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Loop', type: `${NB}splitInBatches`, typeVersion: 2, parameters: {} },
        { id: '3', name: 'Body', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
      ],
      connections: {
        T: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
        Loop: { main: [[{ node: 'Body', type: 'main', index: 0 }]] },
        Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
      },
    };
    const cov = branchCoverage(
      buildWorkflowModel(raw),
      runResult([{ nodeName: 'Loop', outputs: [items(3)] }]),
    );

    const done = verdict(cov, 'Loop::done');
    expect(done.covered).toBe(false);
    expect(done.evidence).toBe('unobservable');
    // The lone output *is* the loop output, so that branch is observed covered.
    expect(verdict(cov, 'Loop::loop').covered).toBe(true);
  });

  it('does not read a failed filter as a filter that rejected items', () => {
    // A shortfall after a failure may be items routed to the error output, which
    // totals alone cannot tell apart from a predicate rejection.
    const raw: RawN8nWorkflow = {
      name: 'failing filter',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Seed', type: `${NB}set`, typeVersion: 3, parameters: {} },
        {
          id: '3',
          name: 'Gate',
          type: `${NB}filter`,
          typeVersion: 2,
          parameters: {},
          onError: 'continueErrorOutput',
        },
      ],
      connections: {
        T: { main: [[{ node: 'Seed', type: 'main', index: 0 }]] },
        Seed: { main: [[{ node: 'Gate', type: 'main', index: 0 }]] },
      },
    };
    const cov = branchCoverage(
      buildWorkflowModel(raw),
      runResult([
        { nodeName: 'Seed', outputs: [items(3)] },
        { nodeName: 'Gate', status: 'error', outputs: [[]] },
      ]),
    );

    const dropped = verdict(cov, 'Gate::filtered-out');
    expect(dropped.covered).toBe(false);
    expect(dropped.evidence).toBe('unobservable');
  });

  it('does not invent a case branch for a Switch error output', () => {
    // forks.ts back-fills a case per wired output it cannot parse from params,
    // and the error output is a wired main output — so it grew a phantom case
    // that could never be covered and dragged every percentage down with it.
    const raw: RawN8nWorkflow = {
      name: 'switch with error output',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        {
          id: '2',
          name: 'Route',
          type: `${NB}switch`,
          typeVersion: 3,
          parameters: { rules: { values: [{}, {}] } },
          onError: 'continueErrorOutput',
        },
        { id: '3', name: 'A', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
        { id: '4', name: 'B', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
        { id: '5', name: 'Err', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
      ],
      connections: {
        T: { main: [[{ node: 'Route', type: 'main', index: 0 }]] },
        Route: {
          main: [
            [{ node: 'A', type: 'main', index: 0 }],
            [{ node: 'B', type: 'main', index: 0 }],
            [{ node: 'Err', type: 'main', index: 0 }],
          ],
        },
      },
    };
    const fork = buildWorkflowModel(raw).forks.find(
      (f) => f.nodeName === 'Route' && f.kind !== 'error',
    )!;
    expect(fork.branches.map((b) => b.id)).toEqual(['case-0', 'case-1']);
  });
});

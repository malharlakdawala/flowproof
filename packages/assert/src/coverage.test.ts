import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  buildWorkflowModel,
  type RawN8nWorkflow,
  type RunResult,
  type WorkflowModel,
} from '@malharlakdawala/flowproof-core';
import { allBranches, buildScorecard, unreachableBranches } from './coverage.js';
import { evaluateThreshold, meetsPercent, resolveThreshold } from './threshold.js';
import { formatJson } from './format.js';
import type { BranchScore, UnsolvableBranch } from './types.js';

const NB = 'n8n-nodes-base.';
const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, '../../../examples/workflows');

/** Read-only: nothing in this suite writes anywhere near examples/. */
function example(name: string): WorkflowModel {
  return buildWorkflowModel(JSON.parse(readFileSync(resolve(examples, name), 'utf8')));
}

/** A run that reached nothing. Enough for a card built purely from `mapCovered`. */
const EMPTY_RUN: RunResult = { status: 'success', finished: true, runs: [] };

/** Pin `generatedAt` so JSON output is comparable. */
const NOW = new Date('2026-01-01T00:00:00.000Z');

/** A mapper that reports exactly the given keys, whatever the run. */
function covers(...keys: string[]) {
  return () => new Set(keys);
}

function find(branches: BranchScore[], key: string): BranchScore {
  const found = branches.find((b) => b.key === key);
  if (!found) throw new Error(`no branch ${key} in [${branches.map((b) => b.key).join(', ')}]`);
  return found;
}

/** A trigger, a wired IF, and an IF nothing connects to. */
const WITH_ORPHAN: RawN8nWorkflow = {
  name: 'Orphaned fork',
  nodes: [
    { id: '1', name: 'T', type: `${NB}manualTrigger` },
    {
      id: '2',
      name: 'Wired If',
      type: `${NB}if`,
      typeVersion: 2,
      parameters: {
        conditions: {
          conditions: [
            {
              leftValue: '={{$json.a}}',
              rightValue: 1,
              operator: { type: 'number', operation: 'equals' },
            },
          ],
        },
      },
    },
    { id: '3', name: 'Orphan If', type: `${NB}if`, typeVersion: 2, parameters: {} },
  ],
  connections: { T: { main: [[{ node: 'Wired If', type: 'main', index: 0 }]] } },
};

describe('buildScorecard — model shape', () => {
  it('scores branching.json as 3 forks / 11 branches with stable keys', () => {
    const card = buildScorecard(example('branching.json'), [], { now: NOW });
    expect(card.forks.map((f) => [f.nodeName, f.kind])).toEqual([
      ['Is Active', 'if'],
      ['Route By Tier', 'switch'],
      ['Batch Items', 'loop'],
    ]);
    expect(allBranches(card).map((b) => b.key)).toEqual([
      'Is Active::true',
      'Is Active::false',
      'Route By Tier::case-0',
      'Route By Tier::case-1',
      'Route By Tier::case-2',
      'Route By Tier::fallback',
      'Batch Items::done',
      'Batch Items::loop',
      'Batch Items::zero-items',
      'Batch Items::one-item',
      'Batch Items::many-items',
    ]);
  });

  it("excludes a loop's zero-items branch as unobservable, keeping 100% reachable", () => {
    // The one branch no trace can decide: an empty item set never reaches the
    // loop, so n8n records no run to read. Counting it as a miss would put a
    // default threshold of 100 permanently out of reach.
    const card = buildScorecard(example('branching.json'), [], { now: NOW });
    const zero = find(allBranches(card), 'Batch Items::zero-items');
    expect(zero.status).toBe('excluded');
    expect(zero.reason).toMatchObject({ code: 'not-observable', source: 'static' });
    expect(card.branchCounts).toMatchObject({
      total: 11,
      excluded: 1,
      unreachable: 0,
      coverable: 10,
    });
    // Loop cardinality is decidable by inference (#13), so it stays in.
    expect(find(allBranches(card), 'Batch Items::many-items').status).toBe('uncovered');
  });

  it('reports every coverable branch as an unexercised gap when there are no runs', () => {
    const card = buildScorecard(example('branching.json'), [], { now: NOW });
    const gaps = allBranches(card).filter((b) => b.status === 'uncovered');
    expect(gaps).toHaveLength(10);
    for (const gap of gaps) {
      expect(gap.reason).toMatchObject({ code: 'not-exercised', source: 'static' });
      expect(gap.coveredBy).toEqual([]);
    }
    expect(card.branchCounts.percent).toBe(0);
    expect(card.passed).toBe(false);
    expect(card.failures[0]?.gate).toBe('branches');
  });

  it('auto-names a bare RunResult and attributes coverage to it', () => {
    const card = buildScorecard(example('branching.json'), [EMPTY_RUN], {
      now: NOW,
      mapCovered: covers('Is Active::true', 'Route By Tier::case-0', 'Batch Items::done'),
    });
    expect(card.scenarios.map((s) => s.name)).toEqual(['scenario-1']);
    expect(card.branchCounts).toMatchObject({
      covered: 3,
      uncovered: 7,
      coverable: 10,
      percent: 30,
    });
    expect(find(allBranches(card), 'Is Active::true').coveredBy).toEqual(['scenario-1']);
    expect(find(allBranches(card), 'Is Active::true').reason).toBeUndefined();
  });

  it('unions coverage across scenarios but attributes each branch to its own', () => {
    const model = example('branching.json');
    const card = buildScorecard(
      model,
      [
        { name: 'scenario-a', result: EMPTY_RUN },
        { name: 'scenario-b', result: EMPTY_RUN },
      ],
      {
        now: NOW,
        // The mapper cannot distinguish the two identical runs, so drive it off
        // a counter: scenario-a takes the true branch, scenario-b the false one.
        mapCovered: (() => {
          let n = 0;
          return () => new Set([n++ === 0 ? 'Is Active::true' : 'Is Active::false']);
        })(),
      },
    );
    const isActive = card.forks[0]!;
    expect(isActive.counts).toMatchObject({ covered: 2, coverable: 2, percent: 100 });
    expect(find(isActive.branches, 'Is Active::false').coveredBy).toEqual(['scenario-b']);
  });

  it('keeps two forks on one node apart', () => {
    // forks.ts pushes an error fork alongside the primary one, so an IF with
    // onError: continueErrorOutput owns two forks. Grouping by node name — which
    // is what lint's formatter does for findings — would merge them.
    const card = buildScorecard(
      buildWorkflowModel({
        name: 'Two forks, one node',
        nodes: [
          { id: '1', name: 'T', type: `${NB}manualTrigger` },
          {
            id: '2',
            name: 'Gate',
            type: `${NB}if`,
            typeVersion: 2,
            parameters: {},
            onError: 'continueErrorOutput',
          },
        ],
        connections: { T: { main: [[{ node: 'Gate', type: 'main', index: 0 }]] } },
      }),
      [],
      { now: NOW },
    );
    expect(card.forks).toHaveLength(2);
    expect(card.forks.map((f) => f.kind)).toEqual(['if', 'error']);
    expect(allBranches(card).map((b) => b.key)).toEqual([
      'Gate::true',
      'Gate::false',
      'Gate::error',
    ]);
  });

  it('marks a branch whose output slot is wired to nothing as a dead end', () => {
    const card = buildScorecard(example('buggy.json'), [], { now: NOW });
    const branches = allBranches(card);
    expect(branches).toHaveLength(3);
    expect(find(branches, 'Old If::true').deadEnd).toBe(false);
    expect(find(branches, 'Old If::false').deadEnd).toBe(true);
    // Error routing has its own output numbering, so no claim is made at all.
    expect(find(branches, 'Send Email::error').deadEnd).toBeUndefined();
  });

  it('counts only real logic nodes, not sticky notes or disabled ones', () => {
    const card = buildScorecard(
      buildWorkflowModel({
        name: 'Annotated',
        nodes: [
          { id: '1', name: 'T', type: `${NB}manualTrigger` },
          { id: '2', name: 'Note', type: `${NB}stickyNote`, parameters: { content: 'hi' } },
          { id: '3', name: 'Off', type: `${NB}set`, typeVersion: 3, disabled: true },
        ],
        connections: {},
      }),
      [],
      { now: NOW },
    );
    expect(card.nodes.map((n) => n.nodeName)).toEqual(['T']);
    expect(card.nodeCounts).toEqual({ total: 1, ran: 0, percent: 0 });
  });

  it('reports a failed run as a scenario outcome, not as a coverage verdict', () => {
    const card = buildScorecard(example('branching.json'), [
      {
        name: 'boom',
        result: { status: 'error', finished: false, runs: [], error: { message: 'nope' } },
      },
    ]);
    expect(card.scenarios[0]).toMatchObject({ name: 'boom', status: 'error', error: 'nope' });
    // `passed` is scoped to the coverage gates; combining the two is the CLI's job.
    expect(card.failures.every((f) => f.gate !== 'unreachable')).toBe(true);
  });

  it('is deterministic when the clock is injected', () => {
    const model = example('branching.json');
    const a = buildScorecard(model, [], { now: NOW });
    const b = buildScorecard(model, [], { now: NOW });
    expect(formatJson(a)).toBe(formatJson(b));
    expect(a.generatedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('buildScorecard — uncovered vs unreachable', () => {
  it('classifies a fork no trigger can reach as unreachable, not as a gap', () => {
    const card = buildScorecard(buildWorkflowModel(WITH_ORPHAN), [], { now: NOW });
    expect(card.analysis.reachability).toBe('analyzed');
    const branches = allBranches(card);
    for (const key of ['Orphan If::true', 'Orphan If::false']) {
      expect(find(branches, key).status).toBe('unreachable');
      expect(find(branches, key).reason).toMatchObject({
        code: 'no-path-from-trigger',
        source: 'static',
      });
    }
    expect(find(branches, 'Wired If::true').status).toBe('uncovered');
    // The orphan leaves the denominator, so fixing the tests can still hit 100%.
    expect(card.branchCounts).toMatchObject({ total: 4, unreachable: 2, coverable: 2 });
    expect(unreachableBranches(card).map((b) => b.key)).toEqual([
      'Orphan If::true',
      'Orphan If::false',
    ]);
  });

  it('fails the unreachable gate at the configured severity', () => {
    const covered = covers('Wired If::true', 'Wired If::false');
    const card = (unreachable?: 'error' | 'warn' | 'off') =>
      buildScorecard(buildWorkflowModel(WITH_ORPHAN), [EMPTY_RUN], {
        now: NOW,
        mapCovered: covered,
        ...(unreachable === undefined ? {} : { coverage: { unreachable } }),
      });

    const byDefault = card();
    // The branch gate is satisfied (2/2), so this failure is the unreachable one.
    expect(byDefault.branchCounts.percent).toBe(100);
    expect(byDefault.failures).toHaveLength(1);
    expect(byDefault.failures[0]).toMatchObject({ gate: 'unreachable', severity: 'error' });
    expect(byDefault.passed).toBe(false);

    const warned = card('warn');
    expect(warned.failures[0]).toMatchObject({ gate: 'unreachable', severity: 'warn' });
    expect(warned.passed).toBe(true);

    expect(card('off').failures).toEqual([]);
  });

  it('never contradicts observed coverage with static analysis', () => {
    const card = buildScorecard(buildWorkflowModel(WITH_ORPHAN), [EMPTY_RUN], {
      now: NOW,
      mapCovered: covers('Orphan If::true'),
    });
    const branch = find(allBranches(card), 'Orphan If::true');
    expect(branch.status).toBe('covered');
    expect(branch.reason).toBeUndefined();
    expect(unreachableBranches(card).map((b) => b.key)).toEqual(['Orphan If::false']);
  });

  it('declines to answer when the workflow declares no trigger', () => {
    // WorkflowModel.triggers falls back to "no incoming main edge", which makes
    // an orphan its own trigger. Reporting off that would tell the user their
    // workflow is broken precisely where we know least.
    const card = buildScorecard(
      buildWorkflowModel({
        name: 'No trigger',
        nodes: [
          { id: '1', name: 'A', type: `${NB}set`, typeVersion: 3, parameters: {} },
          { id: '2', name: 'Lonely If', type: `${NB}if`, typeVersion: 2, parameters: {} },
        ],
        connections: {},
      }),
      [],
      { now: NOW },
    );
    expect(card.analysis.reachability).toBe('skipped-no-trigger');
    expect(card.branchCounts.unreachable).toBe(0);
    expect(unreachableBranches(card)).toEqual([]);
  });
});

describe('buildScorecard — reasons from the scenario generator', () => {
  /** Verbatim output of #14's generateScenarios on branching.json. */
  const REAL_UNSOLVABLE: UnsolvableBranch[] = [
    {
      target: 'Route By Tier::case-0',
      code: 'no-condition',
      reason: 'rule 0 has no conditions to invert',
      hint: 'Add a condition, or drive this branch from an upstream node instead.',
    },
    {
      target: 'Batch Items::zero-items',
      code: 'not-observable',
      reason: 'no input produces an empty batch, so this is unobservable',
      hint: 'An empty item set never reaches the loop, so n8n records no run to read.',
    },
  ];

  it("stamps the generator's reason onto branches that stayed uncovered", () => {
    const card = buildScorecard(example('branching.json'), [], {
      now: NOW,
      unsolvable: REAL_UNSOLVABLE,
    });
    expect(find(allBranches(card), 'Route By Tier::case-0').reason).toEqual({
      code: 'unsolvable',
      message: 'rule 0 has no conditions to invert',
      hint: 'Add a condition, or drive this branch from an upstream node instead.',
      source: 'generator',
      generatorCode: 'no-condition',
    });
    // Everything else keeps the plain gap reason.
    expect(find(allBranches(card), 'Route By Tier::case-1').reason?.code).toBe('not-exercised');
  });

  it("treats the generator's not-observable as an exclusion, not a miss", () => {
    const card = buildScorecard(example('branching.json'), [], {
      now: NOW,
      unsolvable: REAL_UNSOLVABLE,
    });
    expect(find(allBranches(card), 'Batch Items::zero-items').status).toBe('excluded');
  });

  it('prefers the root cause: unreachable beats an unsolvable report', () => {
    const card = buildScorecard(buildWorkflowModel(WITH_ORPHAN), [], {
      now: NOW,
      unsolvable: [
        { target: 'Orphan If::true', code: 'no-condition', reason: 'nothing to invert' },
      ],
    });
    expect(find(allBranches(card), 'Orphan If::true')).toMatchObject({
      status: 'unreachable',
      reason: { code: 'no-path-from-trigger' },
    });
  });

  it('drops the reason entirely once a run covers the branch', () => {
    const card = buildScorecard(buildWorkflowModel(WITH_ORPHAN), [EMPTY_RUN], {
      now: NOW,
      mapCovered: covers('Wired If::true'),
      unsolvable: [{ target: 'Wired If::true', code: 'no-condition', reason: 'nothing to invert' }],
    });
    const branch = find(allBranches(card), 'Wired If::true');
    expect(branch.status).toBe('covered');
    expect(branch.reason).toBeUndefined();
  });
});

describe('buildScorecard — the default mapper (#13)', () => {
  /**
   * A trace of the shape `examples/traces/if-branch.json` records against real
   * n8n: the untaken output is an empty slot, not a missing node.
   */
  const TRACE: RunResult = {
    status: 'success',
    finished: true,
    runs: [
      { nodeName: 'Webhook', status: 'success', outputs: [[{ json: { body: {} } }]], itemCount: 1 },
      {
        nodeName: 'Is Active',
        status: 'success',
        outputs: [[{ json: { body: {} } }], []],
        itemCount: 1,
      },
    ],
  };

  it('reads coverage, evidence and detail off a real-shaped trace', () => {
    const card = buildScorecard(example('branching.json'), [{ name: 'happy', result: TRACE }], {
      now: NOW,
    });
    const taken = find(allBranches(card), 'Is Active::true');
    expect(taken).toMatchObject({ status: 'covered', evidence: 'observed', coveredBy: ['happy'] });
    expect(taken.detail).toContain('output 0 emitted');

    const untaken = find(allBranches(card), 'Is Active::false');
    expect(untaken.status).toBe('uncovered');
    expect(untaken.detail).toBe('output 1 emitted nothing');

    expect(card.scenarios[0]?.covered).toEqual(['Is Active::true']);
    expect(card.nodeCounts).toMatchObject({ total: 6, ran: 2 });
  });
});

describe('threshold', () => {
  it('resolves the documented defaults', () => {
    expect(resolveThreshold()).toEqual({ branches: 100, unreachable: 'error', exclude: [] });
    expect(resolveThreshold({ branches: 80, nodes: 50 })).toMatchObject({
      branches: 80,
      nodes: 50,
    });
  });

  it('gates in the right direction', () => {
    const card = (branches: number) =>
      buildScorecard(example('branching.json'), [EMPTY_RUN], {
        now: NOW,
        coverage: { branches },
        mapCovered: covers('Is Active::true', 'Route By Tier::case-0', 'Batch Items::done'),
      });
    expect(card(30).passed).toBe(true);
    const strict = card(40);
    expect(strict.passed).toBe(false);
    expect(strict.failures[0]).toMatchObject({ gate: 'branches', actual: 30, expected: 40 });
  });

  it('compares exact counts, never the rounded percentage', () => {
    expect(meetsPercent(999, 1000, 100)).toBe(false);
    expect(meetsPercent(1000, 1000, 100)).toBe(true);
    expect(meetsPercent(0, 0, 100)).toBe(true);
  });

  it('treats an empty denominator as covered', () => {
    const card = buildScorecard(example('trivial.json'), [], { now: NOW });
    expect(card.forks).toEqual([]);
    expect(card.branchCounts).toMatchObject({ total: 0, coverable: 0, percent: 100 });
    expect(card.passed).toBe(true);
    expect(formatJson(card)).not.toContain('null');
    expect(formatJson(card)).not.toMatch(/NaN/);
  });

  it('gates node coverage only when asked to', () => {
    const counts = { total: 4, ran: 1, percent: 25 };
    const zero = {
      total: 0,
      covered: 0,
      uncovered: 0,
      unreachable: 0,
      excluded: 0,
      coverable: 0,
      percent: 100,
    };
    expect(evaluateThreshold(zero, counts, resolveThreshold()).failures).toEqual([]);
    const gated = evaluateThreshold(zero, counts, resolveThreshold({ nodes: 90 }));
    expect(gated.failures[0]).toMatchObject({ gate: 'nodes', actual: 25, expected: 90 });
  });
});

describe('coverage.exclude', () => {
  it('drops a whole fork by node name', () => {
    const card = buildScorecard(example('branching.json'), [], {
      now: NOW,
      coverage: { exclude: ['Batch Items'] },
    });
    const loop = card.forks[2]!;
    expect(loop.branches.every((b) => b.status === 'excluded')).toBe(true);
    expect(loop.branches.every((b) => b.reason?.code === 'excluded-by-config')).toBe(true);
    expect(card.branchCounts).toMatchObject({ excluded: 5, coverable: 6 });
  });

  it('drops a single branch by key, and says so instead of "not observable"', () => {
    const card = buildScorecard(example('branching.json'), [], {
      now: NOW,
      coverage: { exclude: ['Batch Items::zero-items'] },
    });
    expect(find(allBranches(card), 'Batch Items::zero-items').reason).toMatchObject({
      code: 'excluded-by-config',
      source: 'config',
    });
    expect(card.branchCounts.coverable).toBe(10);
  });
});

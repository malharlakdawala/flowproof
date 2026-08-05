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
import { buildScorecard } from './coverage.js';
import { formatJson, formatPretty, formatScorecard } from './format.js';

const NB = 'n8n-nodes-base.';
const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, '../../../examples/workflows');
const NOW = new Date('2026-01-01T00:00:00.000Z');
const EMPTY_RUN: RunResult = { status: 'success', finished: true, runs: [] };

function example(name: string): WorkflowModel {
  return buildWorkflowModel(JSON.parse(readFileSync(resolve(examples, name), 'utf8')));
}

const WITH_ORPHAN: RawN8nWorkflow = {
  name: 'Orphaned fork',
  nodes: [
    { id: '1', name: 'T', type: `${NB}manualTrigger` },
    { id: '2', name: 'Wired If', type: `${NB}if`, typeVersion: 2, parameters: {} },
    { id: '3', name: 'Orphan If', type: `${NB}if`, typeVersion: 2, parameters: {} },
  ],
  connections: { T: { main: [[{ node: 'Wired If', type: 'main', index: 0 }]] } },
};

/** branching.json with one of its three forks partially covered. */
const partial = () =>
  buildScorecard(example('branching.json'), [EMPTY_RUN], {
    now: NOW,
    source: 'file examples/workflows/branching.json',
    mapCovered: () => new Set(['Is Active::true']),
  });

describe('formatPretty', () => {
  it('emits no escape codes at all when colour is off, and does when it is on', () => {
    // The assertion that catches a hand-rolled second styling layer: core's
    // palette is the only thing that may write an escape code.
    expect(formatPretty(partial(), false)).not.toContain('\x1b');
    expect(formatPretty(partial(), true)).toContain('\x1b[');
  });

  it("follows lint's layout: header, fork blocks, n/m ratios, hint arrows", () => {
    const out = formatPretty(partial(), false);
    expect(out).toContain('FlowProof coverage — Branching — IF + Switch(3) + Loop');
    expect(out).toContain('file examples/workflows/branching.json');
    expect(out).toContain('Is Active (if)');
    expect(out).toContain('1/2');
    // The condition text comes from core's ConditionSpec.description.
    expect(out).toContain('equals "active"');
    expect(out).toContain('↳ ');
  });

  it('bookends with ✓ when the gates pass and ✖ when they do not', () => {
    const failing = formatPretty(partial(), false);
    expect(failing.split('\n').some((l) => l.startsWith('✖'))).toBe(true);

    const clean = buildScorecard(example('branching.json'), [EMPTY_RUN], {
      now: NOW,
      coverage: { branches: 0 },
      mapCovered: () => new Set(),
    });
    expect(
      formatPretty(clean, false)
        .split('\n')
        .some((l) => l.startsWith('✓')),
    ).toBe(true);
  });

  it('never gives an unreachable branch the same badge as a test gap', () => {
    const card = buildScorecard(buildWorkflowModel(WITH_ORPHAN), [], { now: NOW });
    const out = formatPretty(card, false);

    const heading = out.indexOf('Unreachable —');
    expect(heading).toBeGreaterThan(-1);
    // The orphan appears only after the heading; the wired gap only before it.
    expect(out.indexOf('Orphan If')).toBeGreaterThan(heading);
    expect(out.indexOf('Wired If (if)')).toBeLessThan(heading);
    expect(out).toContain('likely a workflow bug');

    const badges = out
      .split('\n')
      .map((l) => l.trim().charAt(0))
      .filter((ch) => ['✓', '✗', '⚠', '–'].includes(ch));
    expect(new Set(badges).has('✗')).toBe(true);
    expect(new Set(badges).has('⚠')).toBe(true);
  });

  it('says so plainly when there is nothing to cover', () => {
    const out = formatPretty(buildScorecard(example('trivial.json'), [], { now: NOW }), false);
    expect(out).toContain('No branches to cover');
    expect(out).not.toContain('(if)');
  });

  it('reports a failed run as a scenario failure, not as a coverage gap', () => {
    const card = buildScorecard(example('trivial.json'), [
      {
        name: 'boom',
        result: {
          status: 'error',
          finished: false,
          runs: [],
          error: { message: 'Code node threw' },
        },
      },
    ]);
    const out = formatPretty(card, false);
    expect(out).toContain('Scenario failures');
    expect(out).toContain('boom: Code node threw');
  });
});

describe('formatJson / formatScorecard', () => {
  it('round-trips the card', () => {
    const card = partial();
    const parsed = JSON.parse(formatJson(card));
    expect(parsed.version).toBe(1);
    expect(parsed.branchCounts.total).toBe(11);
    expect(parsed.forks).toHaveLength(3);
  });

  it('delegates to the two formatters', () => {
    const card = partial();
    expect(formatScorecard(card, 'json')).toBe(formatJson(card));
    expect(formatScorecard(card, 'pretty', false)).toBe(formatPretty(card, false));
  });
});

/**
 * Regressions for defects that passed the whole suite while being wrong. Each
 * asserts the distinction that was collapsed, not just a happy path.
 */
describe('formatPretty regressions', () => {
  const FORK_FREE: RawN8nWorkflow = {
    name: 'no forks',
    nodes: [
      { id: '1', name: 'T', type: `${NB}manualTrigger` },
      { id: '2', name: 'A', type: `${NB}set`, typeVersion: 3, parameters: {} },
      { id: '3', name: 'B', type: `${NB}set`, typeVersion: 3, parameters: {} },
    ],
    connections: {
      T: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
      A: { main: [[{ node: 'B', type: 'main', index: 0 }]] },
    },
  };

  it('does not print a green tick when a fork-free workflow fails the node gate', () => {
    // The early return fired before the summary and before card.failures, so a
    // failing card rendered as `✓ No branches to cover.` while the command
    // exited 1 — in CI logs, a green tick on a red build with no reason given.
    const onlyTriggerRan: RunResult = {
      status: 'success',
      finished: true,
      runs: [{ nodeName: 'T', status: 'success', outputs: [[{ json: {} }]], itemCount: 1 }],
    };
    const card = buildScorecard(buildWorkflowModel(FORK_FREE), [onlyTriggerRan], {
      now: NOW,
      coverage: { nodes: 100 },
    });
    const out = formatPretty(card, false);

    expect(card.passed).toBe(false);
    expect(out).not.toContain('✓ No branches to cover.');
    expect(out).toContain('No branches to cover.');
    // The reason the run failed now survives to the reader.
    expect(out).toContain('node coverage');
    expect(out.split('\n').some((l) => l.startsWith('✖'))).toBe(true);
    expect(out.split('\n').some((l) => l.startsWith('✓'))).toBe(false);
  });

  it('marks an inferred verdict differently from an observed one', () => {
    // #13's whole point is that a filter drop or a loop's item count is deduced
    // by arithmetic while an output slot is read straight off the trace. Core
    // and the scorecard model both carry that; the renderer used to drop it, so
    // both got an identical green ✓.
    //
    // `Batch Items` dispatching 3 items on its loop slot makes `loop` observed
    // (the slot held items) and `many-items` inferred (a count, not a route).
    const loopRan: RunResult = {
      status: 'success',
      finished: true,
      runs: [
        {
          nodeName: 'Batch Items',
          status: 'success',
          outputs: [[], [{ json: {} }, { json: {} }, { json: {} }]],
          itemCount: 3,
        },
      ],
    };
    const card = buildScorecard(example('branching.json'), [loopRan], { now: NOW });
    const lines = formatPretty(card, false)
      .split('\n')
      .map((l) => l.trim());

    const many = lines.find((l) => l.startsWith('✓ many items'));
    const loop = lines.find((l) => l.startsWith('✓ loop'));
    expect(many).toBeDefined();
    expect(loop).toBeDefined();
    expect(many).toContain('inferred');
    expect(loop).not.toContain('inferred');
  });
});

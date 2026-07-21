import { describe, it, expect } from 'vitest';
import { buildWorkflowModel, WorkflowValidationError } from './model.js';
import type { RawN8nWorkflow } from './types.js';

const NB = 'n8n-nodes-base.';

/** A workflow with a trigger → IF → (Switch of 3) and one HTTP node with error output. */
function sampleWorkflow(): RawN8nWorkflow {
  return {
    id: 'wf1',
    name: 'Sample',
    nodes: [
      { id: '1', name: 'Trigger', type: `${NB}manualTrigger`, typeVersion: 1 },
      {
        id: '2',
        name: 'If Active',
        type: `${NB}if`,
        typeVersion: 2,
        parameters: {
          conditions: {
            conditions: [
              {
                leftValue: '={{$json.status}}',
                rightValue: 'active',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
          },
        },
      },
      {
        id: '3',
        name: 'Route',
        type: `${NB}switch`,
        typeVersion: 3,
        parameters: { rules: { values: [{}, {}, {}] } },
      },
      {
        id: '4',
        name: 'Call API',
        type: `${NB}httpRequest`,
        typeVersion: 4,
        onError: 'continueErrorOutput',
        parameters: { url: '={{$json.endpoint}}' },
      },
      { id: '5', name: 'Set Result', type: `${NB}set`, typeVersion: 3, parameters: {} },
    ],
    connections: {
      Trigger: { main: [[{ node: 'If Active', type: 'main', index: 0 }]] },
      'If Active': {
        main: [
          [{ node: 'Route', type: 'main', index: 0 }],
          [{ node: 'Set Result', type: 'main', index: 0 }],
        ],
      },
      Route: {
        main: [
          [{ node: 'Call API', type: 'main', index: 0 }],
          [{ node: 'Set Result', type: 'main', index: 0 }],
          [{ node: 'Set Result', type: 'main', index: 0 }],
        ],
      },
    },
  };
}

describe('buildWorkflowModel', () => {
  it('parses nodes with purity and trigger classification', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    expect(m.name).toBe('Sample');
    expect(m.nodes).toHaveLength(5);
    expect(m.getNode('Call API')?.purity).toBe('impure');
    expect(m.getNode('Set Result')?.purity).toBe('pure');
    expect(m.getNode('If Active')?.purity).toBe('pure');
    expect(m.triggers.map((t) => t.name)).toEqual(['Trigger']);
  });

  it('indexes nodes by both id and name', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    expect(m.getNode('4')?.name).toBe('Call API');
    expect(m.getNode('Call API')?.id).toBe('4');
  });

  it('builds typed edges preserving output index', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    const ifEdges = m.edges.filter((e) => e.from === 'If Active');
    expect(ifEdges).toHaveLength(2);
    expect(ifEdges.find((e) => e.fromOutputIndex === 0)?.to).toBe('Route'); // true
    expect(ifEdges.find((e) => e.fromOutputIndex === 1)?.to).toBe('Set Result'); // false
  });

  it('discovers IF, Switch, and error forks with correct branch counts', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    const ifFork = m.forks.find((f) => f.nodeName === 'If Active');
    expect(ifFork?.kind).toBe('if');
    expect(ifFork?.branches.map((b) => b.id)).toEqual(['true', 'false']);

    const sw = m.forks.find((f) => f.nodeName === 'Route');
    expect(sw?.kind).toBe('switch');
    expect(sw?.branches).toHaveLength(3);

    const err = m.forks.find((f) => f.nodeName === 'Call API' && f.kind === 'error');
    expect(err?.branches.map((b) => b.id)).toEqual(['error']);
  });

  it('extracts IF condition metadata', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    const ifFork = m.forks.find((f) => f.nodeName === 'If Active')!;
    const trueBranch = ifFork.branches.find((b) => b.id === 'true')!;
    expect(trueBranch.condition?.operator).toBe('equals');
    expect(trueBranch.condition?.value).toBe('active');
  });

  it('extracts expressions and referenced fields', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    const apiExpr = m.expressions.find((e) => e.nodeName === 'Call API');
    expect(apiExpr?.parameterPath).toBe('url');
    expect(apiExpr?.referencedFields).toContain('$json.endpoint');
  });

  it('computes downstream and upstream reachability', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    expect(m.downstreamOf('Trigger').map((n) => n.name)).toEqual(
      expect.arrayContaining(['If Active', 'Route', 'Call API', 'Set Result']),
    );
    expect(m.upstreamOf('Call API').map((n) => n.name)).toEqual(
      expect.arrayContaining(['Route', 'If Active', 'Trigger']),
    );
  });

  it('enumerates paths from trigger to a fork branch', () => {
    const m = buildWorkflowModel(sampleWorkflow());
    const sw = m.forks.find((f) => f.nodeName === 'Route')!;
    const paths = m.pathsToBranch(sw, 'case-0');
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(p[0]?.name).toBe('Trigger');
      expect(p[p.length - 1]?.name).toBe('Route');
    }
  });

  it('records pinData when present', () => {
    const wf = sampleWorkflow();
    wf.pinData = { 'Call API': [{ json: { ok: true } }] };
    const m = buildWorkflowModel(wf);
    expect(m.pinData).toBeDefined();
    expect(m.pinData?.['Call API']).toHaveLength(1);
  });

  it('treats unknown node types as impure', () => {
    const m = buildWorkflowModel({
      name: 'x',
      nodes: [{ id: '1', name: 'Weird', type: 'community.someUnknownNode' }],
      connections: {},
    });
    expect(m.getNode('Weird')?.purity).toBe('unknown');
  });

  it('throws a clear error on missing nodes array', () => {
    expect(() => buildWorkflowModel({ name: 'x' } as RawN8nWorkflow)).toThrow(
      WorkflowValidationError,
    );
  });

  it('throws on duplicate node names', () => {
    expect(() =>
      buildWorkflowModel({
        name: 'x',
        nodes: [
          { id: '1', name: 'Dup', type: `${NB}set` },
          { id: '2', name: 'Dup', type: `${NB}set` },
        ],
      }),
    ).toThrow(/Duplicate node names/);
  });

  it('discovers loop forks with cardinality targets', () => {
    const m = buildWorkflowModel({
      name: 'loop',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Batch', type: `${NB}splitInBatches`, typeVersion: 3 },
      ],
      connections: { T: { main: [[{ node: 'Batch', type: 'main', index: 0 }]] } },
    });
    const loop = m.forks.find((f) => f.kind === 'loop')!;
    expect(loop.branches.map((b) => b.id)).toEqual(
      expect.arrayContaining(['done', 'loop', 'zero-items', 'one-item', 'many-items']),
    );
  });
});

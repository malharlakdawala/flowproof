import { describe, it, expect } from 'vitest';
import { buildWorkflowModel, type RawN8nWorkflow } from '@malharlakdawala/flowproof-core';
import { compileWorkflow, assertCompiled, UnmockedNodesError, type FixtureSet } from './compile.js';

const NB = 'n8n-nodes-base.';

/** Trigger → HTTP (impure) → Set, with the Set reading the HTTP node by name. */
function ioWorkflow(): RawN8nWorkflow {
  return {
    id: 'wf1',
    name: 'Fetch and use',
    nodes: [
      { id: 't', name: 'Trigger', type: `${NB}manualTrigger`, typeVersion: 1 },
      {
        id: 'h',
        name: 'Fetch Customer',
        type: `${NB}httpRequest`,
        typeVersion: 4.2,
        position: [440, 300],
        parameters: { url: 'https://api.example.com/customers/1' },
        credentials: { httpHeaderAuth: { id: 'cred1', name: 'API key' } },
        retryOnFail: true,
        maxTries: 3,
      },
      {
        id: 's',
        name: 'Use Customer',
        type: `${NB}set`,
        typeVersion: 3.4,
        parameters: {
          assignments: {
            assignments: [{ id: 'a', name: 'email', type: 'string', value: '={{ $json.email }}' }],
          },
        },
      },
    ],
    connections: {
      Trigger: { main: [[{ node: 'Fetch Customer', type: 'main', index: 0 }]] },
      'Fetch Customer': { main: [[{ node: 'Use Customer', type: 'main', index: 0 }]] },
    },
    pinData: { 'Fetch Customer': [{ json: { email: 'stale@example.com' } }] },
  };
}

const fixtures: FixtureSet = {
  'Fetch Customer': [{ json: { email: 'fixture@example.com', plan: 'pro' } }],
};

describe('compileWorkflow', () => {
  it('replaces impure nodes with a Code emitter, preserving the node name', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow, compiledNodes } = compileWorkflow(model, fixtures);

    expect(compiledNodes).toEqual(['Fetch Customer']);
    const node = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!;
    expect(node.type).toBe(`${NB}code`);
    expect(node.typeVersion).toBe(2);
    expect(node.parameters!.mode).toBe('runOnceForAllItems');
    expect(node.parameters!.jsCode).toContain('fixture@example.com');
  });

  it('leaves pure nodes and the graph untouched so expressions still resolve', () => {
    const source = ioWorkflow();
    const model = buildWorkflowModel(source);
    const { workflow } = compileWorkflow(model, fixtures);

    // Connections are keyed by node name; preserving names means no rewiring.
    expect(workflow.connections).toEqual(source.connections);
    expect(workflow.nodes!.map((n) => n.name)).toEqual(source.nodes!.map((n) => n.name));
    const set = workflow.nodes!.find((n) => n.name === 'Use Customer')!;
    expect(set).toEqual(source.nodes!.find((n) => n.name === 'Use Customer'));
  });

  it('preserves id and position so the artifact stays diffable', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow } = compileWorkflow(model, fixtures);
    const node = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!;
    expect(node.id).toBe('h');
    expect(node.position).toEqual([440, 300]);
  });

  it('strips credentials and retry config from compiled nodes', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow } = compileWorkflow(model, fixtures);
    const node = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!;
    expect(node.credentials).toBeUndefined();
    expect(node.retryOnFail).toBeUndefined();
    expect(node.maxTries).toBeUndefined();
  });

  it('drops pinData, which the CLI path ignores anyway', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow } = compileWorkflow(model, fixtures);
    expect(workflow.pinData).toBeUndefined();
  });

  it('gives the artifact a synthetic id so import cannot clobber the real workflow', () => {
    const model = buildWorkflowModel(ioWorkflow());
    expect(compileWorkflow(model, fixtures).workflow.id).toBe('flowproof-wf1');
    expect(compileWorkflow(model, fixtures, { workflowId: 'run-7' }).workflow.id).toBe('run-7');
  });

  it('does not mutate the source workflow', () => {
    const source = ioWorkflow();
    const before = JSON.stringify(source);
    compileWorkflow(buildWorkflowModel(source), fixtures);
    expect(JSON.stringify(source)).toBe(before);
  });

  describe('fixture shapes', () => {
    it('accepts a bare object as a single item', () => {
      const model = buildWorkflowModel(ioWorkflow());
      const { workflow } = compileWorkflow(model, { 'Fetch Customer': { email: 'a@b.c' } });
      const code = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.parameters!
        .jsCode as string;
      expect(JSON.parse(code.replace(/^return /, '').replace(/;$/, ''))).toEqual([
        { json: { email: 'a@b.c' } },
      ]);
    });

    it('wraps bare array payloads that omit the { json } envelope', () => {
      const model = buildWorkflowModel(ioWorkflow());
      const { workflow } = compileWorkflow(model, {
        'Fetch Customer': [{ id: 1 }, { id: 2 }] as never,
      });
      const code = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.parameters!
        .jsCode as string;
      expect(JSON.parse(code.replace(/^return /, '').replace(/;$/, ''))).toEqual([
        { json: { id: 1 } },
        { json: { id: 2 } },
      ]);
    });

    it('preserves nested objects and arrays', () => {
      const model = buildWorkflowModel(ioWorkflow());
      const nested = { json: { a: { b: { c: [1, 2] } }, empty: [] } };
      const { workflow } = compileWorkflow(model, { 'Fetch Customer': [nested] });
      const code = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.parameters!
        .jsCode as string;
      expect(JSON.parse(code.replace(/^return /, '').replace(/;$/, ''))).toEqual([nested]);
    });

    it('compiles an $error fixture to a throwing node', () => {
      const model = buildWorkflowModel(ioWorkflow());
      const { workflow } = compileWorkflow(model, {
        'Fetch Customer': { $error: { message: '503 Service Unavailable' } },
      });
      const code = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.parameters!
        .jsCode as string;
      expect(code).toBe('throw new Error("503 Service Unavailable");');
    });

    it('escapes error messages rather than interpolating them into source', () => {
      const model = buildWorkflowModel(ioWorkflow());
      const { workflow } = compileWorkflow(model, {
        'Fetch Customer': { $error: { message: '"); process.exit(1); //' } },
      });
      const code = workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.parameters!
        .jsCode as string;
      expect(code).toBe('throw new Error("\\"); process.exit(1); //");');
    });
  });

  describe('the unmocked guard', () => {
    it('throws when an impure node has no fixture', () => {
      const model = buildWorkflowModel(ioWorkflow());
      expect(() => compileWorkflow(model, {})).toThrow(UnmockedNodesError);
    });

    it('names every unmocked node at once, not just the first', () => {
      const wf = ioWorkflow();
      wf.nodes!.push({ id: 'x', name: 'Send Slack', type: `${NB}slack`, typeVersion: 2 });
      const model = buildWorkflowModel(wf);
      try {
        compileWorkflow(model, {});
        expect.unreachable('should have thrown');
      } catch (err) {
        const e = err as UnmockedNodesError;
        expect(e.nodes.map((n) => n.name).sort()).toEqual(['Fetch Customer', 'Send Slack']);
        expect(e.message).toContain('Fetch Customer');
        expect(e.message).toContain('Send Slack');
      }
    });

    it('treats unknown node types as impure and requires a fixture', () => {
      const wf = ioWorkflow();
      wf.nodes!.push({ id: 'u', name: 'Mystery', type: 'some-community.node', typeVersion: 1 });
      const model = buildWorkflowModel(wf);
      expect(() => compileWorkflow(model, fixtures)).toThrow(/Mystery/);
    });

    it('does not require a fixture for a disabled impure node', () => {
      const wf = ioWorkflow();
      wf.nodes!.push({
        id: 'd',
        name: 'Disabled Slack',
        type: `${NB}slack`,
        typeVersion: 2,
        disabled: true,
      });
      const model = buildWorkflowModel(wf);
      expect(() => compileWorkflow(model, fixtures)).not.toThrow();
    });
  });
});

describe('assertCompiled', () => {
  it('passes for a correctly compiled workflow', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow } = compileWorkflow(model, fixtures);
    expect(() => assertCompiled(workflow)).not.toThrow();
  });

  it('catches an impure node that survived compilation', () => {
    const model = buildWorkflowModel(ioWorkflow());
    expect(() => assertCompiled(model.raw)).toThrow(/still n8n-nodes-base\.httpRequest/);
  });

  it('catches leftover credentials', () => {
    const model = buildWorkflowModel(ioWorkflow());
    const { workflow } = compileWorkflow(model, fixtures);
    workflow.nodes!.find((n) => n.name === 'Fetch Customer')!.credentials = {
      httpHeaderAuth: { id: 'cred1' },
    };
    expect(() => assertCompiled(workflow)).toThrow(/still carries credentials/);
  });
});

describe('trigger compilation', () => {
  it('injects a manual trigger when the real trigger cannot start a CLI run', () => {
    // `n8n execute` only starts from manualTrigger / executeWorkflowTrigger /
    // manualChatTrigger. A schedule-triggered workflow would otherwise fail
    // with "Missing node to start execution".
    const wf: RawN8nWorkflow = {
      id: 'sched',
      name: 'Scheduled',
      nodes: [
        { id: 'sc', name: 'Every Hour', type: `${NB}scheduleTrigger`, typeVersion: 1 },
        { id: 'n', name: 'Work', type: `${NB}noOp`, typeVersion: 1 },
      ],
      connections: { 'Every Hour': { main: [[{ node: 'Work', type: 'main', index: 0 }]] } },
    };
    const { workflow, compiledTriggers, startNode } = compileWorkflow(buildWorkflowModel(wf), {});

    expect(compiledTriggers).toEqual(['Every Hour']);
    expect(startNode).toBe('__flowproof_start__');
    expect(workflow.nodes![0].type).toBe(`${NB}manualTrigger`);
    expect(workflow.connections!['__flowproof_start__']).toEqual({
      main: [[{ node: 'Every Hour', type: 'main', index: 0 }]],
    });
    // The trigger keeps its name so $node["Every Hour"] still resolves.
    expect(workflow.nodes!.find((n) => n.name === 'Every Hour')!.type).toBe(`${NB}code`);
  });

  it('leaves an already-startable trigger alone', () => {
    const wf: RawN8nWorkflow = {
      id: 'man',
      name: 'Manual',
      nodes: [
        { id: 'm', name: 'When clicked', type: `${NB}manualTrigger`, typeVersion: 1 },
        { id: 'n', name: 'Work', type: `${NB}noOp`, typeVersion: 1 },
      ],
      connections: { 'When clicked': { main: [[{ node: 'Work', type: 'main', index: 0 }]] } },
    };
    const { workflow, compiledTriggers, startNode } = compileWorkflow(buildWorkflowModel(wf), {});
    expect(compiledTriggers).toEqual([]);
    expect(startNode).toBeUndefined();
    expect(workflow.nodes!.find((n) => n.name === 'When clicked')!.type).toBe(`${NB}manualTrigger`);
  });

  it('emits the supplied trigger input', () => {
    const wf: RawN8nWorkflow = {
      id: 'hook',
      name: 'Hooked',
      nodes: [{ id: 'w', name: 'Webhook', type: `${NB}webhook`, typeVersion: 2 }],
      connections: {},
    };
    const { workflow } = compileWorkflow(
      buildWorkflowModel(wf),
      {},
      {
        triggerInput: [{ json: { body: { orderId: 7 } } }],
      },
    );
    const code = workflow.nodes!.find((n) => n.name === 'Webhook')!.parameters!.jsCode as string;
    expect(code).toContain('"orderId":7');
  });

  it('drives root nodes directly when there is no trigger at all', () => {
    const wf: RawN8nWorkflow = {
      id: 'frag',
      name: 'Fragment',
      nodes: [
        { id: 'a', name: 'A', type: `${NB}noOp`, typeVersion: 1 },
        { id: 'b', name: 'B', type: `${NB}noOp`, typeVersion: 1 },
      ],
      connections: { A: { main: [[{ node: 'B', type: 'main', index: 0 }]] } },
    };
    const { workflow, compiledTriggers, startNode } = compileWorkflow(buildWorkflowModel(wf), {});
    expect(compiledTriggers).toEqual([]);
    expect(startNode).toBe('__flowproof_start__');
    // A is the only root; B has an incoming edge and must not be driven directly.
    expect(workflow.connections!['__flowproof_start__']).toEqual({
      main: [[{ node: 'A', type: 'main', index: 0 }]],
    });
  });
});

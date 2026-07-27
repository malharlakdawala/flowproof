import { describe, it, expect } from 'vitest';
import { buildWorkflowModel, type RawN8nWorkflow } from '@malharlakdawala/flowproof-core';
import { fieldContracts, scaffoldFixtures, unfilledFixtures } from './contracts.js';
import { compileWorkflow } from './compile.js';

const NB = 'n8n-nodes-base.';

/** Webhook → HTTP lookup → IF → Slack. Mixes $json and $node[…] references. */
function workflow(): RawN8nWorkflow {
  return {
    id: 'w',
    name: 'Contracts',
    nodes: [
      { id: 'w1', name: 'Hook', type: `${NB}webhook`, typeVersion: 2 },
      { id: 'h1', name: 'Lookup', type: `${NB}httpRequest`, typeVersion: 4.2 },
      {
        id: 'if1',
        name: 'Is VIP',
        type: `${NB}if`,
        typeVersion: 2,
        parameters: {
          conditions: {
            conditions: [
              {
                // bare $json — refers to whatever feeds this node
                leftValue: '={{ $json.tier }}',
                rightValue: 'vip',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
          },
        },
      },
      {
        id: 's1',
        name: 'Notify',
        type: `${NB}slack`,
        typeVersion: 2.2,
        parameters: {
          // explicit node reference, including a nested path
          text: '={{ $node["Lookup"].json.name }} <{{ $node["Lookup"].json.contact.email }}>',
        },
      },
    ],
    connections: {
      Hook: { main: [[{ node: 'Lookup', type: 'main', index: 0 }]] },
      Lookup: { main: [[{ node: 'Is VIP', type: 'main', index: 0 }]] },
      'Is VIP': { main: [[{ node: 'Notify', type: 'main', index: 0 }]] },
    },
  };
}

describe('fieldContracts', () => {
  it('attributes explicit $node[...] references to the named node', () => {
    const contracts = fieldContracts(buildWorkflowModel(workflow()));
    expect([...contracts.get('Lookup')!].sort()).toEqual(['contact.email', 'name', 'tier']);
  });

  it('attributes bare $json to the upstream node, not the one holding it', () => {
    // "Is VIP" reads $json.tier, but "Lookup" is what has to produce it.
    // Missing this leaves the most common expression form unattributed.
    const contracts = fieldContracts(buildWorkflowModel(workflow()));
    expect(contracts.get('Lookup')!.has('tier')).toBe(true);
    expect(contracts.has('Is VIP')).toBe(false);
  });

  it('normalizes bracket access to dotted paths', () => {
    const wf = workflow();
    wf.nodes![3]!.parameters = { text: '={{ $node["Lookup"].json["contact"]["email"] }}' };
    const contracts = fieldContracts(buildWorkflowModel(wf));
    expect(contracts.get('Lookup')!.has('contact.email')).toBe(true);
  });
});

describe('scaffoldFixtures', () => {
  it('covers every node needing a fixture and nothing else', () => {
    const fixtures = scaffoldFixtures(buildWorkflowModel(workflow()));
    expect(Object.keys(fixtures).sort()).toEqual(['Lookup', 'Notify']);
    // "Is VIP" is pure control flow, and the webhook is a registered-pure
    // trigger that the compiler handles via triggerInput, not a fixture.
    expect(fixtures['Is VIP']).toBeUndefined();
    expect(fixtures['Hook']).toBeUndefined();
  });

  it('expands dotted paths into nested placeholder objects', () => {
    const fixtures = scaffoldFixtures(buildWorkflowModel(workflow()));
    expect(fixtures['Lookup']).toEqual([
      {
        json: {
          tier: 'TODO:tier',
          name: 'TODO:name',
          contact: { email: 'TODO:contact.email' },
        },
      },
    ]);
  });

  it('marks nodes with no detectable contract', () => {
    const fixtures = scaffoldFixtures(buildWorkflowModel(workflow()));
    expect(fixtures['Notify']).toEqual([{ json: { TODO: 'no fields detected' } }]);
  });

  it('satisfies the compiler guard as-is', () => {
    // The whole "fill this in and re-run" loop depends on the scaffold covering
    // every node the compiler demands — otherwise the second run still fails.
    const model = buildWorkflowModel(workflow());
    expect(() => compileWorkflow(model, scaffoldFixtures(model))).not.toThrow();
  });
});

describe('unfilledFixtures', () => {
  it('flags untouched placeholders', () => {
    const fixtures = scaffoldFixtures(buildWorkflowModel(workflow()));
    expect(unfilledFixtures(fixtures).sort()).toEqual(['Lookup', 'Notify']);
  });

  it('goes quiet once real values are in', () => {
    expect(
      unfilledFixtures({
        Lookup: [{ json: { name: 'Acme', contact: { email: 'a@b.c' } } }],
      }),
    ).toEqual([]);
  });

  it('finds a placeholder nested inside an object', () => {
    expect(
      unfilledFixtures({ Lookup: [{ json: { contact: { email: 'TODO:contact.email' } } }] }),
    ).toEqual(['Lookup']);
  });
});

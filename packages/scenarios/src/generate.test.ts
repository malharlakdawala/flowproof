import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflowModel, type RawN8nWorkflow } from '@malharlakdawala/flowproof-core';
import { assertCompiled, compileWorkflow } from '@malharlakdawala/flowproof-mock';
import { compileOptionsFor, generateScenarios } from './generate.js';
import type { UnsolvableCode } from './types.js';

const NB = 'n8n-nodes-base.';
const EXAMPLES = join(__dirname, '../../../examples/workflows');

/** Read-only: these tests never write next to a source workflow. */
const example = (name: string) =>
  buildWorkflowModel(
    JSON.parse(readFileSync(join(EXAMPLES, `${name}.json`), 'utf8')) as RawN8nWorkflow,
  );

const inline = (raw: RawN8nWorkflow) => buildWorkflowModel(raw);

/** `branchId → code`, for asserting a whole unsolvable set at once. */
const codes = (result: { unsolvable: { target: string; code: UnsolvableCode }[] }) =>
  Object.fromEntries(result.unsolvable.map((u) => [u.target, u.code]));

const reasonOf = (
  result: { unsolvable: { target: string; reason: string }[] },
  target: string,
): string => result.unsolvable.find((u) => u.target === target)?.reason ?? '(no such target)';

/** A v2 condition group. */
const when = (conditions: unknown[], combinator?: string) => ({
  conditions: { conditions, ...(combinator ? { combinator } : {}) },
});

const webhook = { id: 't', name: 'Webhook', type: `${NB}webhook`, typeVersion: 2, parameters: {} };

// ---------------------------------------------------------------------------
// examples/workflows/branching.json — the reference workflow for #14
// ---------------------------------------------------------------------------

describe('generateScenarios — branching.json', () => {
  const model = example('branching');
  const result = generateScenarios(model);

  it('discovers the whole fork inventory', () => {
    // Asserted explicitly so a change in core's forks.ts shows up here rather
    // than as a mysterious shift in a coverage percentage.
    expect(model.forks.map((f) => `${f.nodeName}:${f.kind}`)).toEqual([
      'Is Active:if',
      'Route By Tier:switch',
      'Batch Items:loop',
    ]);
    expect(result.allTargets).toEqual([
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

  it('never silently skips a branch', () => {
    const claimed = result.scenarios.flatMap((s) => s.targets);
    const refused = result.unsolvable.map((u) => u.target);
    expect(new Set([...claimed, ...refused])).toEqual(new Set(result.allTargets));
    // Disjoint, and no target claimed twice.
    expect(claimed.filter((t) => refused.includes(t))).toEqual([]);
    expect(new Set(claimed).size).toBe(claimed.length);
  });

  it('claims exactly the six solvable branches', () => {
    expect(new Set(result.scenarios.flatMap((s) => s.targets))).toEqual(
      new Set([
        'Is Active::true',
        'Is Active::false',
        'Batch Items::done',
        'Batch Items::loop',
        'Batch Items::one-item',
        'Batch Items::many-items',
      ]),
    );
  });

  it('reports the five it cannot solve, with a stable code each', () => {
    expect(codes(result)).toEqual({
      // rules.values here is [{outputKey:'vip'}, …] — no conditions to invert.
      'Route By Tier::case-0': 'no-condition',
      'Route By Tier::case-1': 'no-condition',
      'Route By Tier::case-2': 'no-condition',
      'Route By Tier::fallback': 'no-condition',
      'Batch Items::zero-items': 'not-observable',
    });
    expect(reasonOf(result, 'Route By Tier::case-1')).toBe('rule 1 has no conditions to invert');
    expect(reasonOf(result, 'Route By Tier::fallback')).toContain(
      'the fallback cannot be inverted',
    );
    expect(reasonOf(result, 'Batch Items::zero-items')).toBe(
      'no input produces an empty batch, so this is unobservable',
    );
  });

  it('keeps every reason fit for a report column', () => {
    // The contract a scorecard renders as `unsolvable: <reason>`.
    for (const u of result.unsolvable) {
      expect(u.reason.length, u.reason).toBeLessThanOrEqual(70);
      expect(u.reason, u.reason).not.toMatch(/\.$/);
      expect(u.reason, u.reason).not.toMatch(/^[A-Z]/);
      expect(u.hint).toBeTruthy();
    }
  });

  it('merges six branches into three runs, with pinned inputs', () => {
    expect(result.scenarios.map((s) => s.name)).toEqual([
      'is-active-true',
      'is-active-false',
      'batch-items-many-items',
    ]);

    const [active, inactive, many] = result.scenarios;
    expect(active!.targets).toEqual([
      'Is Active::true',
      'Batch Items::done',
      'Batch Items::loop',
      'Batch Items::one-item',
    ]);
    expect(active!.triggerInput).toEqual([{ json: { body: { status: 'active' } } }]);

    expect(inactive!.targets).toEqual(['Is Active::false']);
    expect(inactive!.triggerInput).toEqual([{ json: { body: { status: 'active_flowproof' } } }]);

    // A different item count cannot share a run with one-item, so it splits off.
    expect(many!.targets).toEqual(['Batch Items::many-items']);
    expect(many!.triggerInput).toEqual([
      { json: { body: { status: 'active' } } },
      { json: { body: { status: 'active' } } },
      { json: { body: { status: 'active' } } },
    ]);
  });

  it('honours manyItems', () => {
    const five = generateScenarios(model, { manyItems: 5 });
    const many = five.scenarios.find((s) => s.targets.includes('Batch Items::many-items'));
    expect(many?.triggerInput).toHaveLength(5);
  });

  it('propagates the prerequisite that reaches the loop, and admits what it cannot pin', () => {
    // The only path to Batch Items leaves Is Active by slot 0, so a loop
    // scenario has to satisfy the IF as well.
    const loop = result.scenarios.find((s) => s.targets.includes('Batch Items::many-items'))!;
    expect(loop.triggerInput[0]!.json).toEqual({ body: { status: 'active' } });
    // Route By Tier reaches Batch Items from slots 0, 1 and 2, so the graph does
    // not say which of its branches was taken. That caveat has to be visible.
    for (const s of [result.scenarios[0]!, loop]) {
      expect(s.notes).toEqual([
        '"Route By Tier" reaches "Batch Items" from several outputs, so no branch of it is required',
      ]);
    }
    expect(result.scenarios[1]!.notes).toEqual([]);
  });

  it('invents no fixtures for an all-pure workflow', () => {
    for (const s of result.scenarios) expect(s.fixtures).toEqual({});
  });

  it('produces output the mock compiler actually accepts', () => {
    const expected = ['"status":"active"', '"status":"active_flowproof"', '"status":"active"'];
    result.scenarios.forEach((s, i) => {
      const { workflow } = compileWorkflow(model, s.fixtures, compileOptionsFor(s, 'Branching'));
      expect(() => assertCompiled(workflow)).not.toThrow();
      // The id becomes `${id}.json` in LocalSession.load.
      expect(workflow.id).toMatch(/^[A-Za-z0-9_-]+$/);
      const emitter = workflow.nodes!.find((n) => n.name === 'Webhook')!;
      const jsCode = String(emitter.parameters!.jsCode);
      expect(jsCode).toContain(expected[i]!);
      expect(jsCode.split('"json"').length - 1).toBe(s.triggerInput.length);
    });
  });

  it('is deterministic', () => {
    expect(generateScenarios(model)).toEqual(generateScenarios(example('branching')));
  });
});

// ---------------------------------------------------------------------------
// The other shipped examples
// ---------------------------------------------------------------------------

describe('generateScenarios — buggy.json', () => {
  const model = example('buggy');
  const result = generateScenarios(model);

  it('inverts a unary operator both ways', () => {
    expect(result.unsolvable).toEqual([]);
    const [yes, no] = result.scenarios;
    // rightValue is "" here and must not be read as an operand.
    expect(yes!.triggerInput).toEqual([
      { json: { body: { user: { profile: { email: 'flowproof' } } } } },
    ]);
    expect(no!.triggerInput).toEqual([{ json: { body: { user: { profile: { email: '' } } } } }]);
  });

  it('covers the wired error output with an $error fixture', () => {
    const withError = result.scenarios.find((s) => s.targets.includes('Send Email::error'))!;
    expect(withError.fixtures['Send Email']).toEqual({
      $error: { message: 'FlowProof forced "Send Email" to fail' },
    });
  });

  it('fills the impure nodes so compilation cannot throw UnmockedNodesError', () => {
    // The difference between a usable generator and one that always errors.
    for (const s of result.scenarios) {
      expect(Object.keys(s.fixtures).sort()).toEqual(['Call External API', 'Send Email']);
      expect(() => compileWorkflow(model, s.fixtures, compileOptionsFor(s))).not.toThrow();
    }
  });
});

describe('generateScenarios — trivial.json', () => {
  it('still yields one runnable input when there are no forks', () => {
    const result = generateScenarios(example('trivial'));
    expect(result.allTargets).toEqual([]);
    expect(result.unsolvable).toEqual([]);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({
      name: 'default',
      targets: [],
      triggerInput: [{ json: {} }],
      fixtures: {},
    });
  });
});

// ---------------------------------------------------------------------------
// Cases the shipped examples cannot express. Inline, so no shared example file
// has to change (branching.json is also read by the CLI and lint suites).
// ---------------------------------------------------------------------------

describe('generateScenarios — owner writability decides solvability', () => {
  it('refuses a condition on a pure computing node, naming the node', () => {
    const result = generateScenarios(
      inline({
        name: 'code-then-if',
        nodes: [
          webhook,
          { id: 'c', name: 'Transform', type: `${NB}code`, typeVersion: 2, parameters: {} },
          {
            id: 'i',
            name: 'Check',
            type: `${NB}if`,
            typeVersion: 2,
            parameters: when([
              {
                leftValue: '={{$json.computed}}',
                rightValue: 'yes',
                operator: { type: 'string', operation: 'equals' },
              },
            ]),
          },
        ],
        connections: {
          Webhook: { main: [[{ node: 'Transform', type: 'main', index: 0 }]] },
          Transform: { main: [[{ node: 'Check', type: 'main', index: 0 }]] },
        },
      }),
    );
    expect(codes(result)).toEqual({
      'Check::true': 'not-writable',
      'Check::false': 'not-writable',
    });
    expect(reasonOf(result, 'Check::true')).toBe('"Transform" is a code node, which runs for real');
    // Nothing is coverable, but a smoke run is still handed back.
    expect(result.scenarios.map((s) => s.name)).toEqual(['default']);
  });

  it('refuses a manual trigger, whose triggerInput compileWorkflow discards', () => {
    const result = generateScenarios(
      inline({
        name: 'manual',
        nodes: [
          { id: 'm', name: 'When clicked', type: `${NB}manualTrigger`, typeVersion: 1 },
          {
            id: 'i',
            name: 'Check',
            type: `${NB}if`,
            typeVersion: 2,
            parameters: when([
              {
                leftValue: '={{$json.status}}',
                rightValue: 'ok',
                operator: { type: 'string', operation: 'equals' },
              },
            ]),
          },
        ],
        connections: { 'When clicked': { main: [[{ node: 'Check', type: 'main', index: 0 }]] } },
      }),
    );
    expect(codes(result)).toEqual({
      'Check::true': 'not-writable',
      'Check::false': 'not-writable',
    });
    expect(reasonOf(result, 'Check::false')).toBe(
      'the CLI starts from "When clicked", so its output cannot be set',
    );
  });

  it('refuses multi-condition groups and computed left-hand sides', () => {
    const ifNode = (name: string, parameters: Record<string, unknown>) => ({
      id: name,
      name,
      type: `${NB}if`,
      typeVersion: 2,
      parameters,
    });
    const eq = (left: string) => ({
      leftValue: left,
      rightValue: 'x',
      operator: { type: 'string', operation: 'equals' },
    });
    const result = generateScenarios(
      inline({
        name: 'refusals',
        nodes: [
          webhook,
          ifNode('Both', when([eq('={{$json.a}}'), eq('={{$json.b}}')], 'and')),
          ifNode('Derived', when([eq('={{$json.a + 1}}')])),
        ],
        connections: {
          Webhook: {
            main: [
              [
                { node: 'Both', type: 'main', index: 0 },
                { node: 'Derived', type: 'main', index: 0 },
              ],
            ],
          },
        },
      }),
    );
    expect(codes(result)).toEqual({
      'Both::true': 'multi-condition',
      'Both::false': 'multi-condition',
      'Derived::true': 'computed-value',
      'Derived::false': 'computed-value',
    });
    expect(reasonOf(result, 'Both::true')).toBe('the node combines 2 conditions with AND');
  });
});

describe('generateScenarios — Switch with real rules', () => {
  const rule = (value: string) => ({
    conditions: {
      conditions: [
        {
          leftValue: '={{$json.tier}}',
          rightValue: value,
          operator: { type: 'string', operation: 'equals' },
        },
      ],
    },
    outputKey: value,
  });
  const model = inline({
    name: 'switch',
    nodes: [
      webhook,
      {
        id: 's',
        name: 'Route',
        type: `${NB}switch`,
        typeVersion: 3,
        parameters: {
          rules: { values: [rule('vip'), rule('pro')] },
          options: { fallbackOutput: 'extra' },
        },
      },
      { id: 'l', name: 'Log', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
    ],
    connections: {
      Webhook: { main: [[{ node: 'Route', type: 'main', index: 0 }]] },
      Route: {
        main: [
          [{ node: 'Log', type: 'main', index: 0 }],
          [{ node: 'Log', type: 'main', index: 0 }],
          [{ node: 'Log', type: 'main', index: 0 }],
        ],
      },
    },
  });

  it('solves every case and the fallback', () => {
    const result = generateScenarios(model);
    expect(result.unsolvable).toEqual([]);
    // All three write the same field, so none of them can share a run.
    expect(result.scenarios).toHaveLength(3);
    expect(result.scenarios.map((s) => [s.targets, s.triggerInput[0]!.json.tier])).toEqual([
      [['Route::case-0'], 'vip'],
      [['Route::case-1'], 'pro'],
      [['Route::fallback'], 'flowproof'],
    ]);
  });

  it('refuses a fallback whose rules are not a uniform equals', () => {
    const mixed = inline({
      ...model.raw,
      nodes: model.raw.nodes!.map((n) =>
        n.name === 'Route'
          ? {
              ...n,
              parameters: {
                rules: {
                  values: [
                    rule('vip'),
                    {
                      conditions: {
                        conditions: [
                          {
                            leftValue: '={{$json.score}}',
                            rightValue: 10,
                            operator: { type: 'number', operation: 'gt' },
                          },
                        ],
                      },
                    },
                  ],
                },
                options: { fallbackOutput: 'extra' },
              },
            }
          : n,
      ),
    });
    const result = generateScenarios(mixed);
    expect(codes(result)['Route::fallback']).toBe('unsupported-operator');
    // The individual cases are still solvable — a fallback refusal is local.
    expect(result.scenarios.flatMap((s) => s.targets)).toEqual(['Route::case-0', 'Route::case-1']);
  });
});

describe('generateScenarios — error branches', () => {
  const workflow = (nodeType: string): RawN8nWorkflow => ({
    name: 'error',
    nodes: [
      webhook,
      {
        id: 'x',
        name: 'Risky',
        type: nodeType,
        typeVersion: 4,
        parameters: {},
        onError: 'continueErrorOutput',
      },
      { id: 'h', name: 'Handle', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
    ],
    connections: {
      Webhook: { main: [[{ node: 'Risky', type: 'main', index: 0 }]] },
      Risky: {
        main: [[], [{ node: 'Handle', type: 'main', index: 0 }]],
      },
    },
  });

  it('forces a mocked node to fail with the fixture format the runner proves', () => {
    const result = generateScenarios(inline(workflow(`${NB}httpRequest`)));
    expect(result.unsolvable).toEqual([]);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]!.targets).toEqual(['Risky::error']);
    expect(result.scenarios[0]!.fixtures).toEqual({
      Risky: { $error: { message: 'FlowProof forced "Risky" to fail' } },
    });
  });

  it('refuses to fake a failure in a node that runs for real', () => {
    const result = generateScenarios(inline(workflow(`${NB}set`)));
    expect(codes(result)).toEqual({ 'Risky::error': 'not-writable' });
    expect(reasonOf(result, 'Risky::error')).toBe(
      'only mocked nodes can be forced to fail; "Risky" runs for real',
    );
  });
});

describe('generateScenarios — loop cardinality', () => {
  it('keeps done/loop but refuses a count behind a node that changes it', () => {
    const result = generateScenarios(
      inline({
        name: 'uncontrollable-loop',
        nodes: [
          webhook,
          { id: 'c', name: 'Transform', type: `${NB}code`, typeVersion: 2, parameters: {} },
          {
            id: 'l',
            name: 'Loop',
            type: `${NB}splitInBatches`,
            typeVersion: 3,
            parameters: { batchSize: 1 },
          },
          { id: 'd', name: 'Done', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
        ],
        connections: {
          Webhook: { main: [[{ node: 'Transform', type: 'main', index: 0 }]] },
          Transform: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
          Loop: { main: [[{ node: 'Done', type: 'main', index: 0 }]] },
        },
      }),
    );
    // Routing only needs the loop to run at all, which one default item does.
    expect(result.scenarios.flatMap((s) => s.targets)).toEqual(['Loop::done', 'Loop::loop']);
    expect(codes(result)).toEqual({
      'Loop::zero-items': 'not-observable',
      'Loop::one-item': 'cardinality-uncontrollable',
      'Loop::many-items': 'cardinality-uncontrollable',
    });
    expect(reasonOf(result, 'Loop::many-items')).toBe(
      '"Transform" (code) changes how many items pass',
    );
  });
});

describe('generateScenarios — unreachable forks', () => {
  it('reports a fork no trigger reaches', () => {
    const result = generateScenarios(
      inline({
        name: 'orphan-fork',
        nodes: [
          { id: 'm', name: 'When clicked', type: `${NB}manualTrigger`, typeVersion: 1 },
          {
            id: 'i',
            name: 'Stranded',
            type: `${NB}if`,
            typeVersion: 2,
            parameters: when([
              {
                leftValue: '={{$json.a}}',
                rightValue: 'x',
                operator: { type: 'string', operation: 'equals' },
              },
            ]),
          },
        ],
        connections: {},
      }),
    );
    // The IF has no producer at all, so the value has no owner either way; what
    // matters is that both branches are accounted for with a reason.
    expect(Object.keys(codes(result))).toEqual(['Stranded::true', 'Stranded::false']);
    for (const u of result.unsolvable) expect(u.reason).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Determinism is a property of the package, not of one function.
// ---------------------------------------------------------------------------

describe('the solver is deterministic by construction', () => {
  it('reaches for no clock and no randomness', () => {
    const sources = readdirSync(__dirname).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(sources.length).toBeGreaterThan(5);
    for (const file of sources) {
      const text = readFileSync(join(__dirname, file), 'utf8');
      expect(text, file).not.toMatch(/Math\.random|new Date\(|Date\.now/);
    }
  });
});

describe('compileOptionsFor', () => {
  it('hands compileWorkflow a filesystem-safe id', () => {
    const [scenario] = generateScenarios(example('branching')).scenarios;
    expect(compileOptionsFor(scenario!)).toEqual({
      workflowId: 'is-active-true',
      workflowName: 'is-active-true',
      triggerInput: scenario!.triggerInput,
    });
    expect(compileOptionsFor(scenario!, 'Branching').workflowName).toBe(
      'Branching (is-active-true)',
    );
  });
});

describe('generateScenarios regressions', () => {
  it('sees through a disabled node to the writable producer behind it', () => {
    // n8n treats a disabled node as a pass-through, and both core's reachability
    // walk and prerequisites() already did. producersOf did not: it named the
    // disabled noOp as the producer, classified it unwritable because a noOp
    // "runs for real", and refused both branches of an IF that triggerInput
    // drives perfectly well.
    const model = inline({
      name: 'muted hop',
      nodes: [
        webhook,
        {
          id: 'm',
          name: 'Muted',
          type: `${NB}noOp`,
          typeVersion: 1,
          parameters: {},
          disabled: true,
        },
        {
          id: 'if',
          name: 'Check',
          type: `${NB}if`,
          typeVersion: 2,
          parameters: when([
            {
              leftValue: '={{ $json.amount }}',
              rightValue: 10,
              operator: { type: 'number', operation: 'gt' },
            },
          ]),
        },
      ],
      connections: {
        Webhook: { main: [[{ node: 'Muted', type: 'main', index: 0 }]] },
        Muted: { main: [[{ node: 'Check', type: 'main', index: 0 }]] },
      },
    });

    const result = generateScenarios(model);
    expect(codes(result)).toEqual({});
    expect(result.scenarios.flatMap((s) => s.targets).sort()).toEqual([
      'Check::false',
      'Check::true',
    ]);
  });
});

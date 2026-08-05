import { describe, it, expect } from 'vitest';
import {
  buildWorkflowModel,
  type RawN8nConnections,
  type RawN8nWorkflow,
} from '@malharlakdawala/flowproof-core';
import { lintWorkflow } from './engine.js';
import { formatJunit, formatJson, formatPretty } from './format.js';

const NB = 'n8n-nodes-base.';

function lint(raw: RawN8nWorkflow, config = {}) {
  return lintWorkflow(buildWorkflowModel(raw), config);
}

describe('lint rules', () => {
  it('no-unhandled-io fires on an unhandled impure node', () => {
    const r = lint({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Call', type: `${NB}httpRequest`, typeVersion: 4, parameters: {} },
      ],
      connections: { T: { main: [[{ node: 'Call', type: 'main', index: 0 }]] } },
    });
    const f = r.findings.find((x) => x.ruleId === 'no-unhandled-io');
    expect(f?.severity).toBe('error');
    expect(f?.nodeName).toBe('Call');
  });

  it('no-unhandled-io does NOT fire when continueOnFail is set', () => {
    const r = lint({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        {
          id: '2',
          name: 'Call',
          type: `${NB}httpRequest`,
          typeVersion: 4,
          continueOnFail: true,
          parameters: {},
        },
      ],
      connections: { T: { main: [[{ node: 'Call', type: 'main', index: 0 }]] } },
    });
    expect(r.findings.find((x) => x.ruleId === 'no-unhandled-io')).toBeUndefined();
  });

  it('leftover-pindata fires (error) when pinData is present', () => {
    const r = lint({
      name: 'x',
      nodes: [{ id: '1', name: 'T', type: `${NB}manualTrigger` }],
      connections: {},
      pinData: { T: [{ json: { a: 1 } }] },
    });
    const f = r.findings.find((x) => x.ruleId === 'leftover-pindata');
    expect(f?.severity).toBe('error');
  });

  it('hardcoded-secret fires on a bearer token literal', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Call',
          type: `${NB}httpRequest`,
          typeVersion: 4,
          continueOnFail: true,
          parameters: {
            headerParameters: {
              parameters: [{ name: 'Authorization', value: 'Bearer abcd1234efgh5678ijkl' }],
            },
          },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-secret')).toBe(true);
  });

  it('hardcoded-secret fires on a quoted literal in Code node jsCode', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Code',
          type: `${NB}code`,
          typeVersion: 2,
          parameters: { jsCode: 'const apiKey = "AbCd1234EfGh5678IjKl";\nreturn [];' },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-secret')).toBe(true);
  });

  it('hardcoded-secret does NOT fire on a variable reference like callbackSecret: obj.callbackSecret', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Normalize',
          type: `${NB}code`,
          typeVersion: 2,
          parameters: {
            jsCode:
              'return [{ json: { callbackUrl: b.callbackUrl || null, callbackSecret: b.callbackSecret || null } }];',
          },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-secret')).toBe(false);
  });

  it('hardcoded-secret skips obvious placeholders', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Code',
          type: `${NB}code`,
          typeVersion: 2,
          parameters: { jsCode: 'const token = "your-token-here-placeholder";' },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-secret')).toBe(false);
  });

  it('hardcoded-url fires on a localhost URL literal', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Call',
          type: `${NB}httpRequest`,
          typeVersion: 4,
          continueOnFail: true,
          parameters: { url: 'http://localhost:5678/webhook/test' },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-url')).toBe(true);
  });

  it('does not flag expression URLs as hardcoded', () => {
    const r = lint({
      name: 'x',
      nodes: [
        {
          id: '1',
          name: 'Call',
          type: `${NB}httpRequest`,
          typeVersion: 4,
          continueOnFail: true,
          retryOnFail: true,
          parameters: { url: '={{$json.endpoint}}' },
        },
      ],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'hardcoded-url')).toBe(false);
  });

  it('orphan-node fires on a node unreachable from the trigger', () => {
    const r = lint({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Used', type: `${NB}set` },
        { id: '3', name: 'Orphan', type: `${NB}set` },
      ],
      connections: { T: { main: [[{ node: 'Used', type: 'main', index: 0 }]] } },
    });
    const f = r.findings.find((x) => x.ruleId === 'orphan-node');
    expect(f?.nodeName).toBe('Orphan');
  });

  it('deprecated-node-version fires on an old typeVersion', () => {
    const r = lint({
      name: 'x',
      nodes: [{ id: '1', name: 'Old If', type: `${NB}if`, typeVersion: 1 }],
      connections: {},
    });
    expect(r.findings.some((x) => x.ruleId === 'deprecated-node-version')).toBe(true);
  });

  it('respects severity overrides (off disables a rule)', () => {
    const raw: RawN8nWorkflow = {
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Call', type: `${NB}httpRequest`, typeVersion: 4, parameters: {} },
      ],
      connections: { T: { main: [[{ node: 'Call', type: 'main', index: 0 }]] } },
    };
    const off = lint(raw, { rules: { 'no-unhandled-io': 'off' } });
    expect(off.findings.some((x) => x.ruleId === 'no-unhandled-io')).toBe(false);

    const warn = lint(raw, { rules: { 'no-unhandled-io': 'warn' } });
    expect(warn.findings.find((x) => x.ruleId === 'no-unhandled-io')?.severity).toBe('warn');
  });

  it('counts errors and warnings', () => {
    const r = lint({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Call', type: `${NB}httpRequest`, typeVersion: 3, parameters: {} },
      ],
      connections: { T: { main: [[{ node: 'Call', type: 'main', index: 0 }]] } },
    });
    expect(r.errorCount).toBeGreaterThanOrEqual(1); // no-unhandled-io
    expect(r.warnCount).toBeGreaterThanOrEqual(1); // no-retry + deprecated-version
  });
});

describe('formatters', () => {
  const report = lint({
    name: 'Formatted',
    nodes: [
      { id: '1', name: 'T', type: `${NB}manualTrigger` },
      { id: '2', name: 'Call', type: `${NB}httpRequest`, typeVersion: 4, parameters: {} },
    ],
    connections: { T: { main: [[{ node: 'Call', type: 'main', index: 0 }]] } },
  });

  it('json round-trips', () => {
    expect(JSON.parse(formatJson(report)).workflowName).toBe('Formatted');
  });

  it('pretty output (no color) contains the rule id and summary', () => {
    const out = formatPretty(report, false);
    expect(out).toContain('no-unhandled-io');
    expect(out).toMatch(/error/);
  });

  it('honours the colour flag through core’s shared palette', () => {
    // The palette moved into core so lint and the coverage scorecard share one
    // styling layer (#15). Output must be byte-identical either way.
    expect(formatPretty(report, false)).not.toContain('\x1b');
    expect(formatPretty(report, true)).toContain('\x1b[1m');
  });

  it('junit output is well-formed XML with a failure element', () => {
    const xml = formatJunit(report);
    expect(xml).toContain('<?xml');
    expect(xml).toContain('<testsuites');
    expect(xml).toContain('<failure');
  });
});

describe('orphan-node false positives', () => {
  it('does not flag sticky notes', () => {
    // Sticky notes are canvas annotations. They are never connected to
    // anything, so a reachability rule reports every one of them.
    const model = buildWorkflowModel({
      name: 'Annotated',
      nodes: [
        { id: 't', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1 },
        { id: 'n', name: 'Work', type: 'n8n-nodes-base.noOp', typeVersion: 1 },
        { id: 's', name: 'Sticky — Notes', type: 'n8n-nodes-base.stickyNote', typeVersion: 1 },
      ],
      connections: { Trigger: { main: [[{ node: 'Work', type: 'main', index: 0 }]] } },
    });
    const report = lintWorkflow(model);
    expect(report.findings.filter((f) => f.ruleId === 'orphan-node')).toEqual([]);
  });

  it('still flags a genuinely disconnected node', () => {
    const model = buildWorkflowModel({
      name: 'Dead node',
      nodes: [
        { id: 't', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1 },
        { id: 'd', name: 'Dead', type: 'n8n-nodes-base.noOp', typeVersion: 1 },
      ],
      connections: {},
    });
    const orphans = lintWorkflow(model).findings.filter((f) => f.ruleId === 'orphan-node');
    expect(orphans.map((f) => f.nodeName)).toEqual(['Dead']);
  });

  it('does not flag LangChain sub-nodes attached over ai_* connections', () => {
    // Sub-nodes attach to their parent through ai_* connections drawn from the
    // sub-node *into* the parent, so a forward walk of the main graph never
    // reaches them and every one of them looked unreachable (#27).
    const orphans = lintWorkflow(buildWorkflowModel(aiWorkflow())).findings.filter(
      (f) => f.ruleId === 'orphan-node',
    );
    expect(orphans.map((f) => f.nodeName)).toEqual([]);
  });

  it('still flags a sub-node whose parent is itself unreachable', () => {
    // The exemption is reachability, not a blanket pass for ai_* nodes: detach
    // the agent from the trigger and its whole sub-node cluster is dead too.
    const raw = aiWorkflow();
    raw.connections = { 'Chat Trigger': { main: [[]] } };
    const orphans = lintWorkflow(buildWorkflowModel(raw)).findings.filter(
      (f) => f.ruleId === 'orphan-node',
    );
    expect(orphans.map((f) => f.nodeName)).toContain('AI Agent');
    expect(orphans.map((f) => f.nodeName)).toContain('OpenAI Chat Model');
  });
});

describe('dangling-error-output', () => {
  /** Trigger → Upsert (error output configured) → Notify, plus a spare handler. */
  const errorRouting = (upsertOut: RawN8nConnections[string]): RawN8nWorkflow => ({
    name: 'Error routing',
    nodes: [
      { id: 't', name: 'T', type: `${NB}manualTrigger`, typeVersion: 1 },
      {
        id: 'db',
        name: 'Upsert',
        type: `${NB}postgres`,
        typeVersion: 2,
        onError: 'continueErrorOutput',
        parameters: {},
      },
      { id: 'n', name: 'Notify', type: `${NB}noOp`, typeVersion: 1 },
      { id: 'h', name: 'Handle Error', type: `${NB}noOp`, typeVersion: 1 },
    ],
    connections: {
      T: { main: [[{ node: 'Upsert', type: 'main', index: 0 }]] },
      Upsert: upsertOut,
    },
  });

  const notify = [{ node: 'Notify', type: 'main', index: 0 }];
  const handle = [{ node: 'Handle Error', type: 'main', index: 0 }];

  it('does not fire when the error output is wired to its main slot', () => {
    const r = lint(errorRouting({ main: [notify, handle] }));
    expect(r.findings.some((f) => f.ruleId === 'dangling-error-output')).toBe(false);
  });

  it('fires when the error branch hangs off a connection keyed "error"', () => {
    // n8n has no "error" connection type; it drops the key, so the handler can
    // never run even though the canvas JSON looks wired (#22).
    const f = lint(errorRouting({ main: [notify], error: [handle] })).findings.find(
      (x) => x.ruleId === 'dangling-error-output',
    );
    expect(f?.nodeName).toBe('Upsert');
    expect(f?.severity).toBe('error');
  });
});

/**
 * Regressions for defects that passed the whole suite while being wrong. Each
 * asserts the distinction that was collapsed, not just a happy path.
 */
describe('lint regressions', () => {
  it('does not let a shared sub-node rescue an unreachable parent', () => {
    // Reachability over ai_* edges runs one way only: parent reachable ⇒ the
    // sub-node feeding it runs. Treating the edge as bidirectional meant one
    // model node shared between a live agent and a dead one — completely
    // ordinary in n8n — became reachable via the live agent and then dragged the
    // dead agent in behind it, silently defeating the rule.
    const raw = aiWorkflow();
    const agentType = raw.nodes.find((n) => n.name === 'AI Agent')!.type;
    raw.nodes.push({
      id: 'dead',
      name: 'Dead Agent',
      type: agentType,
      typeVersion: 1,
      parameters: {},
    });
    raw.connections['OpenAI Chat Model'] = {
      ai_languageModel: [
        [
          { node: 'AI Agent', type: 'ai_languageModel', index: 0 },
          { node: 'Dead Agent', type: 'ai_languageModel', index: 0 },
        ],
      ],
    };

    const orphans = lint(raw).findings.filter((f) => f.ruleId === 'orphan-node');
    expect(orphans.map((f) => f.nodeName)).toEqual(['Dead Agent']);
  });

  it('does not report a correctly wired Switch error output as dangling', () => {
    // The error output is itself a wired main output, so back-filling a phantom
    // case for it pushed the computed error slot one past the truth and this
    // rule fired at severity `error` on a workflow that was wired correctly.
    const r = lint({
      name: 'switch with handler',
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
        { id: '5', name: 'Handle', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
      ],
      connections: {
        T: { main: [[{ node: 'Route', type: 'main', index: 0 }]] },
        Route: {
          main: [
            [{ node: 'A', type: 'main', index: 0 }],
            [{ node: 'B', type: 'main', index: 0 }],
            [{ node: 'Handle', type: 'main', index: 0 }],
          ],
        },
      },
    });
    expect(r.findings.filter((f) => f.ruleId === 'dangling-error-output')).toEqual([]);
  });

  it('still reports a Switch error output that is genuinely unwired', () => {
    const r = lint({
      name: 'switch without handler',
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
      ],
      connections: {
        T: { main: [[{ node: 'Route', type: 'main', index: 0 }]] },
        Route: {
          main: [[{ node: 'A', type: 'main', index: 0 }], [{ node: 'B', type: 'main', index: 0 }]],
        },
      },
    });
    const f = r.findings.find((x) => x.ruleId === 'dangling-error-output');
    expect(f?.nodeName).toBe('Route');
    expect(f?.hint).toContain('main output 2');
  });
});

/** Chat trigger → agent, with the usual cluster of ai_* sub-nodes hanging off it. */
function aiWorkflow(): RawN8nWorkflow {
  const LC = '@n8n/n8n-nodes-langchain.';
  const sub = (id: string, name: string, type: string) => ({
    id,
    name,
    type: `${LC}${type}`,
    typeVersion: 1,
    parameters: {},
  });
  return {
    name: 'Support agent',
    nodes: [
      sub('trig', 'Chat Trigger', 'chatTrigger'),
      sub('agent', 'AI Agent', 'agent'),
      sub('llm', 'OpenAI Chat Model', 'lmChatOpenAi'),
      sub('mem', 'Window Buffer Memory', 'memoryBufferWindow'),
      sub('parser', 'Structured Output Parser', 'outputParserStructured'),
      sub('calc', 'Calculator', 'toolCalculator'),
      // A two-hop attachment chain: embeddings → vector store → tool → agent.
      sub('embed', 'Embeddings OpenAI', 'embeddingsOpenAi'),
      sub('store', 'Pinecone Vector Store', 'vectorStorePinecone'),
      sub('vtool', 'Docs Tool', 'toolVectorStore'),
      { id: 'out', name: 'Respond', type: `${NB}noOp`, typeVersion: 1, parameters: {} },
    ],
    connections: {
      'Chat Trigger': { main: [[{ node: 'AI Agent', type: 'main', index: 0 }]] },
      'AI Agent': { main: [[{ node: 'Respond', type: 'main', index: 0 }]] },
      'OpenAI Chat Model': {
        ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
      },
      'Window Buffer Memory': { ai_memory: [[{ node: 'AI Agent', type: 'ai_memory', index: 0 }]] },
      'Structured Output Parser': {
        ai_outputParser: [[{ node: 'AI Agent', type: 'ai_outputParser', index: 0 }]],
      },
      Calculator: { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] },
      'Embeddings OpenAI': {
        ai_embedding: [[{ node: 'Pinecone Vector Store', type: 'ai_embedding', index: 0 }]],
      },
      'Pinecone Vector Store': {
        ai_vectorStore: [[{ node: 'Docs Tool', type: 'ai_vectorStore', index: 0 }]],
      },
      'Docs Tool': { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] },
    },
  };
}

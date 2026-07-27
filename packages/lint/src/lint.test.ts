import { describe, it, expect } from 'vitest';
import { buildWorkflowModel, type RawN8nWorkflow } from '@malharlakdawala/flowproof-core';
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
});

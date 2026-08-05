import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { didEmit, didRun, getRun } from '@malharlakdawala/flowproof-core';
import { extractJsonBlock, parseJsonBlock, ExtractError } from './extract.js';
import { parseRunOutput, toRunResult } from './parse.js';

/**
 * Real `n8n execute --rawOutput` captures — see examples/traces/README.md.
 * Testing against these rather than hand-written payloads is the whole point:
 * the log noise and the error-shape inconsistencies are things we only know
 * about because they came off a real n8n.
 */
const TRACES = join(__dirname, '../../../examples/traces');
const raw = (name: string) => readFileSync(join(TRACES, `${name}.raw.txt`), 'utf8');

describe('extractJsonBlock', () => {
  it('skips the startup logging that precedes the payload', () => {
    const stdout = raw('compiled-success');
    // Guard the premise: if stdout were clean, this test would prove nothing.
    expect(() => JSON.parse(stdout)).toThrow();
    expect(stdout).toContain('n8n Task Broker ready');

    const parsed = JSON.parse(extractJsonBlock(stdout));
    expect(parsed.status).toBe('success');
  });

  it('stops at the payload and ignores the trailing stack trace on a failed run', () => {
    const stdout = raw('http-error');
    expect(stdout).toMatch(/at .*workflow-execute/); // trailing trace is present
    const parsed = JSON.parse(extractJsonBlock(stdout));
    expect(parsed.status).toBe('error');
  });

  it('does not miscount braces inside string literals', () => {
    const stdout =
      'noise\n{\n  "message": "unbalanced } { inside a string",\n  "ok": true\n}\ntrailing';
    expect(JSON.parse(extractJsonBlock(stdout))).toEqual({
      message: 'unbalanced } { inside a string',
      ok: true,
    });
  });

  it('does not end a string early on an escaped quote', () => {
    const stdout = '{\n  "message": "he said \\"}\\" loudly",\n  "ok": true\n}';
    expect(JSON.parse(extractJsonBlock(stdout))).toEqual({
      message: 'he said "}" loudly',
      ok: true,
    });
  });

  it('throws a useful error when there is no JSON at all', () => {
    expect(() => extractJsonBlock('Error executing workflow.\nno payload here')).toThrow(
      ExtractError,
    );
  });

  it('throws when the object is unterminated', () => {
    expect(() => extractJsonBlock('{\n  "data": {')).toThrow(/unterminated/i);
  });

  it('reports unparseable JSON distinctly from missing JSON', () => {
    expect(() => parseJsonBlock('{\n  "a": 1,,\n}')).toThrow(/could not parse it/i);
  });
});

describe('parseRunOutput', () => {
  it('parses a successful run', () => {
    const result = parseRunOutput(raw('compiled-success'));
    expect(result.status).toBe('success');
    expect(result.finished).toBe(true);
    expect(result.mode).toBe('cli');
    expect(result.error).toBeUndefined();
    expect(result.runs.map((r) => r.nodeName)).toEqual([
      'When clicked',
      'Fetch Customer',
      'Use Customer',
    ]);
  });

  it('normalizes the missing `finished` field on an error run', () => {
    // n8n omits `finished` rather than setting it false, so a naive
    // `finished === false` check would never fire.
    const result = parseRunOutput(raw('http-error'));
    expect(result.status).toBe('error');
    expect(result.finished).toBe(false);
  });

  it('attributes the failure to the node that actually errored', () => {
    const result = parseRunOutput(raw('http-error'));
    expect(result.error?.nodeName).toBe('Fetch Customer');
    expect(result.error?.message).toMatch(/refused the connection/);
    expect(getRun(result, 'Fetch Customer')?.status).toBe('error');
  });

  it('attributes a Code-node throw, where n8n omits error.node entirely', () => {
    // The compiler emits Code nodes, so every injected $error fixture lands
    // here. resultData.error has no `node` field in this shape.
    const payload = {
      status: 'error',
      mode: 'cli',
      data: {
        resultData: {
          runData: {
            Trigger: [{ data: { main: [[{ json: {} }]] } }],
            'Charge Card': [{ data: { main: [[]] }, error: { message: '503 [line 1]' } }],
          },
          error: { message: '503 [line 1]' }, // no .node
        },
      },
    };
    const result = toRunResult(payload);
    expect(result.error?.nodeName).toBe('Charge Card');
  });

  it('distinguishes "ran but emitted nothing" from "never ran"', () => {
    const result = parseRunOutput(raw('if-branch'));

    // The IF took output 0; output 1 is present but empty.
    expect(didEmit(result, 'Check Amount', 0)).toBe(true);
    expect(didEmit(result, 'Check Amount', 1)).toBe(false);
    expect(getRun(result, 'Check Amount')!.outputs[1]).toEqual([]);

    // The false-branch target never executed at all.
    expect(didRun(result, 'Big')).toBe(true);
    expect(didRun(result, 'Small')).toBe(false);
    expect(getRun(result, 'Small')).toBeUndefined();
  });

  it('reads a failure n8n marked without a message as an error', () => {
    // `executionStatus` is n8n's own verdict; deriving status from the error
    // message alone would silently lose error-branch coverage (#13).
    const payload = {
      status: 'success',
      finished: true,
      data: {
        resultData: {
          runData: { Flaky: [{ executionStatus: 'error', data: { main: [[], [{ json: {} }]] } }] },
        },
      },
    };
    const run = getRun(toRunResult(payload), 'Flaky')!;
    expect(run.status).toBe('error');
    expect(run.error).toBeUndefined();
  });

  it('counts items across output slots', () => {
    const result = parseRunOutput(raw('if-branch'));
    expect(getRun(result, 'Seed')!.itemCount).toBe(1);
  });

  it('merges multiple runs of the same node so loop branches are not lost', () => {
    // splitInBatches executes a node once per iteration. Taking only the first
    // run would report a branch as uncovered when a later iteration took it.
    const payload = {
      status: 'success',
      finished: true,
      data: {
        resultData: {
          runData: {
            Loop: [
              { data: { main: [[], [{ json: { i: 1 } }]] } },
              { data: { main: [[{ json: { done: true } }], []] } },
            ],
          },
        },
      },
    };
    const result = toRunResult(payload);
    expect(didEmit(result, 'Loop', 0)).toBe(true);
    expect(didEmit(result, 'Loop', 1)).toBe(true);
    expect(getRun(result, 'Loop')!.itemCount).toBe(2);
  });

  it('preserves a null slot as distinct from an empty one', () => {
    const payload = {
      status: 'success',
      finished: true,
      data: { resultData: { runData: { N: [{ data: { main: [null, []] } }] } } },
    };
    const run = getRun(toRunResult(payload), 'N')!;
    expect(run.outputs[0]).toBeNull();
    expect(run.outputs[1]).toEqual([]);
  });

  it('tolerates an empty payload rather than throwing', () => {
    const result = toRunResult({});
    expect(result.status).toBe('error');
    expect(result.runs).toEqual([]);
  });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  branchCoverage,
  buildWorkflowModel,
  coveredBranches,
  getRun,
  type RawN8nWorkflow,
} from '@malharlakdawala/flowproof-core';
import { parseRunOutput } from './parse.js';

/**
 * Branch coverage (#13) against the real `n8n execute --rawOutput` captures.
 *
 * The feature under test lives in core, but the test lives here: core owns the
 * coverage mapping and the {@link RunResult} types while the runner owns the
 * parser, and core cannot depend on the runner without inverting the dependency
 * graph. So this is the only place that can build both halves — the real model
 * and the real trace — from the same capture. Core's own `coverage.test.ts`
 * covers the kinds no capture exercises, over hand-built results. If
 * `toRunResult` ever moves into core, move this file with it.
 */
const TRACES = join(__dirname, '../../../examples/traces');
const raw = (name: string) => readFileSync(join(TRACES, `${name}.raw.txt`), 'utf8');
const model = (name: string) =>
  buildWorkflowModel(
    JSON.parse(readFileSync(join(TRACES, `workflows/${name}.json`), 'utf8')) as RawN8nWorkflow,
  );

describe('coveredBranches over captured traces', () => {
  it('maps the if-branch capture to the true branch only', () => {
    const m = model('if-branch');
    // Guard the premise: one IF fork, nothing else.
    expect(m.forks.map((f) => `${f.nodeName}/${f.kind}`)).toEqual(['Check Amount/if']);

    const result = parseRunOutput(raw('if-branch'));
    // Set equality, not membership: 'Check Amount::false' must never sneak in.
    expect(coveredBranches(m, result)).toEqual(new Set(['Check Amount::true']));
  });

  it('reaches both if verdicts by observation, with no inference', () => {
    const cov = branchCoverage(model('if-branch'), parseRunOutput(raw('if-branch')));
    expect(cov).toHaveLength(2);
    expect(cov.map((b) => b.evidence)).toEqual(['observed', 'observed']);
    expect(cov.find((b) => b.branchId === 'true')).toMatchObject({
      covered: true,
      reason: 'output 0 emitted 1 item',
    });
    expect(cov.find((b) => b.branchId === 'false')).toMatchObject({
      covered: false,
      reason: 'output 1 emitted nothing',
    });
  });

  it('produces no phantom coverage from a node that errored and recorded no data', () => {
    const result = parseRunOutput(raw('http-error'));
    // The premise error coverage is built on: an aborting node has no `data`
    // key at all, hence zero output slots — there is nothing to read a branch
    // off, which is why the error rule keys off status instead.
    expect(getRun(result, 'Fetch Customer')!.outputs).toEqual([]);
    expect(getRun(result, 'Fetch Customer')!.status).toBe('error');

    // This workflow has no onError and no error connection, so there is no fork
    // of any kind. The dataless run entry must not throw or invent coverage.
    const m = model('http-error');
    expect(m.forks).toEqual([]);
    expect(branchCoverage(m, result)).toEqual([]);
    expect(coveredBranches(m, result)).toEqual(new Set());
  });

  it('reports an empty coverage set for a clean fork-free run', () => {
    const m = model('compiled-success');
    const result = parseRunOutput(raw('compiled-success'));
    expect(result.status).toBe('success');
    expect(coveredBranches(m, result)).toEqual(new Set());
  });
});

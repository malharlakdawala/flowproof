import { describe, it, expect } from 'vitest';
import { buildWorkflowModel } from './model.js';
import { reachabilityFromTriggers } from './reachability.js';
import { ANSI, palette } from './style.js';
import type { RawN8nWorkflow } from './types.js';

const NB = 'n8n-nodes-base.';

function reach(raw: RawN8nWorkflow) {
  return reachabilityFromTriggers(buildWorkflowModel(raw));
}

describe('reachabilityFromTriggers', () => {
  it('walks main edges from a declared trigger', () => {
    const { reachable, analyzable } = reach({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'A', type: `${NB}set`, typeVersion: 3, parameters: {} },
        { id: '3', name: 'Orphan', type: `${NB}set`, typeVersion: 3, parameters: {} },
      ],
      connections: { T: { main: [[{ node: 'A', type: 'main', index: 0 }]] } },
    });
    expect(analyzable).toBe(true);
    expect([...reachable].sort()).toEqual(['A', 'T']);
  });

  it('traverses through a disabled node, because n8n passes data through it', () => {
    const { reachable } = reach({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Off', type: `${NB}set`, typeVersion: 3, disabled: true },
        { id: '3', name: 'Behind', type: `${NB}set`, typeVersion: 3, parameters: {} },
      ],
      connections: {
        T: { main: [[{ node: 'Off', type: 'main', index: 0 }]] },
        Off: { main: [[{ node: 'Behind', type: 'main', index: 0 }]] },
      },
    });
    expect(reachable.has('Behind')).toBe(true);
  });

  it('survives a cycle', () => {
    const { reachable } = reach({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Loop', type: `${NB}splitInBatches`, typeVersion: 3, parameters: {} },
        { id: '3', name: 'Body', type: `${NB}set`, typeVersion: 3, parameters: {} },
      ],
      connections: {
        T: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
        Loop: { main: [[], [{ node: 'Body', type: 'main', index: 0 }]] },
        Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
      },
    });
    expect([...reachable].sort()).toEqual(['Body', 'Loop', 'T']);
  });

  it('declines to answer when no node is a trigger', () => {
    // model.triggers would fall back to "no incoming main edge" here, which makes
    // the orphan its own trigger. Callers must not report unreachability off that.
    const result = reach({
      name: 'x',
      nodes: [{ id: '1', name: 'A', type: `${NB}set`, typeVersion: 3, parameters: {} }],
      connections: {},
    });
    expect(result.analyzable).toBe(false);
    expect(result.reachable.size).toBe(0);
  });

  it('ignores error-keyed connections, which never carry items', () => {
    const { reachable } = reach({
      name: 'x',
      nodes: [
        { id: '1', name: 'T', type: `${NB}manualTrigger` },
        { id: '2', name: 'Handler', type: `${NB}set`, typeVersion: 3, parameters: {} },
      ],
      connections: { T: { error: [[{ node: 'Handler', type: 'error', index: 0 }]] } },
    });
    expect(reachable.has('Handler')).toBe(false);
  });
});

describe('palette', () => {
  it('is the raw escape codes when colour is on', () => {
    expect(palette(true)).toBe(ANSI);
    expect(palette(true).bold).toBe('\x1b[1m');
  });

  it('reads every key as an empty string when colour is off', () => {
    const c = palette(false);
    expect(`${c.red}x${c.reset}`).toBe('x');
    expect(c.bold + c.dim + c.green + c.yellow).toBe('');
  });
});

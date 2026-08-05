import { describe, it, expect } from 'vitest';
import { distinctFromAll, solveCondition, type FieldWrite } from './solve.js';
import type { ParsedCondition } from './conditions.js';

/** A condition on `$json.a`, with `hasRight` derived the way the parser does. */
function cond(
  operation: string,
  right?: unknown,
  valueType = 'string',
  hasRight = right !== undefined,
): ParsedCondition {
  return {
    left: { kind: 'implicit', path: 'a' },
    operation,
    valueType,
    right,
    hasRight,
    text: `$json.a ${operation}`,
  };
}

function write(c: ParsedCondition, sense: 'satisfy' | 'negate'): FieldWrite {
  const solved = solveCondition(c, sense);
  if (!solved.ok) throw new Error(`expected a solution, got ${solved.code}: ${solved.reason}`);
  return solved.write;
}

describe('solveCondition — the inversion table', () => {
  // Exact values, not snapshots: these sentinels are a contract, because a
  // recorded run is compared against them.
  const table: Array<[string, ParsedCondition, FieldWrite, FieldWrite]> = [
    [
      'equals',
      cond('equals', 'active'),
      { path: 'a', value: 'active' },
      { path: 'a', value: 'active_flowproof' },
    ],
    [
      'notEquals',
      cond('notEquals', 'active'),
      { path: 'a', value: 'active_flowproof' },
      { path: 'a', value: 'active' },
    ],
    [
      'equals(number)',
      cond('equals', 7, 'number'),
      { path: 'a', value: 7 },
      { path: 'a', value: 8 },
    ],
    [
      'equals(boolean)',
      cond('equals', true, 'boolean'),
      { path: 'a', value: true },
      { path: 'a', value: false },
    ],
    ['gt', cond('gt', 10, 'number'), { path: 'a', value: 11 }, { path: 'a', value: 10 }],
    ['gte', cond('gte', 10, 'number'), { path: 'a', value: 10 }, { path: 'a', value: 9 }],
    ['lt', cond('lt', 10, 'number'), { path: 'a', value: 9 }, { path: 'a', value: 10 }],
    ['lte', cond('lte', 10, 'number'), { path: 'a', value: 10 }, { path: 'a', value: 11 }],
    // n8n stores numeric operands as strings often enough to matter.
    ['gt("10")', cond('gt', '10', 'number'), { path: 'a', value: 11 }, { path: 'a', value: 10 }],
    [
      'contains',
      cond('contains', 'act'),
      { path: 'a', value: 'act' },
      { path: 'a', value: 'flowproof' },
    ],
    [
      'notContains',
      cond('notContains', 'act'),
      { path: 'a', value: 'flowproof' },
      { path: 'a', value: 'act' },
    ],
    [
      'startsWith',
      cond('startsWith', 'act'),
      { path: 'a', value: 'act' },
      { path: 'a', value: 'flowproof' },
    ],
    [
      'endsWith',
      cond('endsWith', 'act'),
      { path: 'a', value: 'act' },
      { path: 'a', value: 'flowproof' },
    ],
    [
      'empty',
      cond('empty', undefined, 'string', false),
      { path: 'a', value: '' },
      { path: 'a', value: 'flowproof' },
    ],
    [
      'notEmpty',
      cond('notEmpty', undefined, 'string', false),
      { path: 'a', value: 'flowproof' },
      { path: 'a', value: '' },
    ],
    [
      'empty(array)',
      cond('empty', undefined, 'array', false),
      { path: 'a', value: [] },
      { path: 'a', value: ['flowproof'] },
    ],
    [
      'exists',
      cond('exists', undefined, 'string', false),
      { path: 'a', value: 'flowproof' },
      { path: 'a', omit: true },
    ],
    [
      'notExists',
      cond('notExists', undefined, 'string', false),
      { path: 'a', omit: true },
      { path: 'a', value: 'flowproof' },
    ],
    [
      'exists(number)',
      cond('exists', undefined, 'number', false),
      { path: 'a', value: 1 },
      { path: 'a', omit: true },
    ],
    [
      'exists(dateTime)',
      cond('exists', undefined, 'dateTime', false),
      { path: 'a', value: '2020-01-01T00:00:00.000Z' },
      { path: 'a', omit: true },
    ],
    [
      'true',
      cond('true', undefined, 'boolean', false),
      { path: 'a', value: true },
      { path: 'a', value: false },
    ],
    [
      'false',
      cond('false', undefined, 'boolean', false),
      { path: 'a', value: false },
      { path: 'a', value: true },
    ],
  ];

  for (const [label, c, satisfy, negate] of table) {
    it(`${label} inverts both ways`, () => {
      expect(write(c, 'satisfy'), 'satisfy').toEqual(satisfy);
      expect(write(c, 'negate'), 'negate').toEqual(negate);
    });
  }

  it('negates a substring match with a string that provably lacks it', () => {
    // 'flowproof' itself contains 'flow', so the sentinel has to give way.
    const value = write(cond('contains', 'flow'), 'negate');
    expect('value' in value && String(value.value).includes('flow')).toBe(false);
  });

  it('writes into the named node when the reference names one', () => {
    const named: ParsedCondition = {
      ...cond('equals', 'x'),
      left: { kind: 'named', nodeName: 'Fetch', path: 'body.id' },
    };
    expect(write(named, 'satisfy')).toEqual({ path: 'body.id', value: 'x' });
  });
});

describe('solveCondition — refusals', () => {
  const refusal = (c: ParsedCondition, sense: 'satisfy' | 'negate' = 'satisfy') => {
    const solved = solveCondition(c, sense);
    expect(solved.ok).toBe(false);
    return solved.ok ? undefined : solved;
  };

  it('refuses a regex, which has no deterministic inverse', () => {
    expect(refusal(cond('regex', '^a.*'))).toMatchObject({ code: 'unsupported-operator' });
    expect(refusal(cond('notRegex', '^a.*'))).toMatchObject({ code: 'unsupported-operator' });
  });

  it('refuses date comparisons rather than guessing a format', () => {
    for (const op of ['after', 'before', 'afterOrEquals', 'beforeOrEquals']) {
      expect(refusal(cond(op, '2024-01-01', 'dateTime')), op).toMatchObject({
        code: 'unsupported-operator',
      });
    }
  });

  it('refuses a numeric comparator with a non-numeric operand', () => {
    expect(refusal(cond('gt', 'ten', 'number'))).toMatchObject({
      code: 'unsupported-operator',
      reason: '"gt" needs a numeric value, not "ten"',
    });
  });

  it('refuses a substring match on the empty string', () => {
    expect(refusal(cond('contains', ''))).toMatchObject({
      code: 'unsupported-operator',
      reason: '"contains" is undecidable: every string contains ""',
    });
  });

  it('refuses an unknown operator instead of assuming equals', () => {
    expect(refusal(cond('spaceships', 'x'))).toMatchObject({
      code: 'unsupported-operator',
      reason: 'unknown operator "spaceships"',
    });
  });

  it('refuses a binary operator with no operand', () => {
    expect(refusal(cond('equals', undefined, 'string', true))).toMatchObject({
      code: 'unsupported-operator',
    });
  });

  it('refuses a constant or computed left-hand side', () => {
    expect(
      refusal({ ...cond('equals', 'x'), left: { kind: 'literal', value: 'active' } }),
    ).toMatchObject({ code: 'constant-value' });
    expect(
      refusal({ ...cond('equals', 'x'), left: { kind: 'computed', text: '$json.a + 1' } }),
    ).toMatchObject({ code: 'computed-value' });
  });
});

describe('distinctFromAll', () => {
  it('picks the sentinel when it collides with nothing', () => {
    expect(distinctFromAll(['vip', 'pro'])).toBe('flowproof');
  });

  it('grows deterministically out of a collision', () => {
    expect(distinctFromAll(['flowproof'])).toBe('flowproof_flowproof');
  });

  it('stays numeric for a numeric field', () => {
    expect(distinctFromAll([0, 1, 2], 'number')).toBe(3);
  });
});

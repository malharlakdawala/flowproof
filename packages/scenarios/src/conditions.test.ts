import { describe, it, expect } from 'vitest';
import { parseLeftValue } from './refs.js';
import {
  parseFilterConditions,
  parseIfConditions,
  parseSwitchRule,
  switchRuleCount,
} from './conditions.js';

/** One v2 condition group, the shape IF / Filter / Switch v3 all share. */
function group(conditions: unknown[], combinator?: string) {
  return { conditions: { conditions, ...(combinator ? { combinator } : {}) } };
}

const equalsActive = {
  leftValue: '={{$json.body.status}}',
  rightValue: 'active',
  operator: { type: 'string', operation: 'equals' },
};

describe('parseLeftValue', () => {
  it('accepts the implicit roots', () => {
    expect(parseLeftValue('={{$json.body.status}}')).toEqual({
      kind: 'implicit',
      path: 'body.status',
    });
    expect(parseLeftValue('={{ $input.item.json.a.b }}')).toEqual({
      kind: 'implicit',
      path: 'a.b',
    });
    expect(parseLeftValue('={{$input.first().json.a}}')).toEqual({ kind: 'implicit', path: 'a' });
  });

  it('normalizes bracket quoting to dots', () => {
    expect(parseLeftValue("={{$json['body']['status']}}")).toEqual({
      kind: 'implicit',
      path: 'body.status',
    });
  });

  it('names the producer for $node["X"] and $(\'X\')', () => {
    expect(parseLeftValue('={{$node["Fetch"].json.id}}')).toEqual({
      kind: 'named',
      nodeName: 'Fetch',
      path: 'id',
    });
    expect(parseLeftValue("={{$('Fetch').item.json.id}}")).toEqual({
      kind: 'named',
      nodeName: 'Fetch',
      path: 'id',
    });
  });

  it('treats a non-expression as a literal', () => {
    expect(parseLeftValue('active')).toEqual({ kind: 'literal', value: 'active' });
    expect(parseLeftValue(7)).toEqual({ kind: 'literal', value: 7 });
    expect(parseLeftValue(undefined)).toEqual({ kind: 'literal', value: undefined });
  });

  it('refuses anything it cannot write into, rather than half-matching it', () => {
    // A partial match here would produce a scenario that silently misses the
    // branch, so every one of these must land in `computed`.
    for (const raw of [
      '={{$json.a + 1}}',
      '={{$json.a.toLowerCase()}}',
      '={{$json.a ?? $json.b}}',
      '=pre {{$json.a}} post',
      '={{$json.a}} {{$json.b}}',
      '={{$json}}',
      '={{$json.items[0].id}}',
      '=$json.a',
    ]) {
      expect(parseLeftValue(raw).kind, raw).toBe('computed');
    }
  });
});

describe('parseIfConditions', () => {
  it('parses the branching.json IF exactly', () => {
    const parse = parseIfConditions(group([equalsActive]));
    expect(parse).toEqual({
      ok: true,
      condition: {
        left: { kind: 'implicit', path: 'body.status' },
        operation: 'equals',
        valueType: 'string',
        right: 'active',
        hasRight: true,
        text: '$json.body.status equals "active"',
      },
    });
  });

  it("treats buggy.json's notEmpty as unary and ignores its inert rightValue", () => {
    const parse = parseIfConditions(
      group([
        {
          leftValue: '={{$json.body.user.profile.email}}',
          rightValue: '',
          operator: { type: 'string', operation: 'notEmpty' },
        },
      ]),
    );
    expect(parse.ok).toBe(true);
    if (!parse.ok) return;
    expect(parse.condition.hasRight).toBe(false);
    expect(parse.condition.right).toBeUndefined();
    expect(parse.condition.text).toBe('$json.body.user.profile.email notEmpty');
  });

  it('normalizes spelling drift across versions', () => {
    const cases: Record<string, string> = {
      isEmpty: 'empty',
      isNotEmpty: 'notEmpty',
      notEqual: 'notEquals',
      largerEqual: 'gte',
      smaller: 'lt',
    };
    for (const [raw, normalized] of Object.entries(cases)) {
      const parse = parseIfConditions(
        group([{ leftValue: '={{$json.a}}', rightValue: 1, operator: { operation: raw } }]),
      );
      expect(parse.ok && parse.condition.operation, raw).toBe(normalized);
    }
  });

  it('refuses an AND/OR group of more than one condition', () => {
    const parse = parseIfConditions(group([equalsActive, equalsActive], 'or'));
    expect(parse).toMatchObject({
      ok: false,
      code: 'multi-condition',
      reason: 'the node combines 2 conditions with OR',
    });
  });

  it('refuses the legacy IF v1 parameter shape by name', () => {
    const parse = parseIfConditions({
      conditions: { string: [{ value1: '={{$json.a}}', operation: 'equal', value2: 'x' }] },
    });
    expect(parse).toMatchObject({ ok: false, code: 'no-condition' });
    expect(parse.ok === false && parse.reason).toContain('legacy IF shape');
  });

  it('refuses an empty or operator-less condition', () => {
    expect(parseIfConditions({})).toMatchObject({ ok: false, code: 'no-condition' });
    expect(parseIfConditions(group([]))).toMatchObject({ ok: false, code: 'no-condition' });
    expect(parseIfConditions(group([{ leftValue: '={{$json.a}}' }]))).toMatchObject({
      ok: false,
      code: 'no-condition',
      reason: 'the node declares no operator',
    });
  });

  it('refuses a rightValue that is itself an expression', () => {
    const parse = parseIfConditions(
      group([
        {
          leftValue: '={{$json.a}}',
          rightValue: '={{$json.b}}',
          operator: { type: 'string', operation: 'equals' },
        },
      ]),
    );
    expect(parse).toMatchObject({ ok: false, code: 'computed-value' });
  });

  it('is shared verbatim by Filter, which carries no ConditionSpec at all', () => {
    expect(parseFilterConditions(group([equalsActive]))).toEqual(
      parseIfConditions(group([equalsActive])),
    );
  });
});

describe('parseSwitchRule', () => {
  const withConditions = {
    rules: { values: [{ conditions: { conditions: [equalsActive] }, outputKey: 'vip' }] },
  };

  it('counts rules the way forks.ts does', () => {
    expect(switchRuleCount(withConditions)).toBe(1);
    expect(switchRuleCount({ rules: { rules: [{}, {}] } })).toBe(2);
    expect(switchRuleCount({})).toBe(0);
  });

  it('parses a v3 rule that carries conditions', () => {
    const parse = parseSwitchRule(withConditions, 0);
    expect(parse.ok && parse.condition.right).toBe('active');
  });

  it("reports branching.json's condition-less rules by index", () => {
    // rules.values there is [{outputKey:'vip'}, …]: forks.ts still discovers
    // case-0/1/2 from the *count*, so these branches exist with nothing to solve.
    const bare = { rules: { values: [{ outputKey: 'vip' }, { outputKey: 'pro' }] } };
    expect(parseSwitchRule(bare, 1)).toMatchObject({
      ok: false,
      code: 'no-condition',
      reason: 'rule 1 has no conditions to invert',
    });
  });

  it('names the legacy Switch shape and the missing-rule case', () => {
    expect(
      parseSwitchRule({ rules: { rules: [{ operation: 'equal', value2: 'x' }] } }, 0),
    ).toMatchObject({
      ok: false,
      reason: 'rule 0 uses the legacy Switch shape (value1 / operation)',
    });
    expect(parseSwitchRule(withConditions, 3)).toMatchObject({
      ok: false,
      reason: 'rule 3 is not configured',
    });
  });
});

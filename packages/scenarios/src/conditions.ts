/**
 * Fork condition parsing, re-done from `node.parameters`.
 *
 * Deliberately *not* built on `Branch.condition`. `ConditionSpec` is lossy in
 * three ways that each break a solver (`packages/core/src/forks.ts`):
 *   - it keeps `conditions[0]` and silently drops every other condition and the
 *     combinator, so a three-condition AND arrives looking like a lone
 *     `equals` — the one shape that must be refused;
 *   - `fields` is the *raw* `leftValue` (`"={{$json.body.status}}"`, leading `=`
 *     and mustaches included), not a normalized path;
 *   - a missing `operator.operation` defaults to `'equals'`, and `operator.type`
 *     is thrown away entirely. "No operator" has to be a refusal, not an
 *     assumption, and the synthesized value depends on the type.
 *
 * `ConditionSpec` is still the right thing for human-readable text, which is
 * why nothing here reaches for it: the text is rebuilt from the parse instead.
 *
 * Shapes are recognised by structure, never by `typeVersion`.
 * `examples/workflows/buggy.json` is a `typeVersion: 1` IF carrying the v2
 * parameter shape, so the version field is not a reliable discriminator.
 */
import { describeRef, parseLeftValue, type LeftRef } from './refs.js';
import type { UnsolvableCode } from './types.js';

export interface ParsedCondition {
  left: LeftRef;
  /** Normalized `operator.operation` — e.g. `'equals'`, `'notEmpty'`, `'gte'`. */
  operation: string;
  /** `operator.type` — `'string' | 'number' | 'boolean' | 'dateTime' | …`. */
  valueType?: string;
  right?: unknown;
  /** False for unary operations (`exists`, `empty`, `true`), where `right` is inert. */
  hasRight: boolean;
  /** Human-readable, for reasons and scenario descriptions. */
  text: string;
}

export type ConditionParse =
  | { ok: true; condition: ParsedCondition }
  | { ok: false; code: UnsolvableCode; reason: string; hint?: string };

/**
 * Operations that take no right-hand operand.
 *
 * n8n still stores a `rightValue` for these — `buggy.json`'s `notEmpty` carries
 * `""` — so reading it as an operand would invert the wrong thing. Hence the
 * explicit set rather than "right is empty means unary".
 */
const UNARY = new Set(['exists', 'notExists', 'empty', 'notEmpty', 'true', 'false']);

/**
 * Spelling drift across n8n versions and value types, normalized to one name
 * per semantic. Unlisted spellings pass through unchanged and are refused later
 * by the inversion table, which is the safe direction: a wrong guess produces a
 * scenario that quietly fails to take the branch while the run still passes.
 */
const ALIASES: Record<string, string> = {
  equal: 'equals',
  notEqual: 'notEquals',
  isEmpty: 'empty',
  isNotEmpty: 'notEmpty',
  isTrue: 'true',
  isFalse: 'false',
  larger: 'gt',
  largerEqual: 'gte',
  smaller: 'lt',
  smallerEqual: 'lte',
};

function normalizeOperation(raw: string): string {
  return ALIASES[raw] ?? raw;
}

function describe(left: LeftRef, operation: string, right: unknown, hasRight: boolean): string {
  const target = describeRef(left);
  return hasRight ? `${target} ${operation} ${JSON.stringify(right)}` : `${target} ${operation}`;
}

/** The v2 condition entry: `{ leftValue, rightValue, operator: { type, operation } }`. */
interface RawCondition {
  leftValue?: unknown;
  rightValue?: unknown;
  operator?: { operation?: unknown; type?: unknown };
}

/**
 * Parse one v2 `conditions` group, refusing anything with more than one member.
 *
 * `where` names the group in refusal reasons ("this IF", "rule 0") so the
 * report can point at the right thing without the caller rewriting the text.
 */
function parseGroup(group: unknown, where: string): ConditionParse {
  const list = (group as { conditions?: unknown } | undefined)?.conditions;
  if (!Array.isArray(list) || list.length === 0) {
    return {
      ok: false,
      code: 'no-condition',
      reason: `${where} has no conditions to invert`,
      hint: 'Add a condition, or drive this branch from an upstream node instead.',
    };
  }
  if (list.length > 1) {
    const combinator = String(
      (group as { combinator?: unknown }).combinator ?? 'and',
    ).toUpperCase();
    return {
      ok: false,
      code: 'multi-condition',
      reason: `${where} combines ${list.length} conditions with ${combinator}`,
      hint: 'Split the node into one condition per IF, or pin the input with a fixture.',
    };
  }

  const raw = list[0] as RawCondition;
  const operationRaw = raw.operator?.operation;
  if (typeof operationRaw !== 'string' || operationRaw === '') {
    return {
      ok: false,
      code: 'no-condition',
      reason: `${where} declares no operator`,
      hint: 'Re-save the node in n8n so it writes a complete condition.',
    };
  }
  const operation = normalizeOperation(operationRaw);
  const hasRight = !UNARY.has(operation);
  const left = parseLeftValue(raw.leftValue);

  // A computed right-hand side has no fixed value to compare against, so there
  // is nothing to write on the left that provably satisfies the condition.
  if (hasRight && typeof raw.rightValue === 'string' && raw.rightValue.startsWith('=')) {
    return {
      ok: false,
      code: 'computed-value',
      reason: `${where} compares against an expression, not a fixed value`,
      hint: 'Compare against a literal, or pin the referenced node with a fixture.',
    };
  }

  const valueType = typeof raw.operator?.type === 'string' ? raw.operator.type : undefined;
  const right = hasRight ? raw.rightValue : undefined;
  return {
    ok: true,
    condition: {
      left,
      operation,
      valueType,
      right,
      hasRight,
      text: describe(left, operation, right, hasRight),
    },
  };
}

/** True for the pre-v2 IF shape: `conditions.{string|number|boolean}` arrays. */
function isLegacyIfShape(conditions: unknown): boolean {
  if (!conditions || typeof conditions !== 'object') return false;
  return ['string', 'number', 'boolean', 'dateTime'].some((k) =>
    Array.isArray((conditions as Record<string, unknown>)[k]),
  );
}

/** IF / Filter v2: `parameters.conditions.conditions[]`. */
export function parseIfConditions(params: Record<string, unknown>): ConditionParse {
  const conditions = params.conditions;
  if (isLegacyIfShape(conditions)) {
    return {
      ok: false,
      code: 'no-condition',
      reason: 'uses the legacy IF shape (conditions.string / .number)',
      hint: 'Open the node in a recent n8n and re-save it to migrate the condition.',
    };
  }
  return parseGroup(conditions, 'the node');
}

/** Filter shares the IF v2 parameter shape, and carries no `ConditionSpec` at all. */
export function parseFilterConditions(params: Record<string, unknown>): ConditionParse {
  return parseIfConditions(params);
}

/**
 * Rule count as `forks.ts` counts it — `rules.values ?? rules.rules` — so a
 * branch id (`case-2`) always indexes the same rule the fork was built from.
 */
export function switchRuleCount(params: Record<string, unknown>): number {
  const rules = params.rules as { values?: unknown; rules?: unknown } | undefined;
  const list = rules?.values ?? rules?.rules;
  return Array.isArray(list) ? list.length : 0;
}

/** Switch v3: `parameters.rules.values[i].conditions.conditions[]`. */
export function parseSwitchRule(
  params: Record<string, unknown>,
  ruleIndex: number,
): ConditionParse {
  const rules = params.rules as { values?: unknown; rules?: unknown } | undefined;
  const list = rules?.values ?? rules?.rules;
  const rule = Array.isArray(list) ? list[ruleIndex] : undefined;
  if (rule === undefined || rule === null || typeof rule !== 'object') {
    return {
      ok: false,
      code: 'no-condition',
      reason: `rule ${ruleIndex} is not configured`,
      hint: 'The output is wired on the canvas but the Switch has no matching rule.',
    };
  }
  // Switch v2 kept the operand on the node (`parameters.value1`) and only the
  // operation per rule. Say so rather than reporting a generic empty group.
  if (!('conditions' in rule) && 'operation' in rule) {
    return {
      ok: false,
      code: 'no-condition',
      reason: `rule ${ruleIndex} uses the legacy Switch shape (value1 / operation)`,
      hint: 'Re-save the Switch in a recent n8n to migrate it to the v3 rule shape.',
    };
  }
  return parseGroup((rule as { conditions?: unknown }).conditions, `rule ${ruleIndex}`);
}

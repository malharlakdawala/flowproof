/**
 * The inversion table: condition → the value that makes it hold, or fail.
 *
 * Fully deterministic — fixed sentinels, no randomness, no clock, no model.
 * Two runs of the generator on the same workflow must produce byte-identical
 * scenarios, because a scenario is compared against a recorded run.
 *
 * The governing rule for anything not in the table is *refuse*. A guessed
 * inverse produces a scenario that quietly fails to take the branch while the
 * run still reports success — a false pass, which is strictly worse than an
 * honest gap the report can print.
 */
import { describeRef } from './refs.js';
import type { ParsedCondition } from './conditions.js';
import type { UnsolvableCode } from './types.js';

/** A single field-level write, relative to one owner's item payload. */
export type FieldWrite = { path: string; value: unknown } | { path: string; omit: true };

export type Solved =
  | { ok: true; write: FieldWrite }
  | { ok: false; code: UnsolvableCode; reason: string; hint?: string };

/** Appended to a string to produce a value that is provably different from it. */
const NEGATE_SUFFIX = '_flowproof';

/** The generic "something is here" string. Chosen to be recognisable in a trace. */
const SENTINEL = 'flowproof';

/** A fixed instant, so a dateTime scenario is reproducible next month. */
const SENTINEL_DATE = '2020-01-01T00:00:00.000Z';

/** A type-appropriate non-empty, present value. */
function presentValue(valueType: string | undefined): unknown {
  switch (valueType) {
    case 'number':
      return 1;
    case 'boolean':
      return true;
    case 'dateTime':
      return SENTINEL_DATE;
    case 'array':
      return [SENTINEL];
    case 'object':
      return { [SENTINEL]: true };
    default:
      return SENTINEL;
  }
}

/** A type-appropriate empty value. `''` is n8n's empty for everything scalar. */
function emptyValue(valueType: string | undefined): unknown {
  switch (valueType) {
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      return '';
  }
}

/** A value provably not equal to `right`. */
function differentFrom(right: unknown, valueType: string | undefined): unknown {
  if (typeof right === 'string') return `${right}${NEGATE_SUFFIX}`;
  if (typeof right === 'number') return Number.isFinite(right) ? right + 1 : 0;
  if (typeof right === 'boolean') return !right;
  // null, objects, arrays: any scalar sentinel differs. Respect the declared
  // type so a numeric field does not suddenly hold a string.
  return valueType === 'number' ? 1 : SENTINEL;
}

/**
 * A value equal to none of `values` — the Switch fallback case.
 *
 * Grows the sentinel until it collides with nothing, rather than picking a
 * random string, so the result is stable across runs.
 */
export function distinctFromAll(values: unknown[], valueType?: string): unknown {
  if (valueType === 'number') {
    let candidate = 0;
    while (values.some((v) => Number(v) === candidate)) candidate += 1;
    return candidate;
  }
  let candidate = SENTINEL;
  while (values.some((v) => String(v) === candidate)) candidate += NEGATE_SUFFIX;
  return candidate;
}

/**
 * A string that provably does not contain `sub`.
 *
 * `''` is always a correct answer for a non-empty `sub`, but a recognisable
 * sentinel reads better in a trace, so that is tried first and a single-char
 * filler second.
 */
function stringNotContaining(sub: string): string {
  if (!SENTINEL.includes(sub)) return SENTINEL;
  for (const ch of 'xqz0123456789') {
    if (!sub.includes(ch)) return ch.repeat(3);
  }
  return '';
}

/** `right` as a finite number, or `undefined` — n8n stores numeric operands as strings. */
function numericRight(cond: ParsedCondition): number | undefined {
  const r = cond.right;
  if (typeof r === 'number') return Number.isFinite(r) ? r : undefined;
  if (typeof r === 'string' && r.trim() !== '') {
    const n = Number(r);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function refuse(reason: string, hint?: string): Solved {
  return { ok: false, code: 'unsupported-operator', reason, ...(hint ? { hint } : {}) };
}

/**
 * Invert a condition so it holds (`'satisfy'`) or provably fails (`'negate'`).
 *
 * The returned {@link FieldWrite} is relative to the owner of the condition's
 * left-hand side; working out *which* payload that is belongs to `graph.ts`.
 */
export function solveCondition(cond: ParsedCondition, sense: 'satisfy' | 'negate'): Solved {
  // There has to be a field to assign. A literal or an expression we would not
  // invert is caught here so no caller can skip the check.
  if (cond.left.kind === 'literal') {
    return {
      ok: false,
      code: 'constant-value',
      reason: `the condition tests the constant ${describeRef(cond.left)}`,
      hint: 'Reference a field with an expression so a scenario has something to set.',
    };
  }
  if (cond.left.kind === 'computed') {
    return {
      ok: false,
      code: 'computed-value',
      reason: `cannot invert the expression ${describeRef(cond.left)}`,
      hint: 'Compute the value in an upstream node and test that plain field instead.',
    };
  }

  const path = cond.left.path;
  const type = cond.valueType;
  const set = (value: unknown): Solved => ({ ok: true, write: { path, value } });
  const omit = (): Solved => ({ ok: true, write: { path, omit: true } });
  /** Pick by sense, so each case reads as "what satisfies / what fails". */
  const pick = (satisfy: () => Solved, negate: () => Solved): Solved =>
    sense === 'satisfy' ? satisfy() : negate();

  switch (cond.operation) {
    // --- Presence and emptiness (unary) ------------------------------------
    case 'exists':
      return pick(() => set(presentValue(type)), omit);
    case 'notExists':
      return pick(omit, () => set(presentValue(type)));
    case 'empty':
      return pick(
        () => set(emptyValue(type)),
        () => set(presentValue(type)),
      );
    case 'notEmpty':
      return pick(
        () => set(presentValue(type)),
        () => set(emptyValue(type)),
      );
    case 'true':
      return pick(
        () => set(true),
        () => set(false),
      );
    case 'false':
      return pick(
        () => set(false),
        () => set(true),
      );
  }

  if (!cond.hasRight || cond.right === undefined) {
    return refuse(
      `"${cond.operation}" needs a value to compare against`,
      'Fill in the right-hand side of the condition in n8n.',
    );
  }

  switch (cond.operation) {
    // --- Equality ----------------------------------------------------------
    case 'equals':
      return pick(
        () => set(cond.right),
        () => set(differentFrom(cond.right, type)),
      );
    case 'notEquals':
      return pick(
        () => set(differentFrom(cond.right, type)),
        () => set(cond.right),
      );

    // --- Ordering. Only numbers: `after`/`before` fall through to a refusal,
    // because inverting a date comparison also has to respect the field's
    // format, and getting that wrong is a silent false pass.
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const n = numericRight(cond);
      if (n === undefined) {
        return refuse(
          `"${cond.operation}" needs a numeric value, not ${JSON.stringify(cond.right)}`,
          'Set the comparison value to a number.',
        );
      }
      // The satisfying and failing sides of each boundary, in that order.
      const sides: Record<string, [number, number]> = {
        gt: [n + 1, n],
        gte: [n, n - 1],
        lt: [n - 1, n],
        lte: [n, n + 1],
      };
      const [yes, no] = sides[cond.operation]!;
      return set(sense === 'satisfy' ? yes : no);
    }

    // --- Substrings --------------------------------------------------------
    case 'contains':
    case 'notContains':
    case 'startsWith':
    case 'notStartsWith':
    case 'endsWith':
    case 'notEndsWith': {
      const sub = String(cond.right);
      if (sub === '') {
        return refuse(
          `"${cond.operation}" is undecidable: every string contains ""`,
          'Give the condition a non-empty value to match on.',
        );
      }
      // A string both starts with, ends with and contains itself, so `sub` is
      // the one value that satisfies all three; a string missing `sub`
      // entirely fails all three.
      const matches = () => set(sub);
      const misses = () => set(stringNotContaining(sub));
      const negated = cond.operation.startsWith('not');
      return pick(negated ? misses : matches, negated ? matches : misses);
    }

    // --- Explicit refusals -------------------------------------------------
    case 'regex':
    case 'notRegex':
      return refuse(
        'a regex has no deterministic inverse',
        'Replace the regex with equals/contains, or cover this branch by hand.',
      );
    case 'after':
    case 'before':
    case 'afterOrEquals':
    case 'beforeOrEquals':
      return refuse(
        `date comparison "${cond.operation}" is not inverted yet`,
        'Compare a numeric timestamp instead, or cover this branch by hand.',
      );

    default:
      return refuse(
        `unknown operator "${cond.operation}"`,
        'File an issue with the node type so the operator can be supported.',
      );
  }
}

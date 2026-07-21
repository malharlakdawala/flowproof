/**
 * Expression extraction (spec §6.1 item 5).
 *
 * n8n expressions are strings that begin with "=" and contain `{{ ... }}`
 * mustache blocks. We walk every parameter value, record the location of each
 * expression, and best-effort extract the field references it depends on
 * (used by lint's unsafe-expression rule and, later, data synthesis).
 */
import type { ExpressionRef } from './types.js';

const MUSTACHE = /\{\{([\s\S]*?)\}\}/g;

/**
 * Field reference patterns inside an expression. Best-effort — n8n expressions
 * are JS-ish, so we capture the common shapes rather than fully parsing.
 *   $json.foo / $json['foo'] / $json.foo.bar
 *   $node["Name"].json.foo / $('Name').item.json.foo
 *   $input.item.json.foo
 */
const FIELD_PATTERNS: RegExp[] = [
  /\$json(?:\.[A-Za-z0-9_$]+|\[['"][^'"]+['"]\])+/g,
  /\$input\.(?:item|first\(\)|last\(\)|all\(\))?\.?json(?:\.[A-Za-z0-9_$]+|\[['"][^'"]+['"]\])+/g,
  /\$\(?['"][^'"]+['"]\)?(?:\.item|\.first\(\)|\.last\(\))?\.json(?:\.[A-Za-z0-9_$]+|\[['"][^'"]+['"]\])+/g,
  /\$node\[['"][^'"]+['"]\]\.json(?:\.[A-Za-z0-9_$]+|\[['"][^'"]+['"]\])+/g,
];

/** Extract distinct field-reference tokens from a single expression body. */
export function extractReferencedFields(expression: string): string[] {
  const found = new Set<string>();
  for (const pattern of FIELD_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(expression)) !== null) {
      found.add(m[0]);
      if (m.index === pattern.lastIndex) pattern.lastIndex++;
    }
  }
  return [...found];
}

/** True if a string value is an n8n expression (leading "=" with a mustache block). */
export function isExpressionString(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('=') && value.includes('{{');
}

/**
 * Recursively walk a parameters object and collect every expression, recording
 * its dotted parameter path.
 */
export function extractExpressions(
  nodeName: string,
  parameters: Record<string, unknown>,
): ExpressionRef[] {
  const refs: ExpressionRef[] = [];

  const walk = (value: unknown, path: string): void => {
    if (isExpressionString(value)) {
      const body = value.slice(1); // drop leading "="
      const fields = new Set<string>();
      MUSTACHE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = MUSTACHE.exec(body)) !== null) {
        for (const f of extractReferencedFields(m[1] ?? '')) fields.add(f);
      }
      refs.push({
        nodeName,
        parameterPath: path,
        expression: body,
        referencedFields: [...fields],
      });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        walk(v, path ? `${path}.${k}` : k);
      }
    }
  };

  walk(parameters, '');
  return refs;
}

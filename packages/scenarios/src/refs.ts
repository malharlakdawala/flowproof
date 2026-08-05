/**
 * What a condition's `leftValue` points at.
 *
 * This is deliberately stricter than core's `extractReferencedFields`. That one
 * *finds* references inside prose (`"Hello {{$json.name}}, you owe {{$json.a+1}}"`)
 * and a partial match is a useful signal there. Here a partial match means the
 * value is computed, and writing to the fragment we recognised would produce a
 * scenario that quietly fails to take the branch — worse than an honest gap,
 * because the run still passes. So the whole string has to be one leading-`=`
 * single-mustache expression whose body is nothing but a field path.
 */

/** What a condition's `leftValue` points at. */
export type LeftRef =
  /** `$json.a.b`, `$input.item.json.a` — the owner is whatever feeds the fork node. */
  | { kind: 'implicit'; path: string }
  /** `$node["X"].json.a`, `$('X').item.json.a` — the owner is named. */
  | { kind: 'named'; nodeName: string; path: string }
  /** Not an expression at all. */
  | { kind: 'literal'; value: unknown }
  /** An expression we refuse to invert (arithmetic, calls, multiple mustaches…). */
  | { kind: 'computed'; text: string };

/** The entire value must be one `={{ … }}`, with no literal text around it. */
const SINGLE_MUSTACHE = /^=\s*\{\{([\s\S]*)\}\}\s*$/;

/** Roots resolving to "whatever feeds the node holding the condition". */
const IMPLICIT_ROOT = /^\$(?:json|input(?:\.(?:item|first\(\)|last\(\)))?\.json)/;
/** `$node["Name"].json…` */
const NODE_ROOT = /^\$node\[\s*['"]([^'"]+)['"]\s*\]\.json/;
/** `$('Name').item.json…`, `$("Name").first().json…` */
const CALL_ROOT = /^\$\(\s*['"]([^'"]+)['"]\s*\)(?:\.(?:item|first\(\)|last\(\)))?\.json/;

/**
 * One or more `.key` / `['key']` segments and nothing else.
 *
 * Numeric indices (`items[0]`) are excluded on purpose: writing one means
 * materialising an array of the right length, which the write model does not
 * express. They fall through to `computed`.
 */
const SEGMENTS = /^(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\[\s*['"][^'"\]]+['"]\s*\])+$/;

/**
 * Strip bracket quoting so `a['b'].c` and `a.b.c` normalize the same. Same rule
 * as `normalizePath` in `packages/mock/src/contracts.ts`, so a solved write
 * lands on the field a fixture contract names.
 */
function normalizePath(path: string): string {
  return path
    .replace(/\[\s*['"]([^'"\]]+)['"]\s*\]/g, '.$1')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');
}

/**
 * Classify a raw `leftValue` as read straight off `node.parameters` — including
 * the leading `=` and the mustaches, e.g. `"={{$json.body.status}}"`.
 */
export function parseLeftValue(raw: unknown): LeftRef {
  if (typeof raw !== 'string') return { kind: 'literal', value: raw };

  const mustache = SINGLE_MUSTACHE.exec(raw);
  if (!mustache) {
    // A leading '=' is an expression to n8n even without mustaches (`=$json.a`),
    // just not one we recognise. Without it the value is a plain literal.
    return raw.startsWith('=')
      ? { kind: 'computed', text: raw.slice(1) }
      : { kind: 'literal', value: raw };
  }
  const body = mustache[1]!.trim();

  const named = NODE_ROOT.exec(body) ?? CALL_ROOT.exec(body);
  if (named) {
    const tail = body.slice(named[0].length);
    if (!SEGMENTS.test(tail)) return { kind: 'computed', text: body };
    return { kind: 'named', nodeName: named[1]!, path: normalizePath(tail) };
  }

  const implicit = IMPLICIT_ROOT.exec(body);
  if (implicit) {
    const tail = body.slice(implicit[0].length);
    // A bare `$json` with no path tests the whole item; there is no field to set.
    if (!SEGMENTS.test(tail)) return { kind: 'computed', text: body };
    return { kind: 'implicit', path: normalizePath(tail) };
  }

  return { kind: 'computed', text: body };
}

/** How a reference reads in a message. */
export function describeRef(ref: LeftRef): string {
  switch (ref.kind) {
    case 'implicit':
      return `$json.${ref.path}`;
    case 'named':
      return `$node["${ref.nodeName}"].json.${ref.path}`;
    case 'literal':
      return JSON.stringify(ref.value) ?? String(ref.value);
    case 'computed':
      return `{{${ref.text}}}`;
  }
}

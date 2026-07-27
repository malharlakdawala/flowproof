/**
 * Field contracts — what the rest of the workflow reads off each mocked node.
 *
 * A fixture has to satisfy whatever downstream expressions dereference, and the
 * workflow already tells us what that is: `packages/core/src/expressions.ts`
 * extracts every expression and its field references. This maps those
 * references back to the node that must produce them.
 *
 * That contract is what makes fixture scaffolding useful, and it is the same
 * input AI fixture synthesis will consume (issue #16) — so it lives here beside
 * the fixture format rather than in the CLI.
 */
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { FixtureSet, FixtureItem } from './compile.js';

/** Field paths (dotted, e.g. `customer.email`) keyed by producing node name. */
export type FieldContracts = Map<string, Set<string>>;

/** `$node["Name"].json.a.b` / `$('Name').item.json.a` → ['Name', 'a.b'] */
const NAMED = [
  /^\$node\[['"]([^'"]+)['"]\]\.json((?:\.|\[).+)$/,
  /^\$\(?['"]([^'"]+)['"]\)?(?:\.item|\.first\(\)|\.last\(\))?\.json((?:\.|\[).+)$/,
];

/** `$json.a.b` / `$input.item.json.a` → 'a.b' (owner comes from the graph). */
const IMPLICIT = [/^\$json((?:\.|\[).+)$/, /^\$input(?:\.[A-Za-z0-9_$()]+)*\.json((?:\.|\[).+)$/];

/** Strip bracket quoting so `a['b'].c` and `a.b.c` normalize the same. */
function normalizePath(path: string): string {
  return path
    .replace(/\[['"]([^'"]+)['"]\]/g, '.$1')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');
}

function add(contracts: FieldContracts, node: string, path: string): void {
  const clean = normalizePath(path);
  if (!clean) return;
  if (!contracts.has(node)) contracts.set(node, new Set());
  contracts.get(node)!.add(clean);
}

/**
 * Work out which node must produce each referenced field.
 *
 * Named references (`$node["X"]`) name their producer directly. Bare `$json`
 * refers to whatever feeds the node holding the expression, so it is attributed
 * to that node's upstream neighbours — missing this leaves the most common
 * expression form unattributed, which makes a scaffold look empty for
 * workflows that are actually well covered.
 */
export function fieldContracts(model: WorkflowModel): FieldContracts {
  const contracts: FieldContracts = new Map();

  const upstreamOf = (nodeName: string): string[] =>
    model.edges.filter((e) => e.to === nodeName && e.connectionType === 'main').map((e) => e.from);

  for (const ref of model.expressions) {
    for (const field of ref.referencedFields) {
      let matched = false;

      for (const pattern of NAMED) {
        const m = pattern.exec(field);
        if (m) {
          add(contracts, m[1]!, m[2]!);
          matched = true;
          break;
        }
      }
      if (matched) continue;

      for (const pattern of IMPLICIT) {
        const m = pattern.exec(field);
        if (m) {
          for (const producer of upstreamOf(ref.nodeName)) add(contracts, producer, m[1]!);
          break;
        }
      }
    }
  }

  return contracts;
}

/** Expand dotted paths into a nested object of placeholder values. */
function placeholderItem(fields: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of fields) {
    const parts = path.split('.');
    let cursor = out;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) {
        cursor[part] = `TODO:${path}`;
        return;
      }
      if (typeof cursor[part] !== 'object' || cursor[part] === null) cursor[part] = {};
      cursor = cursor[part] as Record<string, unknown>;
    });
  }
  return out;
}

/**
 * Build a fixture template for every node that needs mocking.
 *
 * Placeholders are `TODO:<path>` so an unedited template is obvious both in a
 * diff and in a run's output — a fixture that silently looks plausible is worse
 * than one that shouts.
 */
export function scaffoldFixtures(model: WorkflowModel): FixtureSet {
  const contracts = fieldContracts(model);
  const fixtures: FixtureSet = {};

  for (const node of model.nodes) {
    if (node.purity === 'pure' || node.disabled) continue;
    const fields = contracts.get(node.name);
    const item: FixtureItem = {
      json: fields && fields.size > 0 ? placeholderItem(fields) : { TODO: 'no fields detected' },
    };
    fixtures[node.name] = [item];
  }

  return fixtures;
}

/** Node names whose fixture still contains an untouched placeholder. */
export function unfilledFixtures(fixtures: FixtureSet): string[] {
  const hasTodo = (value: unknown): boolean => {
    if (typeof value === 'string')
      return value.startsWith('TODO:') || value === 'no fields detected';
    if (Array.isArray(value)) return value.some(hasTodo);
    if (value && typeof value === 'object') return Object.values(value).some(hasTodo);
    return false;
  };
  return Object.entries(fixtures)
    .filter(([, fixture]) => hasTodo(fixture))
    .map(([name]) => name);
}

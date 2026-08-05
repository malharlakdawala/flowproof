/**
 * The Requirement IR and its algebra.
 *
 * A {@link Requirement} is what one branch needs from the world, expressed only
 * in terms of things FlowProof can actually set: field writes, item counts and
 * forced failures, each attributed to a writable owner. Keeping branches in this
 * form until the very end is what makes merging possible — two branches share a
 * run iff their requirements merge without conflict, which is a cheap structural
 * check rather than a semantic argument about conditions.
 */
import type { FixtureItem, FixtureSet } from '@malharlakdawala/flowproof-mock';
import type { FieldWrite } from './solve.js';
import type { OwnerKey } from './graph.js';
import type { BranchTarget } from './types.js';

export type Write = FieldWrite & { owner: OwnerKey };
export interface Count {
  owner: OwnerKey;
  count: number;
}

/** What one branch (plus everything upstream of it) needs from the world. */
export interface Requirement {
  writes: Write[];
  counts: Count[];
  /** Owners that must throw — realized as an `{ $error: … }` fixture. */
  failures: OwnerKey[];
  /** Caveats that survive into {@link Scenario.notes}. */
  notes: string[];
}

export const EMPTY_REQUIREMENT: Requirement = { writes: [], counts: [], failures: [], notes: [] };

/** Structural equality over the JSON-safe values the solver produces. */
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Merge two requirements, or `undefined` when they cannot share a run.
 *
 * Conflicts are exactly: the same field wanted at two different values, a field
 * wanted both set and absent, two different item counts for one owner, and a
 * write or count on an owner another branch needs to fail (a failing fixture
 * emits nothing, so its payload is gone). That last one is why a node's error
 * branch always gets its own scenario, and the count rule is why a loop's
 * `one-item` and `many-items` cannot be combined.
 */
export function mergeRequirements(a: Requirement, b: Requirement): Requirement | undefined {
  const writes = [...a.writes];
  for (const w of b.writes) {
    const existing = writes.find((x) => x.owner === w.owner && x.path === w.path);
    if (!existing) {
      writes.push(w);
      continue;
    }
    // "set to X" and "must be absent" are irreconcilable, and so are two
    // different values for one field.
    if ('omit' in existing !== 'omit' in w) return undefined;
    if (!('omit' in w) && !sameValue((existing as { value?: unknown }).value, w.value)) {
      return undefined;
    }
  }

  const counts = [...a.counts];
  for (const c of b.counts) {
    const existing = counts.find((x) => x.owner === c.owner);
    if (!existing) {
      counts.push(c);
      continue;
    }
    if (existing.count !== c.count) return undefined;
  }

  const failures = [...new Set([...a.failures, ...b.failures])];
  for (const owner of failures) {
    if (writes.some((w) => w.owner === owner)) return undefined;
    if (counts.some((c) => c.owner === owner)) return undefined;
  }

  return { writes, counts, failures, notes: [...new Set([...a.notes, ...b.notes])] };
}

/** Set `path` (dotted) inside an item's `json`, creating objects on the way down. */
function deepSet(json: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cursor: Record<string, unknown> = json;
  for (const key of parts.slice(0, -1)) {
    const next = cursor[key];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]!] = value;
}

/** Remove `path`, so an `exists` condition fails. */
function deepDelete(json: Record<string, unknown>, path: string): void {
  const parts = path.split('.');
  let cursor: Record<string, unknown> = json;
  for (const key of parts.slice(0, -1)) {
    const next = cursor[key];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) return;
    cursor = next as Record<string, unknown>;
  }
  delete cursor[parts[parts.length - 1]!];
}

/**
 * Normalize a fixture to the item array n8n expects, mirroring the shorthands
 * `compileWorkflow` accepts (a bare object is one item; a bare payload array is
 * wrapped). A `$error` fixture has no items and is replaced wholesale instead.
 */
function toItems(fixture: unknown): FixtureItem[] {
  if (Array.isArray(fixture)) {
    return fixture.map((item) =>
      item && typeof item === 'object' && 'json' in item
        ? (item as FixtureItem)
        : { json: (item ?? {}) as Record<string, unknown> },
    );
  }
  if (fixture && typeof fixture === 'object' && !('$error' in fixture)) {
    return [{ json: fixture as Record<string, unknown> }];
  }
  return [{ json: {} }];
}

/** Grow or shrink an item list to exactly `count`, cycling the existing items. */
function resize(items: FixtureItem[], count: number): FixtureItem[] {
  if (count === 0) return [];
  const source = items.length > 0 ? items : [{ json: {} }];
  return Array.from({ length: count }, (_, i) => structuredClone(source[i % source.length]!));
}

/**
 * Turn a requirement into the two arguments `compileWorkflow()` takes.
 *
 * Writes land in *every* item of the owner's payload, not just the first: an
 * IF/Filter condition is evaluated per item, so a payload where only item 0
 * satisfies it splits across both outputs and the scenario covers neither
 * branch cleanly. Counts are applied first so the writes reach the new items too.
 */
export function applyRequirement(
  requirement: Requirement,
  baseFixtures: FixtureSet,
): { triggerInput: FixtureItem[]; fixtures: FixtureSet } {
  const fixtures: FixtureSet = structuredClone(baseFixtures);
  const items = new Map<OwnerKey, FixtureItem[]>();

  const payload = (owner: OwnerKey): FixtureItem[] => {
    let existing = items.get(owner);
    if (!existing) {
      existing = toItems(owner === '' ? undefined : fixtures[owner]);
      items.set(owner, existing);
    }
    return existing;
  };

  for (const c of requirement.counts) items.set(c.owner, resize(payload(c.owner), c.count));
  for (const w of requirement.writes) {
    for (const item of payload(w.owner)) {
      if ('omit' in w) deepDelete(item.json, w.path);
      else deepSet(item.json, w.path, structuredClone(w.value));
    }
  }

  for (const [owner, list] of items) {
    if (owner !== '') fixtures[owner] = list;
  }
  // Failures overwrite the payload entirely, and mergeRequirements guarantees no
  // owner is both written and failed. The trigger input is never failed: an
  // error fork always resolves to the fork node's own fixture.
  for (const owner of requirement.failures) {
    if (owner === '') continue;
    fixtures[owner] = { $error: { message: `FlowProof forced "${owner}" to fail` } };
  }

  return { triggerInput: items.get('') ?? [{ json: {} }], fixtures };
}

/** Longest slug we will build. A scenario name becomes a filename. */
const MAX_NAME = 60;

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME)
    .replace(/-+$/, '');
  return slug === '' ? 'scenario' : slug;
}

/**
 * A stable, filesystem-safe name for a scenario.
 *
 * Constrained to `[a-z0-9-]` because it becomes `workflowId`, and
 * `LocalSession.load` writes `${workflow.id}.json`. `taken` is mutated so
 * repeated calls in one generation stay unique.
 */
export function scenarioName(targets: BranchTarget[], taken: Set<string>): string {
  const base = targets.length === 0 ? 'default' : slugify(targets[0]!);
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}-${n}`;
  taken.add(name);
  return name;
}

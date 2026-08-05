/**
 * Fork discovery (spec §6.1 item 4).
 *
 * A Fork is a node with more than one semantically distinct output path — the
 * unit of branch coverage. We discover:
 *   - IF        → true (0) / false (1)
 *   - Switch    → one branch per configured rule (+ fallback if configured)
 *   - Filter    → item-level passed / filtered-out (modelled as a 2-branch target)
 *   - Loop      → done (0) / loop (1), plus cardinality targets zero/one/many items
 *   - Error     → onError branch for any node with an error output wired/configured
 */
import type { NodeModel, EdgeModel, Fork, Branch, ConditionSpec } from './types.js';
import type { NodeBehaviorRegistry } from './registry.js';

function maxWiredOutputIndex(nodeName: string, edges: EdgeModel[]): number {
  let max = -1;
  for (const e of edges) {
    if (e.from === nodeName && e.connectionType === 'main') {
      if (e.fromOutputIndex > max) max = e.fromOutputIndex;
    }
  }
  return max;
}

function ifCondition(
  params: Record<string, unknown>,
  branch: 'true' | 'false',
): ConditionSpec | undefined {
  // n8n IF v2: parameters.conditions.conditions[] = { leftValue, operator: {type, operation}, rightValue }
  const conditions = (params.conditions as { conditions?: unknown[] } | undefined)?.conditions;
  if (!Array.isArray(conditions) || conditions.length === 0) return undefined;
  const first = conditions[0] as {
    leftValue?: unknown;
    rightValue?: unknown;
    operator?: { operation?: string; type?: string };
  };
  const op = first.operator?.operation ?? 'equals';
  const left = String(first.leftValue ?? '');
  const right = first.rightValue;
  const fields = /\{\{([\s\S]*?)\}\}/.test(left) ? [left] : left ? [left] : [];
  return {
    description:
      branch === 'true'
        ? `${left} ${op} ${JSON.stringify(right)}`
        : `NOT (${left} ${op} ${JSON.stringify(right)})`,
    fields,
    operator: op,
    value: right,
  };
}

function switchBranches(node: NodeModel, edges: EdgeModel[]): Branch[] {
  const params = node.parameters;
  const rules =
    (params.rules as { values?: unknown[]; rules?: unknown[] } | undefined) ?? undefined;
  const ruleList = rules?.values ?? rules?.rules ?? [];
  let outputs = Array.isArray(ruleList) ? ruleList.length : 0;

  // Fallback / default output.
  const options = params.options as { fallbackOutput?: unknown } | undefined;
  const hasFallback =
    options?.fallbackOutput === 'extra' ||
    typeof options?.fallbackOutput === 'number' ||
    params.fallbackOutput === 'extra';

  const branches: Branch[] = [];
  for (let i = 0; i < outputs; i++) {
    branches.push({ id: `case-${i}`, label: `case ${i}`, outputIndex: i });
  }
  if (hasFallback) {
    branches.push({ id: 'fallback', label: 'fallback', outputIndex: outputs });
    outputs += 1;
  }

  // Don't miss outputs that are wired on the canvas but not parseable from params.
  //
  // The error output is excluded: n8n appends it after the regular outputs, so
  // on a Switch with `onError: continueErrorOutput` the highest wired main slot
  // *is* the error slot. Back-filling it as a case invented a branch n8n never
  // produces — permanently uncovered, dragging every coverage percentage down —
  // and pushed errorOutputSlot() one past the truth, which made
  // `dangling-error-output` fire at severity error on correctly wired Switches.
  const wiredMax = maxWiredOutputIndex(node.name, edges) - (node.hasErrorOutput ? 1 : 0);
  for (let i = outputs; i <= wiredMax; i++) {
    branches.push({ id: `case-${i}`, label: `case ${i}`, outputIndex: i });
  }

  // Degenerate config: still expose at least the wired outputs, or a single case.
  if (branches.length === 0) {
    branches.push({ id: 'case-0', label: 'case 0', outputIndex: 0 });
  }
  return branches;
}

/** Build the full set of forks for a workflow. */
export function buildForks(
  nodes: NodeModel[],
  edges: EdgeModel[],
  registry: NodeBehaviorRegistry,
): Fork[] {
  const forks: Fork[] = [];

  for (const node of nodes) {
    if (node.disabled) continue;
    const type = node.type;
    const behavior = registry.get(type);

    if (type.endsWith('.if')) {
      forks.push({
        nodeName: node.name,
        kind: 'if',
        branches: [
          {
            id: 'true',
            label: 'true',
            outputIndex: 0,
            condition: ifCondition(node.parameters, 'true'),
          },
          {
            id: 'false',
            label: 'false',
            outputIndex: 1,
            condition: ifCondition(node.parameters, 'false'),
          },
        ],
      });
    } else if (type.endsWith('.switch')) {
      forks.push({ nodeName: node.name, kind: 'switch', branches: switchBranches(node, edges) });
    } else if (type.endsWith('.filter')) {
      forks.push({
        nodeName: node.name,
        kind: 'filter',
        branches: [
          { id: 'passed', label: 'kept', outputIndex: 0 },
          { id: 'filtered-out', label: 'dropped' },
        ],
      });
    } else if (type.endsWith('.splitInBatches') || behavior?.forks?.kind === 'loop') {
      forks.push({
        nodeName: node.name,
        kind: 'loop',
        branches: [
          { id: 'done', label: 'done', outputIndex: 0 },
          { id: 'loop', label: 'loop', outputIndex: 1 },
          { id: 'zero-items', label: 'zero items' },
          { id: 'one-item', label: 'one item' },
          { id: 'many-items', label: 'many items' },
        ],
      });
    }

    // Error routing is an independent coverage target, orthogonal to the above.
    const hasWiredErrorOut = edges.some(
      (e) => e.from === node.name && e.connectionType === 'error',
    );
    if (node.hasErrorOutput || hasWiredErrorOut) {
      forks.push({
        nodeName: node.name,
        kind: 'error',
        branches: [{ id: 'error', label: 'onError' }],
      });
    }
  }

  return forks;
}

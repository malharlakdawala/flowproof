/**
 * WorkflowModel builder (spec §6.1).
 *
 * Turns raw n8n workflow JSON into FlowProof's normalized, immutable model:
 * nodes indexed by id and name, typed edges preserving output index and
 * connection type, discovered forks, extracted expressions, and graph helpers.
 */
import type {
  RawN8nWorkflow,
  RawN8nNode,
  NodeModel,
  EdgeModel,
  Fork,
  ExpressionRef,
  WorkflowModel,
} from './types.js';
import { NodeBehaviorRegistry, defaultRegistry } from './registry.js';
import { extractExpressions } from './expressions.js';
import { buildForks } from './forks.js';

export class WorkflowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowValidationError';
  }
}

export interface BuildOptions {
  registry?: NodeBehaviorRegistry;
  /** n8n version the workflow was exported from, if known (from meta/instance). */
  n8nVersion?: string;
}

class WorkflowModelImpl implements WorkflowModel {
  readonly id?: string;
  readonly name: string;
  readonly n8nVersion?: string;
  readonly nodes: NodeModel[];
  readonly edges: EdgeModel[];
  readonly forks: Fork[];
  readonly triggers: NodeModel[];
  readonly expressions: ExpressionRef[];
  readonly pinData?: Record<string, unknown[]>;
  readonly raw: RawN8nWorkflow;

  private readonly byName: Map<string, NodeModel>;
  private readonly byId: Map<string, NodeModel>;
  private readonly outAdj: Map<string, string[]>;
  private readonly inAdj: Map<string, string[]>;

  constructor(init: {
    id?: string;
    name: string;
    n8nVersion?: string;
    nodes: NodeModel[];
    edges: EdgeModel[];
    forks: Fork[];
    triggers: NodeModel[];
    expressions: ExpressionRef[];
    pinData?: Record<string, unknown[]>;
    raw: RawN8nWorkflow;
  }) {
    this.id = init.id;
    this.name = init.name;
    this.n8nVersion = init.n8nVersion;
    this.nodes = Object.freeze([...init.nodes]) as NodeModel[];
    this.edges = Object.freeze([...init.edges]) as EdgeModel[];
    this.forks = Object.freeze([...init.forks]) as Fork[];
    this.triggers = Object.freeze([...init.triggers]) as NodeModel[];
    this.expressions = Object.freeze([...init.expressions]) as ExpressionRef[];
    this.pinData = init.pinData;
    this.raw = init.raw;

    this.byName = new Map(this.nodes.map((n) => [n.name, n]));
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.outAdj = new Map();
    this.inAdj = new Map();
    for (const e of this.edges) {
      (this.outAdj.get(e.from) ?? this.outAdj.set(e.from, []).get(e.from)!).push(e.to);
      (this.inAdj.get(e.to) ?? this.inAdj.set(e.to, []).get(e.to)!).push(e.from);
    }
  }

  getNode(nameOrId: string): NodeModel | undefined {
    return this.byName.get(nameOrId) ?? this.byId.get(nameOrId);
  }

  downstreamOf(nodeName: string): NodeModel[] {
    return this.uniqueNodes(this.reachable(nodeName, this.outAdj));
  }

  upstreamOf(nodeName: string): NodeModel[] {
    return this.uniqueNodes(this.reachable(nodeName, this.inAdj));
  }

  pathsToBranch(fork: Fork, branchId: string): NodeModel[][] {
    if (!fork.branches.some((b) => b.id === branchId)) return [];
    // A branch is an output of the fork node; reaching it means reaching the
    // fork node. Enumerate simple paths from each trigger to the fork node.
    const target = fork.nodeName;
    const roots = this.triggers.length > 0 ? this.triggers : this.rootNodes();
    const paths: NodeModel[][] = [];
    const MAX_PATHS = 200;

    const dfs = (current: string, trail: string[], seen: Set<string>): void => {
      if (paths.length >= MAX_PATHS) return;
      if (current === target) {
        paths.push(trail.map((n) => this.byName.get(n)!).filter(Boolean));
        return;
      }
      for (const next of this.outAdj.get(current) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        dfs(next, [...trail, next], seen);
        seen.delete(next);
      }
    };

    for (const root of roots) {
      dfs(root.name, [root.name], new Set([root.name]));
    }
    return paths;
  }

  private reachable(start: string, adj: Map<string, string[]>): string[] {
    const out: string[] = [];
    const seen = new Set<string>([start]);
    const queue = [...(adj.get(start) ?? [])];
    while (queue.length) {
      const n = queue.shift()!;
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(n);
      queue.push(...(adj.get(n) ?? []));
    }
    return out;
  }

  private uniqueNodes(names: string[]): NodeModel[] {
    const out: NodeModel[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      const node = this.byName.get(name);
      if (node) out.push(node);
    }
    return out;
  }

  private rootNodes(): NodeModel[] {
    return this.nodes.filter((n) => !this.inAdj.get(n.name)?.length);
  }
}

function toNodeModel(raw: RawN8nNode, registry: NodeBehaviorRegistry): NodeModel {
  const onError = raw.onError;
  const hasErrorOutput = onError === 'continueErrorOutput';
  const continuesOnFail =
    raw.continueOnFail === true ||
    onError === 'continueRegularOutput' ||
    onError === 'continueErrorOutput';
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    typeVersion: raw.typeVersion ?? 1,
    parameters: raw.parameters ?? {},
    purity: registry.purityOf(raw.type),
    isTrigger: registry.isTrigger(raw.type),
    hasErrorOutput,
    continuesOnFail,
    disabled: raw.disabled === true,
    credentials: raw.credentials,
  };
}

function buildEdges(raw: RawN8nWorkflow): EdgeModel[] {
  const edges: EdgeModel[] = [];
  const connections = raw.connections ?? {};
  for (const [fromName, byType] of Object.entries(connections)) {
    for (const [connectionType, outputs] of Object.entries(byType)) {
      // n8n wires the error output as an extra "main" output slot appended
      // after the node's regular outputs, and surfaces it via node.onError.
      // There is no "error" connection type — a connection keyed that way is
      // silently ignored at run time (see #22). We treat the map key verbatim
      // so callers can still see, and report on, keys n8n will drop.
      outputs.forEach((slot, outputIndex) => {
        if (!slot) return;
        for (const target of slot) {
          if (!target) continue;
          edges.push({
            from: fromName,
            fromOutputIndex: outputIndex,
            to: target.node,
            toInputIndex: target.index ?? 0,
            connectionType: connectionType === 'main' ? 'main' : connectionType,
          });
        }
      });
    }
  }
  return edges;
}

/**
 * Build a normalized {@link WorkflowModel} from raw n8n workflow JSON.
 * Throws {@link WorkflowValidationError} on structurally invalid input.
 */
export function buildWorkflowModel(raw: RawN8nWorkflow, opts: BuildOptions = {}): WorkflowModel {
  if (!raw || typeof raw !== 'object') {
    throw new WorkflowValidationError('Workflow must be an object.');
  }
  if (!Array.isArray(raw.nodes)) {
    throw new WorkflowValidationError(
      'Workflow is missing a "nodes" array. Is this a valid n8n workflow export?',
    );
  }
  for (const [i, n] of raw.nodes.entries()) {
    if (!n || typeof n !== 'object' || typeof n.name !== 'string' || typeof n.type !== 'string') {
      throw new WorkflowValidationError(
        `Node at index ${i} is invalid: every node needs a string "name" and "type".`,
      );
    }
  }
  const names = raw.nodes.map((n) => n.name);
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  if (dupes.length) {
    throw new WorkflowValidationError(
      `Duplicate node names found: ${[...new Set(dupes)].join(', ')}. n8n keys connections by name, so names must be unique.`,
    );
  }

  const registry = opts.registry ?? defaultRegistry;
  const nodes = raw.nodes.map((n) => toNodeModel(n, registry));
  const edges = buildEdges(raw);
  const forks = buildForks(nodes, edges, registry);

  const incomingMain = new Set(edges.filter((e) => e.connectionType === 'main').map((e) => e.to));
  const explicitTriggers = nodes.filter((n) => n.isTrigger && !n.disabled);
  const triggers =
    explicitTriggers.length > 0
      ? explicitTriggers
      : nodes.filter((n) => !n.disabled && !incomingMain.has(n.name));

  const expressions = nodes.flatMap((n) => extractExpressions(n.name, n.parameters));

  return new WorkflowModelImpl({
    id: raw.id,
    name: raw.name ?? 'Untitled Workflow',
    n8nVersion: opts.n8nVersion,
    nodes,
    edges,
    forks,
    triggers,
    expressions,
    pinData: raw.pinData && Object.keys(raw.pinData).length > 0 ? raw.pinData : undefined,
    // Deep-cloned so later mutation of the caller's object can't corrupt the
    // model, and so compilers can freely rewrite their own copy.
    raw: structuredClone(raw),
  });
}

/**
 * The two graph questions a branch solver has to answer.
 *
 *  1. **Who owns this value?** Resolving a condition's left-hand side to the
 *     node that *produces* it, and then asking whether FlowProof can write that
 *     node's output. This is what replaces a pile of node-type special cases:
 *     "condition on a Code node's output is undecidable" is not a rule about
 *     Code nodes, it is the general rule that a *pure* node is executed for real
 *     and therefore is not ours to set. A trigger is writable through
 *     `triggerInput`, an impure node through `fixtures[name]`, and nothing else
 *     is writable at all.
 *
 *  2. **What has to happen upstream?** A branch is only reachable if the forks
 *     between a trigger and this fork node route the right way, so those
 *     branches are prerequisites of this one.
 *
 * Both walk `connectionType === 'main'` only. n8n has no "error" connection type
 * on the execution path (#22), so an `'error'`-keyed edge is canvas decoration
 * that never carries items and must not be treated as a route.
 */
import type { NodeModel, WorkflowModel } from '@malharlakdawala/flowproof-core';
import { branchKey } from '@malharlakdawala/flowproof-core';
import type { LeftRef } from './refs.js';
import type { BranchTarget } from './types.js';

/**
 * Where a value has to be written for FlowProof to control it. The first two
 * members are writable; the rest are the reasons a value is out of reach.
 */
export type Owner =
  /** `compileWorkflow`'s `triggerInput`, shared by every compiled trigger. */
  | { kind: 'trigger-input' }
  /** `fixtures[nodeName]`. */
  | { kind: 'fixture'; nodeName: string }
  | { kind: 'unwritable'; nodeName: string; nodeType: string; reason: string }
  | { kind: 'ambiguous'; nodeName: string; producers: string[] }
  | { kind: 'missing'; nodeName: string };

export type WritableOwner = Extract<Owner, { kind: 'trigger-input' | 'fixture' }>;

/** Owner identity inside a {@link Requirement}. `''` is the shared trigger input. */
export type OwnerKey = string;

export function ownerKey(owner: WritableOwner): OwnerKey {
  return owner.kind === 'trigger-input' ? '' : owner.nodeName;
}

export function isWritable(owner: Owner): owner is WritableOwner {
  return owner.kind === 'trigger-input' || owner.kind === 'fixture';
}

/**
 * The only node types `n8n execute` will start from — duplicated from
 * `packages/mock/src/compile.ts`, which does not export the set.
 *
 * It matters here because of a compiler asymmetry that is easy to miss: when a
 * CLI-startable trigger is already present, `planTriggers` returns nothing to
 * compile and `opts.triggerInput` is *silently discarded*. So a manual trigger's
 * output is not writable at all, and a scenario that assumed otherwise would
 * run green while testing nothing.
 */
const CLI_STARTABLE = new Set([
  'n8n-nodes-base.manualTrigger',
  'n8n-nodes-base.executeWorkflowTrigger',
  '@n8n/n8n-nodes-langchain.manualChatTrigger',
]);

/** Node types whose item count out equals their item count in. */
const CARDINALITY_PRESERVING = new Set([
  // IF and Switch route items between outputs without creating or dropping any.
  // Safe here only because a requirement writes the same value into *every*
  // item, so the whole set travels down one slot together.
  'n8n-nodes-base.if',
  'n8n-nodes-base.switch',
  // Set runs once per input item and cannot fan out (see mock/compile.ts).
  'n8n-nodes-base.set',
  // NoOp is the identity.
  'n8n-nodes-base.noOp',
]);

/** Short node type for messages: `n8n-nodes-base.code` → `code`. */
function shortType(type: string): string {
  const at = type.lastIndexOf('.');
  return at === -1 ? type : type.slice(at + 1);
}

/**
 * Distinct producers feeding a node over `main`, in edge order.
 *
 * Walks *through* disabled nodes, because n8n does: a disabled node is a
 * pass-through, so `$json` at the target is whatever fed the disabled node.
 * This is what {@link prerequisites} and core's reachability walk already
 * assume, and stopping here instead made the three disagree about one graph —
 * a disabled noOp between the trigger and an IF was named as the producer,
 * classified unwritable, and the branch refused even though `triggerInput`
 * drives it perfectly.
 *
 * `seen` doubles as the cycle guard: loop back-edges make this graph cyclic.
 */
function producersOf(model: WorkflowModel, nodeName: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (target: string): void => {
    for (const e of model.edges) {
      if (e.to !== target || e.connectionType !== 'main') continue;
      if (seen.has(e.from)) continue;
      seen.add(e.from);
      if (model.getNode(e.from)?.disabled) walk(e.from);
      else out.push(e.from);
    }
  };
  walk(nodeName);
  return out;
}

/**
 * Whether the workflow can be started without compiling its triggers away —
 * i.e. whether `compileWorkflow` will discard `opts.triggerInput`.
 */
export function hasCliStartableTrigger(model: WorkflowModel): boolean {
  return model.nodes.some((n) => !n.disabled && n.isTrigger && CLI_STARTABLE.has(n.type));
}

/**
 * Can FlowProof set what this node emits?
 *
 * Order matters and mirrors `compileWorkflow`: `toCompile` is checked before
 * the trigger plan, so an *impure* trigger (`emailReadImap`) is driven by its
 * own fixture and ignores `triggerInput`, while a *pure* trigger is the
 * opposite — it is never in `toCompile`, so `fixtures["Webhook"]` is dropped on
 * the floor and only `triggerInput` reaches it.
 */
function classifyProducer(model: WorkflowModel, node: NodeModel): Owner {
  if (node.purity !== 'pure') return { kind: 'fixture', nodeName: node.name };
  if (node.isTrigger) {
    if (hasCliStartableTrigger(model)) {
      return {
        kind: 'unwritable',
        nodeName: node.name,
        nodeType: node.type,
        reason: `the CLI starts from "${node.name}", so its output cannot be set`,
      };
    }
    return { kind: 'trigger-input' };
  }
  return {
    kind: 'unwritable',
    nodeName: node.name,
    nodeType: node.type,
    reason: `"${node.name}" is a ${shortType(node.type)} node, which runs for real`,
  };
}

/**
 * The node whose payload a condition's left-hand side comes out of.
 *
 * `$json` means "whatever feeds the node holding the condition", so it needs
 * exactly one producer; two producers make the owner genuinely ambiguous
 * (`Route By Tier` in `examples/workflows/branching.json` is fed by both the IF
 * and the loop's own back-edge) and guessing one would write the wrong payload.
 */
export function resolveOwner(model: WorkflowModel, forkNodeName: string, ref: LeftRef): Owner {
  if (ref.kind === 'named') {
    const node = model.getNode(ref.nodeName);
    if (!node) return { kind: 'missing', nodeName: ref.nodeName };
    return classifyProducer(model, node);
  }
  if (ref.kind !== 'implicit') {
    // literal / computed have no producer at all; solveCondition refuses them
    // first, so this is only reachable through direct misuse.
    return { kind: 'missing', nodeName: forkNodeName };
  }

  const producers = producersOf(model, forkNodeName);
  if (producers.length === 0) {
    const self = model.getNode(forkNodeName);
    return {
      kind: 'unwritable',
      nodeName: forkNodeName,
      nodeType: self?.type ?? 'unknown',
      reason: `nothing feeds "${forkNodeName}", so $json has no producer`,
    };
  }
  if (producers.length > 1) return { kind: 'ambiguous', nodeName: forkNodeName, producers };
  const node = model.getNode(producers[0]!);
  if (!node) return { kind: 'missing', nodeName: producers[0]! };
  return classifyProducer(model, node);
}

/**
 * The nearest writable ancestor whose item count still holds at `nodeName`.
 *
 * Walks back through cardinality-preserving nodes only. Anything else — Code,
 * Aggregate, SplitOut, Limit, Filter, a nested loop — stops the walk and is
 * named in the refusal, because "3 items in" says nothing about how many come
 * out the far side of it.
 *
 * Already-visited nodes are skipped so a loop back-edge (`Batch Items` →
 * `Route By Tier` → `Batch Items`) does not read as a second producer.
 */
export function cardinalityOwner(model: WorkflowModel, nodeName: string): Owner {
  const visited = new Set<string>([nodeName]);
  let current = nodeName;

  for (;;) {
    const producers = producersOf(model, current).filter((p) => !visited.has(p));
    if (producers.length === 0) {
      const self = model.getNode(current);
      return {
        kind: 'unwritable',
        nodeName: current,
        nodeType: self?.type ?? 'unknown',
        reason: `nothing upstream of "${current}" can be given an item count`,
      };
    }
    if (producers.length > 1) return { kind: 'ambiguous', nodeName: current, producers };

    const node = model.getNode(producers[0]!);
    if (!node) return { kind: 'missing', nodeName: producers[0]! };

    const owner = classifyProducer(model, node);
    if (isWritable(owner)) return owner;
    if (!CARDINALITY_PRESERVING.has(node.type)) {
      return {
        kind: 'unwritable',
        nodeName: node.name,
        nodeType: node.type,
        reason: `"${node.name}" (${shortType(node.type)}) changes how many items pass`,
      };
    }
    visited.add(node.name);
    current = node.name;
  }
}

export type Prerequisites =
  | {
      ok: true;
      /** Fork branches an execution must take to reach the node. */
      required: BranchTarget[];
      /**
       * Fork nodes on the path that reach the next node from more than one
       * output, so no single branch of them is required. Honest caveat, not a
       * failure: the scenario is still worth running, it just cannot claim
       * which way these went.
       */
      unconstrained: string[];
    }
  | { ok: false; code: 'unreachable'; reason: string };

/** Roots to search from: real triggers, or the graph's sources for a fragment. */
function searchRoots(model: WorkflowModel): NodeModel[] {
  const live = model.nodes.filter((n) => !n.disabled);
  if (model.triggers.length > 0) return model.triggers;
  const hasIncoming = new Set(
    model.edges.filter((e) => e.connectionType === 'main').map((e) => e.to),
  );
  return live.filter((n) => !hasIncoming.has(n.name));
}

/**
 * Fork branches an execution must take upstream to reach `forkNodeName`.
 *
 * A dedicated BFS rather than `model.pathsToBranch()`: that returns up to 200
 * arrays of node names and carries no output index, so it cannot answer "which
 * slot did the path leave this fork by" — the only thing that matters here.
 * The shortest path is used, which keeps the prerequisite set minimal and is
 * deterministic because both `model.edges` and `model.triggers` are frozen in
 * source order.
 */
export function prerequisites(model: WorkflowModel, forkNodeName: string): Prerequisites {
  const roots = searchRoots(model);
  /** node → the edge it was first reached by. Absent for the roots. */
  const via = new Map<string, { from: string; fromOutputIndex: number }>();
  const seen = new Set<string>(roots.map((r) => r.name));
  const queue = roots.map((r) => r.name);

  let found = seen.has(forkNodeName);
  while (!found && queue.length > 0) {
    const current = queue.shift()!;
    for (const e of model.edges) {
      if (e.from !== current || e.connectionType !== 'main') continue;
      if (seen.has(e.to)) continue;
      // Walk *through* a disabled node rather than stopping at it: n8n treats one
      // as a pass-through, so refusing to traverse it reported everything behind
      // it as unreachable. It contributes no hop to the prerequisite set either,
      // because buildForks skips disabled nodes, so there is no fork to require.
      seen.add(e.to);
      via.set(e.to, { from: e.from, fromOutputIndex: e.fromOutputIndex });
      if (e.to === forkNodeName) {
        found = true;
        break;
      }
      queue.push(e.to);
    }
  }
  if (!found) {
    return {
      ok: false,
      code: 'unreachable',
      reason: `no path from a trigger reaches "${forkNodeName}"`,
    };
  }

  const required: BranchTarget[] = [];
  const unconstrained: string[] = [];
  let at = forkNodeName;
  for (let edge = via.get(at); edge !== undefined; edge = via.get(at)) {
    const fork = model.forks.find((f) => f.nodeName === edge.from && f.kind !== 'error');
    if (fork) {
      // Several of this fork's outputs landing on the same node means the graph
      // itself does not say which branch was taken.
      const slots = new Set(
        model.edges
          .filter((e) => e.from === edge.from && e.to === at && e.connectionType === 'main')
          .map((e) => e.fromOutputIndex),
      );
      const branch = fork.branches.find((b) => b.outputIndex === edge.fromOutputIndex);
      if (slots.size > 1 || !branch) {
        if (!unconstrained.includes(edge.from)) unconstrained.push(edge.from);
      } else {
        required.unshift(branchKey(fork.nodeName, branch.id));
      }
    }
    at = edge.from;
  }
  return { ok: true, required, unconstrained };
}

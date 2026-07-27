/**
 * Workflow compilation (spec Phase 3, issue #10).
 *
 * FlowProof does not mock by injecting pinData: `n8n execute` runs with
 * `executionMode: 'cli'`, and n8n only populates pin data for `manual` and
 * `evaluation` modes, so on the CLI path it is silently discarded and every
 * impure node executes for real. See docs/architecture.md and issue #8.
 *
 * Instead we *compile* the workflow. Each impure node is replaced by a Code
 * node that emits the fixture payload, keeping the original node name so
 * downstream expressions (`$node["HTTP Request"].json.id`) resolve unchanged.
 * The result is a separate artifact; the user's saved workflow is untouched.
 */
import {
  defaultRegistry,
  type NodeBehaviorRegistry,
  type WorkflowModel,
  type RawN8nWorkflow,
  type RawN8nNode,
  type NodeModel,
  type Purity,
} from '@malharlakdawala/flowproof-core';

/** A single n8n item. n8n wraps item payloads in `{ json: … }`. */
export interface FixtureItem {
  json: Record<string, unknown>;
  [key: string]: unknown;
}

/** Declares that the node should fail instead of emitting data. */
export interface FixtureError {
  $error: {
    message: string;
  };
}

/**
 * What a node emits when compiled. Either the items it produces, or an error it
 * raises. A bare object is accepted as shorthand for a single item.
 */
export type Fixture = FixtureItem[] | Record<string, unknown> | FixtureError;

/** Fixtures keyed by node name — the same key n8n uses for connections. */
export type FixtureSet = Record<string, Fixture>;

export interface CompileOptions {
  /**
   * ID for the compiled artifact. Import overwrites by ID, so this should be
   * synthetic rather than the user's real workflow ID.
   */
  workflowId?: string;
  /** Name for the compiled artifact. Defaults to the source name + a suffix. */
  workflowName?: string;
  /**
   * Items the compiled trigger emits — the scenario's input. Defaults to a
   * single empty item, matching what a bare manual trigger produces.
   */
  triggerInput?: FixtureItem[] | Record<string, unknown>;
}

export interface CompileResult {
  workflow: RawN8nWorkflow;
  /** Node names that were replaced by fixture emitters. */
  compiledNodes: string[];
  /** Trigger nodes replaced because the CLI cannot start from them. */
  compiledTriggers: string[];
  /** Name of the synthetic start node, if one had to be injected. */
  startNode?: string;
}

/**
 * The only node types `n8n execute` will start from.
 *
 * From n8n's `STARTING_NODES` plus the `executeWorkflowTrigger` special case in
 * `findCliWorkflowStart` (verified against 2.31.7). Everything else — schedule,
 * webhook, cron, form, and every app trigger — fails with "Missing node to
 * start execution", which is most real production workflows. So the compiler
 * has to replace the trigger too, not just the impure nodes.
 */
const CLI_STARTABLE = new Set([
  'n8n-nodes-base.manualTrigger',
  'n8n-nodes-base.executeWorkflowTrigger',
  '@n8n/n8n-nodes-langchain.manualChatTrigger',
]);

/** Name of the synthetic trigger injected when the real one can't start a CLI run. */
export const SYNTHETIC_START_NODE = '__flowproof_start__';

/**
 * Thrown when an impure node has no fixture. Compiling such a workflow would
 * let a real external call through, which is the one thing this package exists
 * to prevent — so it is a hard error, and it names every offender at once
 * rather than making the caller fix them one run at a time.
 */
export class UnmockedNodesError extends Error {
  readonly nodes: ReadonlyArray<{ name: string; type: string; purity: Purity }>;

  constructor(nodes: Array<{ name: string; type: string; purity: Purity }>) {
    const list = nodes
      .map(
        (n) =>
          `  - "${n.name}" (${n.type})` +
          (n.purity === 'unknown' ? ' — unrecognised node type, assumed unsafe' : ''),
      )
      .join('\n');
    super(
      `${nodes.length} node${nodes.length === 1 ? '' : 's'} that may reach an external ` +
        `service ${nodes.length === 1 ? 'has' : 'have'} no fixture:\n${list}\n\n` +
        'Add a fixture for each, or register the node type as pure if it makes ' +
        'no external calls.',
    );
    this.name = 'UnmockedNodesError';
    this.nodes = nodes;
  }
}

function isFixtureError(f: Fixture): f is FixtureError {
  return typeof f === 'object' && f !== null && '$error' in f;
}

/** Normalize the accepted shorthands into the item array n8n expects. */
function toItems(fixture: Exclude<Fixture, FixtureError>): FixtureItem[] {
  if (Array.isArray(fixture)) {
    // Tolerate a bare array of payloads that forgot the { json } wrapper.
    return fixture.map((item) =>
      item && typeof item === 'object' && 'json' in item
        ? (item as FixtureItem)
        : { json: item as Record<string, unknown> },
    );
  }
  return [{ json: fixture }];
}

/**
 * Build the emitter node. A Code node in `runOnceForAllItems` mode is used
 * rather than a Set node because it is the only shape that handles every
 * fixture faithfully: arbitrary item counts (Set runs per input item and cannot
 * fan out), nested objects, and arrays. Verified against n8n 2.31.7.
 */
function emitterParameters(fixture: Fixture): Record<string, unknown> {
  const jsCode = isFixtureError(fixture)
    ? `throw new Error(${JSON.stringify(fixture.$error.message)});`
    : `return ${JSON.stringify(toItems(fixture))};`;
  return { mode: 'runOnceForAllItems', jsCode };
}

function compileNode(original: RawN8nNode, fixture: Fixture): RawN8nNode {
  const compiled: RawN8nNode = {
    ...original,
    // Name is load-bearing: n8n keys connections by name and expressions
    // reference nodes by name. Changing it would break the rest of the graph.
    name: original.name,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    parameters: emitterParameters(fixture),
  };
  // The compiled node makes no external call, so it must not carry credentials
  // into the execution environment.
  delete compiled.credentials;
  // Retry/error semantics belonged to the real node. Error paths are exercised
  // with $error fixtures instead; leaving these on would only add confusing
  // retries around a node that cannot flake.
  delete compiled.retryOnFail;
  delete compiled.maxTries;
  return compiled;
}

/**
 * Anything not *known* to be pure must be mocked.
 *
 * `purityOf` returns `'unknown'` for unregistered types — community nodes,
 * newer core nodes — not `'impure'`. Filtering on `=== 'impure'` would let
 * every unrecognised node execute for real, which is exactly the failure this
 * package prevents. The rest of the codebase uses the same convention
 * (see `packages/lint/src/rules.ts`).
 */
function needsFixture(purity: Purity): boolean {
  return purity !== 'pure';
}

/** Nodes that need a fixture: not-known-pure and actually reachable at run time. */
function nodesNeedingFixtures(model: WorkflowModel): NodeModel[] {
  // Disabled nodes never execute, so they cannot leak a real call.
  return model.nodes.filter((n) => needsFixture(n.purity) && !n.disabled);
}

interface TriggerPlan {
  /** Triggers to replace with emitters because the CLI can't start from them. */
  compile: NodeModel[];
  /** Nodes the synthetic start node must feed, if one is needed. */
  wireTo: string[];
}

/**
 * Decide how to make the workflow startable by `n8n execute`.
 *
 * If a CLI-startable trigger is already present, nothing to do. Otherwise every
 * real trigger becomes an emitter for the scenario's input, and a synthetic
 * manual trigger is wired in front of them. Trigger names are preserved, so
 * `$node["Webhook"].json` keeps resolving.
 */
function planTriggers(model: WorkflowModel): TriggerPlan {
  const live = model.nodes.filter((n) => !n.disabled);
  const realTriggers = live.filter((n) => n.isTrigger);

  if (realTriggers.some((t) => CLI_STARTABLE.has(t.type))) {
    return { compile: [], wireTo: [] };
  }
  if (realTriggers.length > 0) {
    return { compile: realTriggers, wireTo: realTriggers.map((t) => t.name) };
  }
  // No trigger at all (a canvas fragment, say). Drive the graph's roots
  // directly rather than inventing data for a node that isn't a trigger.
  const hasIncoming = new Set(
    model.edges.filter((e) => e.connectionType === 'main').map((e) => e.to),
  );
  return { compile: [], wireTo: live.filter((n) => !hasIncoming.has(n.name)).map((n) => n.name) };
}

function syntheticStartNode(): RawN8nNode {
  return {
    id: SYNTHETIC_START_NODE,
    name: SYNTHETIC_START_NODE,
    type: 'n8n-nodes-base.manualTrigger',
    typeVersion: 1,
    position: [0, 0],
    parameters: {},
  };
}

/**
 * Compile a workflow into a safe-to-execute artifact.
 *
 * @throws {UnmockedNodesError} if any impure node lacks a fixture.
 */
export function compileWorkflow(
  model: WorkflowModel,
  fixtures: FixtureSet,
  opts: CompileOptions = {},
): CompileResult {
  const needed = nodesNeedingFixtures(model);
  const missing = needed
    .filter((n) => fixtures[n.name] === undefined)
    .map((n) => ({ name: n.name, type: n.type, purity: n.purity }));
  if (missing.length > 0) throw new UnmockedNodesError(missing);

  const toCompile = new Set(needed.map((n) => n.name));
  const source = model.raw;

  const plan = planTriggers(model);
  const triggerFixture: Fixture = opts.triggerInput ?? [{ json: {} }];
  const triggerNames = new Set(plan.compile.map((t) => t.name));
  const needsStart = plan.wireTo.length > 0;

  const nodes = (source.nodes ?? []).map((node) => {
    // A trigger that is also impure (emailReadImap) is compiled once, here,
    // using its own fixture rather than the trigger input.
    if (toCompile.has(node.name)) return compileNode(node, fixtures[node.name]!);
    if (triggerNames.has(node.name)) return compileNode(node, triggerFixture);
    return node;
  });
  if (needsStart) nodes.unshift(syntheticStartNode());

  const connections = { ...(source.connections ?? {}) };
  if (needsStart) {
    connections[SYNTHETIC_START_NODE] = {
      main: [plan.wireTo.map((name) => ({ node: name, type: 'main', index: 0 }))],
    };
  }

  const workflow: RawN8nWorkflow = {
    ...source,
    id: opts.workflowId ?? `flowproof-${source.id ?? 'compiled'}`,
    name: opts.workflowName ?? `${source.name ?? 'Untitled Workflow'} (compiled)`,
    nodes,
    connections,
    active: false,
  };

  // pinData is ignored on the CLI execution path and would only mislead anyone
  // reading the compiled artifact into thinking it is doing something.
  delete workflow.pinData;

  return {
    workflow,
    compiledNodes: [...toCompile],
    compiledTriggers: [...triggerNames],
    startNode: needsStart ? SYNTHETIC_START_NODE : undefined,
  };
}

/**
 * Assert that a compiled workflow is actually safe: no impure node types
 * survived, and no credentials are carried. Cheap, and it turns a compiler bug
 * into a loud failure rather than a real external call.
 *
 * Classification is by the *compiled* node's own type, not by what the node
 * used to be — the whole point is to check what will actually execute.
 */
export function assertCompiled(
  compiled: RawN8nWorkflow,
  opts: { registry?: NodeBehaviorRegistry } = {},
): void {
  const registry = opts.registry ?? defaultRegistry;
  const problems: string[] = [];
  for (const node of compiled.nodes ?? []) {
    // Disabled nodes never execute, so an impure one left in place is harmless.
    if (node.disabled === true) continue;
    const purity = registry.purityOf(node.type);
    if (needsFixture(purity)) {
      problems.push(`"${node.name}" is still ${node.type} (${purity})`);
    }
    if (node.credentials && Object.keys(node.credentials).length > 0) {
      problems.push(`"${node.name}" still carries credentials`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Compiled workflow is not safe to execute:\n  ${problems.join('\n  ')}`);
  }
}

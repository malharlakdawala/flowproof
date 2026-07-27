/**
 * Type definitions for FlowProof's core domain model.
 *
 * Two layers live here:
 *  - Raw n8n workflow JSON shapes (Appendix A of the spec) — what we read.
 *  - The normalized {@link WorkflowModel} — source-independent, what everything
 *    downstream builds on.
 */

// ---------------------------------------------------------------------------
// Raw n8n workflow JSON (see spec §16). Kept intentionally loose: exported
// workflows and "copied from canvas" clipboard JSON both flow through here and
// the latter may omit top-level fields.
// ---------------------------------------------------------------------------

export interface RawN8nNode {
  id: string;
  name: string;
  type: string;
  typeVersion?: number;
  position?: [number, number];
  parameters?: Record<string, unknown>;
  credentials?: Record<string, { id?: string; name?: string }>;
  /** When set, the node routes failures to its error output instead of aborting. */
  onError?: string;
  continueOnFail?: boolean;
  /** Retry config lives on the node in recent n8n versions. */
  retryOnFail?: boolean;
  maxTries?: number;
  disabled?: boolean;
}

/** A single target descriptor inside a connection array. */
export interface RawN8nConnectionTarget {
  node: string;
  type: string;
  index: number;
}

/**
 * connections[sourceNodeName][connectionType] = array indexed by output;
 * each output slot is an array of target descriptors.
 */
export type RawN8nConnections = Record<
  string,
  Record<string, Array<Array<RawN8nConnectionTarget> | null>>
>;

export interface RawN8nWorkflow {
  id?: string;
  name?: string;
  active?: boolean;
  nodes?: RawN8nNode[];
  connections?: RawN8nConnections;
  settings?: Record<string, unknown>;
  staticData?: unknown;
  versionId?: string;
  pinData?: Record<string, unknown[]>;
  meta?: Record<string, unknown> & { templateCredsSetupCompleted?: boolean };
}

// ---------------------------------------------------------------------------
// Normalized model (see spec §6.1).
// ---------------------------------------------------------------------------

export type Purity = 'pure' | 'impure' | 'unknown';

export interface NodeModel {
  id: string;
  name: string;
  /** e.g. "n8n-nodes-base.if" */
  type: string;
  typeVersion: number;
  parameters: Record<string, unknown>;
  purity: Purity;
  isTrigger: boolean;
  /** Whether the node has an error output wired (onError === 'continueErrorOutput'). */
  hasErrorOutput: boolean;
  /** continueOnFail / onError set such that a failure won't abort the run. */
  continuesOnFail: boolean;
  disabled: boolean;
  credentials?: Record<string, { id?: string; name?: string }>;
}

export interface EdgeModel {
  /** source node name */
  from: string;
  fromOutputIndex: number;
  /** target node name */
  to: string;
  toInputIndex: number;
  connectionType: 'main' | 'error' | string;
}

export type ForkKind = 'if' | 'switch' | 'filter' | 'loop' | 'error';

export interface ConditionSpec {
  /** Raw, best-effort description of what routes flow down a branch. */
  description: string;
  /** Field paths referenced by the condition, when determinable. */
  fields?: string[];
  operator?: string;
  value?: unknown;
}

export interface Branch {
  /** e.g. "true", "false", "case-0", "loop", "done", "zero-items" */
  id: string;
  label: string;
  outputIndex?: number;
  condition?: ConditionSpec;
}

export interface Fork {
  nodeName: string;
  kind: ForkKind;
  branches: Branch[];
}

export interface ExpressionRef {
  nodeName: string;
  /** Dotted path to the parameter holding the expression, e.g. "url" or "options.body". */
  parameterPath: string;
  /** The raw expression text, without the leading "=". */
  expression: string;
  /** Best-effort field references extracted from the expression. */
  referencedFields: string[];
}

export interface WorkflowModel {
  id?: string;
  name: string;
  n8nVersion?: string;
  nodes: NodeModel[];
  edges: EdgeModel[];
  forks: Fork[];
  /** Nodes with no incoming main edge, or a known trigger type. */
  triggers: NodeModel[];
  expressions: ExpressionRef[];
  /** Present iff the source workflow carried pinData (feeds the leftover-pindata rule). */
  pinData?: Record<string, unknown[]>;
  /**
   * The source workflow JSON this model was built from, deep-cloned at build
   * time. The normalized model is lossy on purpose (no positions, no settings,
   * connections flattened to edges), so anything that needs to *emit* n8n JSON
   * — the mock compiler, the runner, record/replay — works from this instead of
   * trying to reconstruct it. Treat as read-only.
   */
  raw: RawN8nWorkflow;

  getNode(nameOrId: string): NodeModel | undefined;
  downstreamOf(nodeName: string): NodeModel[];
  upstreamOf(nodeName: string): NodeModel[];
  /** All node paths from a trigger that reach the given branch of a fork. */
  pathsToBranch(fork: Fork, branchId: string): NodeModel[][];
}

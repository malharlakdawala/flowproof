/**
 * Node-behavior registry (spec §9) — the extensibility backbone.
 *
 * For each n8n node type FlowProof needs to know: is it pure (deterministic,
 * safe to actually run) or impure (side-effecting / external), how its outputs
 * fork, whether it can be mocked, and its retry semantics.
 *
 * Unregistered types resolve to `'unknown'`, not `'impure'` — the distinction is
 * kept so tooling can say "unrecognised node type" rather than asserting a
 * behaviour it hasn't verified. Every consumer must treat anything that is not
 * *known* pure as unsafe: check `purity !== 'pure'`, never `=== 'impure'`.
 * See `packages/lint/src/rules.ts` and `packages/mock/src/compile.ts`.
 *
 * This ships a built-in registry for common nodes and is designed to accept
 * community contributions: `registerNodeBehavior` lets third parties extend
 * coverage without forking.
 */
import type { ForkKind, Purity } from './types.js';

export interface NodeBehavior {
  /** e.g. "n8n-nodes-base.httpRequest" */
  type: string;
  purity: 'pure' | 'impure';
  forks?: {
    kind: ForkKind;
    branches: { id: string; label: string; outputIndex: number }[];
  };
  mockable?: boolean;
  retrySemantics?: { supportsRetry: boolean };
  isTrigger?: boolean;
}

const NB = 'n8n-nodes-base.';

/**
 * Nodes that exist only as canvas annotations. They are never wired to
 * anything and never execute, so treating them as workflow nodes produces
 * false "unreachable" and "never ran" reports.
 */
const ANNOTATION_TYPES = new Set([`${NB}stickyNote`]);

/** True for canvas-only nodes such as sticky notes. */
export function isAnnotationNode(type: string): boolean {
  return ANNOTATION_TYPES.has(type);
}

/** Built-in behaviors for the most common core nodes. */
const BUILT_IN: NodeBehavior[] = [
  // --- Pure transforms (safe to run) ---
  { type: `${NB}set`, purity: 'pure', mockable: false },
  { type: `${NB}code`, purity: 'pure', mockable: false },
  { type: `${NB}function`, purity: 'pure', mockable: false },
  { type: `${NB}functionItem`, purity: 'pure', mockable: false },
  { type: `${NB}itemLists`, purity: 'pure', mockable: false },
  { type: `${NB}aggregate`, purity: 'pure', mockable: false },
  { type: `${NB}sort`, purity: 'pure', mockable: false },
  { type: `${NB}limit`, purity: 'pure', mockable: false },
  { type: `${NB}renameKeys`, purity: 'pure', mockable: false },
  { type: `${NB}splitOut`, purity: 'pure', mockable: false },
  { type: `${NB}dateTime`, purity: 'pure', mockable: false },
  { type: `${NB}editImage`, purity: 'pure', mockable: false },
  { type: `${NB}html`, purity: 'pure', mockable: false },
  { type: `${NB}xml`, purity: 'pure', mockable: false },
  { type: `${NB}noOp`, purity: 'pure', mockable: false },
  { type: `${NB}stickyNote`, purity: 'pure', mockable: false },

  // --- Pure control-flow forks ---
  {
    type: `${NB}if`,
    purity: 'pure',
    mockable: false,
    forks: {
      kind: 'if',
      branches: [
        { id: 'true', label: 'true', outputIndex: 0 },
        { id: 'false', label: 'false', outputIndex: 1 },
      ],
    },
  },
  {
    type: `${NB}filter`,
    purity: 'pure',
    mockable: false,
    forks: {
      kind: 'filter',
      branches: [
        { id: 'passed', label: 'kept', outputIndex: 0 },
        { id: 'filtered-out', label: 'dropped', outputIndex: 0 },
      ],
    },
  },
  // Switch branches are configuration-dependent; discovered dynamically in forks.ts.
  { type: `${NB}switch`, purity: 'pure', mockable: false },
  { type: `${NB}merge`, purity: 'pure', mockable: false },
  {
    type: `${NB}splitInBatches`,
    purity: 'pure',
    mockable: false,
    forks: {
      kind: 'loop',
      branches: [
        { id: 'done', label: 'done', outputIndex: 0 },
        { id: 'loop', label: 'loop', outputIndex: 1 },
      ],
    },
  },

  // --- Triggers ---
  { type: `${NB}manualTrigger`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}scheduleTrigger`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}webhook`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}cron`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}errorTrigger`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}formTrigger`, purity: 'pure', mockable: false, isTrigger: true },
  { type: `${NB}emailReadImap`, purity: 'impure', mockable: true, isTrigger: true },

  // --- Impure (external / side-effecting) ---
  {
    type: `${NB}httpRequest`,
    purity: 'impure',
    mockable: true,
    retrySemantics: { supportsRetry: true },
  },
  { type: `${NB}webhookRespond`, purity: 'impure', mockable: true },
  { type: `${NB}respondToWebhook`, purity: 'impure', mockable: true },
  { type: `${NB}emailSend`, purity: 'impure', mockable: true },
  { type: `${NB}sendEmail`, purity: 'impure', mockable: true },
  { type: `${NB}executeCommand`, purity: 'impure', mockable: false },
  { type: `${NB}executeWorkflow`, purity: 'impure', mockable: true },
  { type: `${NB}readWriteFile`, purity: 'impure', mockable: true },
  { type: `${NB}ftp`, purity: 'impure', mockable: true },
  { type: `${NB}ssh`, purity: 'impure', mockable: true },
  { type: `${NB}postgres`, purity: 'impure', mockable: true },
  { type: `${NB}mySql`, purity: 'impure', mockable: true },
  { type: `${NB}mongoDb`, purity: 'impure', mockable: true },
  { type: `${NB}redis`, purity: 'impure', mockable: true },
  { type: `${NB}slack`, purity: 'impure', mockable: true },
  { type: `${NB}gmail`, purity: 'impure', mockable: true },
  { type: `${NB}googleSheets`, purity: 'impure', mockable: true },
  { type: `${NB}googleDrive`, purity: 'impure', mockable: true },
  { type: `${NB}googleCalendar`, purity: 'impure', mockable: true },
  { type: `${NB}notion`, purity: 'impure', mockable: true },
  { type: `${NB}airtable`, purity: 'impure', mockable: true },
  { type: `${NB}hubspot`, purity: 'impure', mockable: true },
  { type: `${NB}salesforce`, purity: 'impure', mockable: true },
  { type: `${NB}stripe`, purity: 'impure', mockable: true },
  { type: `${NB}twilio`, purity: 'impure', mockable: true },
  { type: `${NB}github`, purity: 'impure', mockable: true },
];

export class NodeBehaviorRegistry {
  private readonly map = new Map<string, NodeBehavior>();

  constructor(behaviors: NodeBehavior[] = BUILT_IN) {
    for (const b of behaviors) this.map.set(b.type, b);
  }

  /** Register or override a node behavior. Returns `this` for chaining. */
  register(behavior: NodeBehavior): this {
    this.map.set(behavior.type, behavior);
    return this;
  }

  get(type: string): NodeBehavior | undefined {
    return this.map.get(type);
  }

  /** Purity for a node type; unknown types are impure (fail-safe). */
  purityOf(type: string): Purity {
    const b = this.map.get(type);
    if (!b) return 'unknown';
    return b.purity;
  }

  isTrigger(type: string): boolean {
    return this.map.get(type)?.isTrigger ?? /trigger$|\.webhook$|\.cron$/i.test(type);
  }

  supportsRetry(type: string): boolean {
    return this.map.get(type)?.retrySemantics?.supportsRetry ?? false;
  }

  isMockable(type: string): boolean {
    const b = this.map.get(type);
    if (!b) return true; // unknown → impure → should be mockable
    return b.mockable ?? b.purity === 'impure';
  }

  all(): NodeBehavior[] {
    return [...this.map.values()];
  }
}

/** The process-wide default registry. Consumers may create isolated instances instead. */
export const defaultRegistry = new NodeBehaviorRegistry();

/** Convenience: register into the default registry (community extension point). */
export function registerNodeBehavior(behavior: NodeBehavior): void {
  defaultRegistry.register(behavior);
}

/**
 * Built-in lint rules (spec §6.3). Each rule is pure: it reads a
 * {@link WorkflowModel} and returns findings. The engine assigns effective
 * severity from config (falling back to the rule's default).
 */
import { isAnnotationNode } from '@malharlakdawala/flowproof-core';
import type { WorkflowModel, NodeModel } from '@malharlakdawala/flowproof-core';
import type { LintRule, RuleFinding } from './types.js';

/** Collect every literal (non-expression) string value in a node's parameters. */
function literalStrings(node: NodeModel): { path: string; value: string }[] {
  const out: { path: string; value: string }[] = [];
  const walk = (v: unknown, path: string): void => {
    if (typeof v === 'string') {
      if (!v.startsWith('=')) out.push({ path, value: v }); // skip expressions
      return;
    }
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) walk(val, path ? `${path}.${k}` : k);
    }
  };
  walk(node.parameters, '');
  return out;
}

// --- Individual rules -------------------------------------------------------

const noUnhandledIo: LintRule = {
  id: 'no-unhandled-io',
  description:
    'An impure (side-effecting/external) node whose failure would abort the run, with no error output or continueOnFail.',
  defaultSeverity: 'error',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled) continue;
      if (node.purity === 'pure') continue; // impure or unknown
      if (node.continuesOnFail || node.hasErrorOutput) continue;
      findings.push({
        nodeName: node.name,
        message: `Impure node "${node.name}" (${node.type}) can abort the whole workflow if it fails.`,
        hint: 'Enable "Continue On Fail", add an error output, or wrap it with retry/error handling.',
      });
    }
    return findings;
  },
};

/**
 * Which main output slot carries a node's error output.
 *
 * n8n has no "error" connection type: `onError: "continueErrorOutput"` appends
 * one extra *main* output after the node's regular ones and delivers failures
 * there. So the slot index is the node's regular output count — 1 for an
 * ordinary node, 2 for an IF, one per case for a Switch.
 */
function errorOutputSlot(model: WorkflowModel, nodeName: string): number {
  const fork = model.forks.find((f) => f.nodeName === nodeName && f.kind !== 'error');
  // Branches with no outputIndex (loop cardinality targets, filter drop) are
  // not output slots, so they contribute 0 and lose to the minimum of 1.
  const slots = (fork?.branches ?? []).map((b) => (b.outputIndex ?? -1) + 1);
  return Math.max(1, ...slots);
}

const danglingErrorOutput: LintRule = {
  id: 'dangling-error-output',
  description: 'A node has an error output configured but it is connected to nothing.',
  defaultSeverity: 'error',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled || !node.hasErrorOutput) continue;
      // A connection keyed "error" reads as if the branch were wired, but n8n
      // ignores the key outright, so the handler never runs — that dead key is
      // exactly the bug in #22. Only the error *main* slot counts as wired.
      const slot = errorOutputSlot(model, node.name);
      const wired = model.edges.some(
        (e) => e.from === node.name && e.connectionType === 'main' && e.fromOutputIndex >= slot,
      );
      if (!wired) {
        findings.push({
          nodeName: node.name,
          message: `Node "${node.name}" routes errors to an error output that isn't connected to anything.`,
          hint: `Wire main output ${slot} — the error slot — to a handler, or switch the node back to "Stop On Error". A connection keyed "error" does not route; n8n ignores it.`,
        });
      }
    }
    return findings;
  },
};

const unsafeExpression: LintRule = {
  id: 'unsafe-expression',
  description:
    'An expression dereferences a nested field with no guard (?. / ??), which crashes when the field is missing.',
  defaultSeverity: 'warn',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const expr of model.expressions) {
      const guarded = /\?\.|\?\?|\|\||typeof|hasOwnProperty/.test(expr.expression);
      if (guarded) continue;
      // Only flag deep dereferences (>= 2 levels) — shallow $json.x is usually fine.
      const deep = expr.referencedFields.filter((f) => (f.match(/\./g)?.length ?? 0) >= 3);
      for (const field of deep) {
        findings.push({
          nodeName: expr.nodeName,
          message: `Expression in "${expr.nodeName}.${expr.parameterPath}" dereferences ${field} without a guard.`,
          hint: 'Use optional chaining (?.) or a fallback (?? / ||) so a missing field does not crash the node.',
        });
      }
    }
    return findings;
  },
};

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'Bearer token', re: /bearer\s+[A-Za-z0-9\-._~+/]{12,}/i },
  { name: 'OpenAI-style key', re: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z\-_]{20,}/ },
  // Generic: a secret-ish KEY assigned a QUOTED string LITERAL. Requiring the
  // value to be quoted avoids firing on `callbackSecret: obj.callbackSecret`
  // (a variable reference, not a hardcoded secret).
  {
    name: 'hardcoded credential literal',
    re: /(?:secret|token|api[_-]?key|access[_-]?key|password|passwd)\s*[:=]\s*['"`]([A-Za-z0-9\-._~+/]{16,})['"`]/i,
  },
];

/** Obvious non-secrets that a quoted-literal match might still catch. */
const SECRET_ALLOWLIST = /^(your|example|placeholder|xxx+|test|dummy|changeme|redacted)/i;

const hardcodedSecret: LintRule = {
  id: 'hardcoded-secret',
  description: 'A literal API key, token, or secret appears in node parameters.',
  defaultSeverity: 'error',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled) continue;
      for (const { path, value } of literalStrings(node)) {
        for (const { name, re } of SECRET_PATTERNS) {
          const m = re.exec(value);
          if (!m) continue;
          // For the generic pattern the captured group is the value; skip
          // obvious placeholders so `password: "changeme"` etc. don't fire.
          const captured = m[1];
          if (captured && SECRET_ALLOWLIST.test(captured)) break;
          findings.push({
            nodeName: node.name,
            message: `Possible ${name} hardcoded in "${node.name}.${path}".`,
            hint: 'Move the secret into an n8n credential or an environment variable; never commit it in the workflow.',
          });
          break;
        }
      }
    }
    return findings;
  },
};

const hardcodedUrl: LintRule = {
  id: 'hardcoded-url',
  description:
    'A hardcoded environment-specific host (localhost, an IP, a staging/dev host, or an explicit port) where a credential or env var is expected.',
  defaultSeverity: 'warn',
  check(model) {
    const findings: RuleFinding[] = [];
    const envish =
      /https?:\/\/(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3}|[^/\s]*\b(staging|dev|test|internal|local)\b[^/\s]*|[^/\s]+:\d{2,5})/i;
    for (const node of model.nodes) {
      if (node.disabled) continue;
      for (const { path, value } of literalStrings(node)) {
        if (envish.test(value)) {
          findings.push({
            nodeName: node.name,
            message: `Environment-specific URL hardcoded in "${node.name}.${path}": ${value}`,
            hint: 'Use a credential base URL or an environment variable so the workflow is portable across environments.',
          });
        }
      }
    }
    return findings;
  },
};

const noRetryOnFlakyIo: LintRule = {
  id: 'no-retry-on-flaky-io',
  description: 'An impure HTTP node has retries disabled, so a transient failure fails the run.',
  defaultSeverity: 'warn',
  check(model, ctx) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled) continue;
      if (!ctx.registry.supportsRetry(node.type)) continue;
      if (node.parameters.retryOnFail === true || node.hasErrorOutput || node.continuesOnFail) {
        continue;
      }
      findings.push({
        nodeName: node.name,
        message: `HTTP node "${node.name}" has no retry configured; a transient 5xx/timeout will fail the run.`,
        hint: 'Enable "Retry On Fail" (with backoff) on this node.',
      });
    }
    return findings;
  },
};

const loopNoTerminationGuard: LintRule = {
  id: 'loop-no-termination-guard',
  description: 'A pagination loop lacks a max-iteration / termination guard and may not terminate.',
  defaultSeverity: 'warn',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled) continue;
      const opts = node.parameters.options as Record<string, unknown> | undefined;
      const pagination = opts?.pagination as Record<string, unknown> | undefined;
      const paginationInner = (pagination?.pagination ?? pagination) as
        Record<string, unknown> | undefined;
      if (!paginationInner) continue;
      const hasLimit =
        paginationInner.maxRequests !== undefined && paginationInner.maxRequests !== 0;
      if (!hasLimit) {
        findings.push({
          nodeName: node.name,
          message: `Pagination on "${node.name}" has no "Max Requests" limit; a misbehaving API can loop forever.`,
          hint: 'Set a "Max Requests" cap so pagination is bounded.',
        });
      }
    }
    return findings;
  },
};

/**
 * Every node a trigger can put to work.
 *
 * "main" is the execution graph, but it is not the only wiring that makes a
 * node run. LangChain sub-nodes — language models, memory, tools, output
 * parsers, embeddings, vector stores, text splitters — attach to their parent
 * through ai_* connections, and n8n draws those *from the sub-node into the
 * parent*, so no amount of forward walking from a trigger reaches them.
 * Following the execution graph alone therefore reports every sub-node of
 * every AI workflow as unreachable (#27).
 *
 * So: start from what is downstream of the triggers, then repeatedly pull in
 * the *source* of any non-main connection whose target is already reachable.
 *
 * The direction matters, and it is not symmetric. n8n draws an attachment from
 * the sub-node into its parent, and the implication only runs that way: a
 * sub-node runs because its parent runs. The converse is false, and treating
 * the edge as bidirectional quietly defeats the rule — one language-model node
 * shared between a live agent and a dead one (ordinary in n8n) becomes
 * reachable via the live agent, then drags the dead agent in behind it.
 * Repeated to a fixpoint because sub-nodes chain (embeddings → vector store →
 * tool → agent), each link propagating the same way.
 *
 * Keying on the connection *type* rather than on a list of ai_* names also
 * covers the connection types n8n has not shipped yet.
 */
function reachableNodes(model: WorkflowModel): Set<string> {
  const reachable = new Set<string>();
  for (const t of model.triggers) {
    reachable.add(t.name);
    for (const n of model.downstreamOf(t.name)) reachable.add(n.name);
  }
  const attachments = model.edges.filter((e) => e.connectionType !== 'main');
  for (let grew = true; grew;) {
    grew = false;
    for (const e of attachments) {
      // Parent reachable ⇒ the sub-node feeding it runs too. Never the reverse.
      if (!reachable.has(e.to) || reachable.has(e.from)) continue;
      reachable.add(e.from);
      grew = true;
    }
  }
  return reachable;
}

const orphanNode: LintRule = {
  id: 'orphan-node',
  description: 'A node is disconnected from any trigger path and will never execute.',
  defaultSeverity: 'warn',
  check(model) {
    if (model.triggers.length === 0) return [];
    const reachable = reachableNodes(model);
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      // Sticky notes are canvas annotations — never connected, never run.
      if (node.disabled || node.isTrigger || isAnnotationNode(node.type)) continue;
      if (!reachable.has(node.name)) {
        findings.push({
          nodeName: node.name,
          message: `Node "${node.name}" is not reachable from any trigger and will never run.`,
          hint: 'Connect it into the workflow, or delete it if it is dead.',
        });
      }
    }
    return findings;
  },
};

const noErrorTrigger: LintRule = {
  id: 'no-error-trigger',
  description: 'No Error Trigger workflow is configured (informational).',
  defaultSeverity: 'off',
  check(model) {
    const hasErrorTrigger = model.nodes.some((n) => n.type.endsWith('.errorTrigger'));
    if (hasErrorTrigger) return [];
    return [
      {
        message:
          'This workflow has no Error Trigger and no error workflow configured; failures will be silent.',
        hint: 'Add an Error Trigger workflow in Settings so failures are surfaced.',
      },
    ];
  },
};

const KNOWN_LATEST_VERSIONS: Record<string, number> = {
  'n8n-nodes-base.if': 2,
  'n8n-nodes-base.switch': 3,
  'n8n-nodes-base.set': 3,
  'n8n-nodes-base.httpRequest': 4,
  'n8n-nodes-base.merge': 3,
  'n8n-nodes-base.code': 2,
  'n8n-nodes-base.splitInBatches': 3,
  'n8n-nodes-base.filter': 2,
  'n8n-nodes-base.emailSend': 2,
};

const deprecatedNodeVersion: LintRule = {
  id: 'deprecated-node-version',
  description: 'A node uses a typeVersion older than the latest known for its type.',
  defaultSeverity: 'warn',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled) continue;
      const latest = KNOWN_LATEST_VERSIONS[node.type];
      if (latest !== undefined && node.typeVersion < latest) {
        findings.push({
          nodeName: node.name,
          message: `Node "${node.name}" uses ${node.type} v${node.typeVersion}; latest known is v${latest}.`,
          hint: 'Upgrade the node to the current version to pick up fixes and new options.',
        });
      }
    }
    return findings;
  },
};

const unresolvedCredential: LintRule = {
  id: 'unresolved-credential',
  description: 'A credential reference has neither an id nor a name and cannot resolve.',
  defaultSeverity: 'off',
  check(model) {
    const findings: RuleFinding[] = [];
    for (const node of model.nodes) {
      if (node.disabled || !node.credentials) continue;
      for (const [credType, ref] of Object.entries(node.credentials)) {
        if (!ref || (!ref.id && !ref.name)) {
          findings.push({
            nodeName: node.name,
            message: `Node "${node.name}" references credential "${credType}" that cannot be resolved.`,
            hint: 'Re-select the credential in the node so it binds to a real credential id.',
          });
        }
      }
    }
    return findings;
  },
};

const leftoverPinData: LintRule = {
  id: 'leftover-pindata',
  description:
    'pinData is present — test data pinned and forgotten silently overrides real execution in production.',
  defaultSeverity: 'error',
  check(model) {
    if (!model.pinData) return [];
    return Object.keys(model.pinData).map((nodeName) => ({
      nodeName,
      message: `Node "${nodeName}" has pinned data (pinData) baked into the workflow.`,
      hint: 'Un-pin the node before deploying — pinned data silently replaces real execution output.',
    }));
  },
};

/** The full built-in rule set. */
export const builtinRules: LintRule[] = [
  noUnhandledIo,
  danglingErrorOutput,
  unsafeExpression,
  hardcodedSecret,
  hardcodedUrl,
  noRetryOnFlakyIo,
  loopNoTerminationGuard,
  orphanNode,
  noErrorTrigger,
  deprecatedNodeVersion,
  unresolvedCredential,
  leftoverPinData,
];

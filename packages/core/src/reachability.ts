/**
 * Static reachability: which nodes can an execution actually get to?
 *
 * This is what separates the two verdicts a coverage scorecard has to keep
 * apart (issue #15): a branch nothing exercised is a *test gap*, a branch
 * nothing can reach is a *bug in the workflow*. Only a graph walk can tell them
 * apart, and only from the trigger set.
 *
 * Two deliberate choices, both load-bearing:
 *
 *  - **The explicit trigger set, not {@link WorkflowModel.triggers}.** That
 *    field falls back to "every node with no incoming main edge" when the
 *    workflow declares no trigger-typed node (model.ts), which makes an orphan
 *    node its own trigger and therefore trivially reachable. Reporting from
 *    that fallback would tell users their workflow is broken in exactly the
 *    cases where we know least — so when there is no declared trigger we
 *    decline to answer, via {@link ReachabilityResult.analyzable}.
 *  - **Traversal goes *through* disabled nodes.** n8n treats a disabled node as
 *    a pass-through, so stopping at one would report everything behind it as
 *    unreachable. Disabled *forks* never reach a scorecard anyway: `buildForks`
 *    skips them.
 *
 * `model.pathsToBranch()` is the tempting primitive and the wrong one here: it
 * enumerates simple paths, caps out at 200 of them, and returns duplicates
 * under cycles (branching.json's loop back-edge alone yields three identical
 * paths for one branch). One BFS answers the only question being asked.
 */
import type { WorkflowModel } from './types.js';

export interface ReachabilityResult {
  /** Node names reachable from at least one *declared* trigger. */
  reachable: ReadonlySet<string>;
  /**
   * False when the workflow declares no trigger-typed node, in which case
   * `reachable` is empty and says nothing: callers must not report anything as
   * unreachable.
   */
  analyzable: boolean;
}

/** BFS from the explicit trigger set over `main` edges. */
export function reachabilityFromTriggers(model: WorkflowModel): ReachabilityResult {
  const roots = model.nodes.filter((n) => n.isTrigger && !n.disabled).map((n) => n.name);
  if (roots.length === 0) return { reachable: new Set(), analyzable: false };

  const reachable = new Set<string>(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of model.edges) {
      // An 'error'-keyed connection is canvas decoration that never carries
      // items (#22): n8n routes failures down an extra *main* output instead.
      if (edge.from !== current || edge.connectionType !== 'main') continue;
      if (reachable.has(edge.to)) continue;
      reachable.add(edge.to);
      queue.push(edge.to);
    }
  }
  return { reachable, analyzable: true };
}

# @malharlakdawala/flowproof-mock

> **Status: in progress (Phase 3).** The workflow compiler is implemented and verified
> end-to-end against n8n 2.31.7. The egress guard ([#12](https://github.com/malharlakdawala/flowproof/issues/12)) is still to come.

Makes runs safe. Compiles impure nodes out of a workflow so a test run cannot reach a
real service, and fails loudly if anything that might make an external call is left
unmocked.

## Why compile instead of pinning

Earlier designs used **pinData injection** — n8n's own mechanism for replaying a node's
output. That does not work on the execution path FlowProof uses, and it fails silently.

`n8n execute` runs with `executionMode: 'cli'`, and n8n's `workflow-runner.ts` only
populates pin data for `['manual', 'evaluation']`. On the CLI path pin data is discarded
without warning, so **every impure node executes for real**. Reproduced against n8n 2.31.7
with an HTTP node pointed at a closed port: it made the call.
See [#8](https://github.com/malharlakdawala/flowproof/issues/8).

So instead of asking n8n to substitute data, FlowProof rewrites the graph before it ever
reaches n8n.

## What compilation does

```ts
import { connect } from '@malharlakdawala/flowproof-connect';
import { compileWorkflow, assertCompiled } from '@malharlakdawala/flowproof-mock';

const model = await connect.file('./onboarding.json');

const { workflow, compiledNodes } = compileWorkflow(model, {
  'Fetch Customer': [{ json: { id: 1, email: 'a@example.com' } }],
  'Send Welcome': [{ json: { messageId: 'abc' } }],
});

assertCompiled(workflow); // throws if anything unsafe survived
```

Each node that is not _known pure_ is replaced by a Code node that emits its fixture,
**keeping the original node name**. Names are load-bearing: n8n keys connections by name
and expressions reference nodes by name, so preserving them means the rest of the graph
needs no rewriting — `$node["Fetch Customer"].json.email` resolves against the emitter
exactly as it did against the real node.

Compiled nodes also have their `credentials`, `retryOnFail`, and `maxTries` stripped.

## Fixtures

Keyed by node name. Several shapes are accepted:

```ts
{
  // full item array — what n8n actually passes around
  'Fetch Orders': [{ json: { id: 1 } }, { json: { id: 2 } }],

  // bare object — shorthand for a single item
  'Get Config': { region: 'eu-west-1' },

  // make the node fail, for testing onError paths
  'Charge Card': { $error: { message: '503 Service Unavailable' } },
}
```

Nested objects and arrays are preserved. Item counts are arbitrary — the emitter is a Code
node in `runOnceForAllItems` mode rather than a Set node precisely because Set runs per
input item and cannot fan out.

## Triggers get compiled too

`n8n execute` will only start from `manualTrigger`, `executeWorkflowTrigger`, or
`manualChatTrigger`. A schedule-, webhook-, or app-triggered workflow — which is most real
ones — fails with `Missing node to start execution`.

So when the real trigger can't start a CLI run, the compiler replaces it with an emitter
(again preserving its name) and wires a synthetic `__flowproof_start__` manual trigger in
front of it. Supply the scenario's input via `triggerInput`:

```ts
compileWorkflow(model, fixtures, {
  triggerInput: [{ json: { body: { orderId: 7 } } }],
});
```

## The unmocked guard

`compileWorkflow` throws `UnmockedNodesError` if anything that might make an external call
has no fixture, naming every offender at once rather than one per run.

Crucially this checks `purity !== 'pure'`, not `=== 'impure'`. Unregistered node types —
community nodes, newer core nodes — resolve to `'unknown'`, and treating those as safe
would defeat the entire point.

## Trade-off

The executed graph is not byte-identical to production: a replaced node's real
`retryOnFail` / `onError` behaviour is no longer exercised on the real node. FlowProof
tests the **data flow**; error and retry paths are covered with `$error` fixtures instead.

`assertCompiled` is a cheap post-condition worth calling before every run — it turns a
compiler bug into a loud failure rather than a real external call.

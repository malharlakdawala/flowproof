# @malharlakdawala/flowproof-runner

> **Status: in progress (Phase 3).** `LocalRunner` is implemented and verified against
> n8n 2.31.7. `DockerRunner` (isolation + egress blocking) and `CloudRunner` are still to come.

Runs compiled workflows and returns structured results.

## Usage

```ts
import { connect } from '@malharlakdawala/flowproof-connect';
import { compileWorkflow } from '@malharlakdawala/flowproof-mock';
import { LocalRunner } from '@malharlakdawala/flowproof-runner';
import { didEmit, getRun } from '@malharlakdawala/flowproof-core';

const model = await connect.file('./onboarding.json');
const { workflow } = compileWorkflow(model, {
  'Fetch Customer': [{ json: { id: 1, plan: 'pro' } }],
});

const session = await new LocalRunner().start();
try {
  const result = await session.execute(await session.load(workflow));

  result.status; // 'success' | 'error'
  didEmit(result, 'Check Plan', 0); // did the IF take its true branch?
  getRun(result, 'Send Email'); // undefined ⇒ the node never ran
} finally {
  await session.dispose();
}
```

**Workflows must be compiled first.** Two reasons: n8n's CLI can only start from a manual
trigger, and nothing else prevents an impure node from making a real call. Handing an
uncompiled workflow to `execute()` throws `NotStartableError` with an explanation.

## Runners

|                                                                                           | isolation | egress blocked                                                      | setup               |
| ----------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------- | ------------------- |
| `LocalRunner`                                                                             | none      | no                                                                  | an n8n on PATH      |
| `DockerRunner` _(planned, [#11](https://github.com/malharlakdawala/flowproof/issues/11))_ | container | yes ([#12](https://github.com/malharlakdawala/flowproof/issues/12)) | Docker + image pull |

`LocalRunner` exists so the project is usable and contributable without a multi-gigabyte
image pull, and because the iteration loop is much faster. It gives up isolation: the only
thing between a test run and a real API call is the mock compiler having done its job. For
untrusted workflows, wait for `DockerRunner`.

## Sessions

A `Session` amortizes _environment_ setup across scenarios — not n8n startup. `n8n execute`
is a one-shot CLI that boots the app, runs migrations, executes, and exits, costing roughly
**2s of fixed overhead per execution** even warm. A session avoids repeating database and
container setup; it cannot avoid that 2s. Budget accordingly: a 12-scenario suite spends
~25s in startup alone.

## Things about the n8n CLI that shaped this package

All verified against 2.31.7; captured evidence lives in [`examples/traces/`](../../examples/traces).

**`NODE_ENV=test` silences n8n completely.** n8n routes its execution payload through a
logger that goes quiet under `NODE_ENV=test` — 0 bytes of output instead of ~26 KB. Since
FlowProof is designed to be called from a test suite, and vitest, jest, and most CI runners
set that variable, the runner overrides `NODE_ENV=production` for the child process. Without
that, every run looks like an unexplained failure.

**`--rawOutput` is not raw.** Startup logging precedes the payload on stdout and, on a failed
run, a stack trace follows it. `JSON.parse(stdout)` throws. `extractJsonBlock()` locates the
object structurally with string-aware brace matching rather than pattern-matching the noise,
which future n8n versions will add to.

**`--file` is gone.** Workflows must be imported and then executed by id. Import overwrites
by id, which is why the compiler assigns a synthetic one.

**`finished` is omitted, not `false`, on error.** Normalized to a real boolean on `RunResult`.

**Failure attribution can't use `resultData.error.node`.** That field is absent when a Code
node throws — and the mock compiler emits Code nodes, so it's missing for every injected
`$error` fixture. Attribution goes through per-node run data instead.

## Determinism

The child process runs with `TZ` and `GENERIC_TIMEZONE` pinned to UTC, telemetry and version
checks disabled, and a throwaway SQLite database in a fresh state directory removed on
`dispose()`. Timezone especially — a `dateTime` node in a different zone changes output.

## Testing

Unit tests run against the committed traces and need no n8n. The integration tests are
opt-in:

```bash
FLOWPROOF_E2E=1 pnpm test                              # n8n on PATH
FLOWPROOF_E2E=1 FLOWPROOF_N8N_PATH=/path/to/n8n pnpm test
```

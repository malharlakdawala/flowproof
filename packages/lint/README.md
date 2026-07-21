# @malharlakdawala/flowproof-lint

Static analysis for n8n workflows — the cheapest, highest-trust part of [FlowProof](../../README.md). Runs with **zero execution**.

```ts
import { connect } from '@malharlakdawala/flowproof-connect';
import { lintWorkflow, formatReport } from '@malharlakdawala/flowproof-lint';

const model = await connect.file('./onboarding.json');
const report = lintWorkflow(model, {
  rules: { 'leftover-pindata': 'error', 'deprecated-node-version': 'warn' },
});
console.log(formatReport(report, 'pretty'));
process.exit(report.errorCount > 0 ? 1 : 0);
```

## Built-in rules

| Rule                        | Default | Flags                                                                           |
| --------------------------- | ------- | ------------------------------------------------------------------------------- |
| `no-unhandled-io`           | error   | Impure node whose failure aborts the run, with no error output / continueOnFail |
| `dangling-error-output`     | error   | Error output configured but wired to nothing                                    |
| `hardcoded-secret`          | error   | Literal API key / token / bearer in parameters                                  |
| `leftover-pindata`          | error   | `pinData` left in the workflow (silently overrides real execution)              |
| `unsafe-expression`         | warn    | Nested field dereference with no `?.` / `??` guard                              |
| `hardcoded-url`             | warn    | Environment-specific host (localhost, IP, staging, explicit port)               |
| `no-retry-on-flaky-io`      | warn    | HTTP node with retries disabled                                                 |
| `loop-no-termination-guard` | warn    | Pagination without a max-requests cap                                           |
| `orphan-node`               | warn    | Node unreachable from any trigger                                               |
| `deprecated-node-version`   | warn    | `typeVersion` older than latest known                                           |
| `no-error-trigger`          | off     | No Error Trigger configured (informational)                                     |
| `unresolved-credential`     | off     | Credential reference with neither id nor name                                   |

Rules are pluggable: pass your own via `rules_extra`, and override any severity (`error` / `warn` / `off`) via `rules`.

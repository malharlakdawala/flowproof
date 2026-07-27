# FlowProof examples

Sample n8n workflows used both as demos and as fixtures for FlowProof's own tests.

| File                       | What it exercises                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `workflows/trivial.json`   | Smallest possible workflow: manual trigger → Set. No forks.                                   |
| `workflows/branching.json` | IF + Switch (3 rules + fallback) + Split-In-Batches loop — the fork-discovery showcase.       |
| `workflows/heavy-io.json`  | HTTP + Postgres + Slack, all with retry / error handling — a _clean_ IO-heavy workflow.       |
| `workflows/buggy.json`     | A deliberate catalogue of smells — trips most lint rules. Regression guard for the detectors. |

`traces/` holds real `n8n execute --rawOutput` captures used to build and test the
execution-trace parser — see [`traces/README.md`](traces/README.md).

Try it:

```bash
# from the repo root, after `pnpm build`
node packages/cli/dist/cli.js lint examples/workflows/buggy.json
node packages/cli/dist/cli.js lint examples/workflows/branching.json --format json
```

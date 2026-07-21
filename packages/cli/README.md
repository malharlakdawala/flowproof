# @flowproof/cli

The command-line entry point for [FlowProof](../../README.md). The package is `@flowproof/cli`; it installs a command named **`flowproof`**.

> **Not yet published to npm.** Build from source (see the [repo README](../../README.md#install)), then either run `node packages/cli/dist/cli.js …` or link it onto your PATH with `pnpm link --global` from this directory. Once published: `npm i -g @flowproof/cli`.

```bash
flowproof lint ./workflows/onboarding.json
flowproof lint ./wf.json --format junit --out results.xml
flowproof init
```

## Instance mode

```bash
export N8N_URL=https://your-tenant.app.n8n.cloud   # or http://localhost:5678
export N8N_API_KEY=…                                # never printed
flowproof lint --instance --workflow-id abc123
```

## Commands

| Command             | Status              |
| ------------------- | ------------------- |
| `lint [source]`     | ✅ available (v0.1) |
| `init`              | ✅ available (v0.1) |
| `generate [source]` | 🚧 Phase 2          |
| `run [source]`      | 🚧 Phase 3          |
| `coverage [source]` | 🚧 Phase 3          |
| `record`            | 🚧 Phase 5          |

## Exit codes

- `0` — no error-severity findings (warnings allowed)
- `1` — at least one error-severity finding (fails CI)
- `2` — usage / IO error (bad source, missing file, bad config)
- `3` — command not yet implemented in this release

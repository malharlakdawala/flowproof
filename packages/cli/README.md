# @malharlakdawala/flowproof-cli

The `flowproof` command.

```bash
npm install -g @malharlakdawala/flowproof-cli
```

## Commands

|                              |                                                   |
| ---------------------------- | ------------------------------------------------- |
| `flowproof lint <source>`    | Static analysis. No execution, nothing installed. |
| `flowproof compile <source>` | Write a safe-to-execute copy with mocks applied.  |
| `flowproof run <source>`     | Compile, execute, and report what was exercised.  |
| `flowproof init`             | Scaffold `flowproof.config.json`.                 |

`<source>` is a path to an exported workflow JSON, or `--instance --workflow-id <id>`
to pull from a live n8n (reads `N8N_URL` / `N8N_API_KEY`; the key is never printed).

## Running a workflow

```bash
flowproof run ./workflows/onboarding.json
```

The first run writes `onboarding.fixtures.json` next to the workflow and stops, because
every node that could reach an external service needs a stand-in value. The template is
pre-filled with **the fields the workflow actually reads off each node**, derived from
its expressions:

```json
{
  "Fetch Customer": [
    { "json": { "tier": "TODO:tier", "contact": { "email": "TODO:contact.email" } } }
  ]
}
```

Replace the `TODO:` values and run again. Output tells you what executed and, more
usefully, what didn't:

```
Onboarding — success

  ✓ Fetch Customer     [0]:1            1 item(s)
  ✓ Check Plan Type    [0]:1 [1]:0      1 item(s)
  ✓ Send Welcome       [0]:1            1 item(s)

  Never executed on this path
    Notify Sales
```

Change a fixture value and the branch flips — that's how you reach the untested path
today. Generating those inputs automatically is [#14](https://github.com/malharlakdawala/flowproof/issues/14).

Make a node fail instead of returning data:

```json
{ "Charge Card": { "$error": { "message": "503 Service Unavailable" } } }
```

## Safety

Nothing external is contacted. Impure nodes are replaced with fixture emitters before
execution, and compilation **fails** if any of them lacks a fixture — including
unrecognised community nodes, which are assumed unsafe. `flowproof compile` writes the
artifact without running it, so you can read exactly what will execute.

The current `LocalRunner` provides no sandbox, though: the compiler is the only thing
preventing a real call. Container isolation with blocked egress is
[#11](https://github.com/malharlakdawala/flowproof/issues/11) / [#12](https://github.com/malharlakdawala/flowproof/issues/12).

## Options

```
--fixtures <path>   Fixture file (default: <workflow>.fixtures.json)
--out <path>        Where to write output
--n8n <path>        Path to the n8n executable (or FLOWPROOF_N8N_PATH)
--json              Machine-readable output for run
--format <fmt>      pretty | json | junit  (lint)
--config <path>     flowproof.config.{json,js,mjs,cjs}
--instance          Use a live n8n instance as the source
```

## Exit codes

|     |                                                    |
| --- | -------------------------------------------------- |
| 0   | success                                            |
| 1   | lint errors, or the workflow ran and failed        |
| 2   | usage or IO error                                  |
| 3   | fixtures were scaffolded — fill them in and re-run |

## Requirements

`lint`, `compile`, and `init` need nothing beyond Node ≥ 20. `run` additionally needs an
n8n binary: `npm i -g n8n`, or point at an existing one with `--n8n` / `FLOWPROOF_N8N_PATH`.

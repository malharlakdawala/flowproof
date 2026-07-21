/**
 * flowproof CLI entry point.
 *
 * v0.1 ships `lint` and `init`. `generate`, `run`, `coverage`, and `record`
 * are on the roadmap (spec §12 phases 2–5) and print a clear "coming soon".
 */
import { parseArgs } from 'node:util';
import { runLintCommand } from './commands/lint.js';
import { runInitCommand } from './commands/init.js';
import type { LintFormat } from '@malharlakdawala/flowproof-lint';

const VERSION = '0.1.0';

const HELP = `flowproof ${VERSION} — deterministic testing for n8n workflows

Usage:
  flowproof <command> [source] [options]

Commands:
  lint      [source]   Static analysis of a workflow (no execution).   [available]
  init                 Scaffold flowproof.config.json.                 [available]
  generate  [source]   Auto-generate branch-coverage scenarios.        [roadmap: Phase 2]
  run       [source]   Run scenarios safely and score coverage.        [roadmap: Phase 3]
  coverage  [source]   Run + print the coverage scorecard only.        [roadmap: Phase 3]
  record               Turn a real execution into a replayable test.   [roadmap: Phase 5]

Source:
  A path to an exported workflow JSON, or --instance to pull from a live n8n API.

Options:
  --format <pretty|json|junit>   Output format for lint (default: pretty)
  --config <path>                Path to flowproof.config.{json,js,mjs,cjs}
  --instance                     Use a live n8n instance as the source
  --url <baseUrl>                n8n base URL (or set N8N_URL)
  --workflow-id <id>             Workflow id for --instance
  --out <path>                   Write report to a file instead of stdout
  --no-color                     Disable ANSI colors
  --verbose                      Verbose output
  -h, --help                     Show this help
  -v, --version                  Show version

Instance auth reads N8N_API_KEY from the environment; the key is never printed.

Examples:
  flowproof lint ./workflows/onboarding.json
  flowproof lint ./wf.json --format junit --out results.xml
  N8N_URL=https://x.app.n8n.cloud N8N_API_KEY=… flowproof lint --instance --workflow-id abc
`;

function comingSoon(command: string, phase: string): number {
  process.stderr.write(
    `flowproof: "${command}" is on the roadmap (${phase}). ` +
      `v0.1 ships "lint" and "init". Follow along in the README roadmap.\n`,
  );
  return 3;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: 'string', default: 'pretty' },
        config: { type: 'string' },
        instance: { type: 'boolean', default: false },
        url: { type: 'string' },
        'workflow-id': { type: 'string' },
        out: { type: 'string' },
        color: { type: 'boolean', default: true }, // --no-color flips this
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n\n${HELP}`);
    return 2;
  }

  const { values, positionals } = parsed;
  const command = positionals[0];

  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (values.help || !command || command === 'help') {
    process.stdout.write(HELP);
    return command && command !== 'help' ? 0 : 0;
  }

  const format = values.format as LintFormat;
  if (command === 'lint' && !['pretty', 'json', 'junit'].includes(format)) {
    process.stderr.write(`flowproof: unknown --format "${format}" (use pretty|json|junit)\n`);
    return 2;
  }

  switch (command) {
    case 'lint':
      return runLintCommand({
        positionalSource: positionals[1],
        instance: values.instance,
        url: values.url,
        workflowId: values['workflow-id'],
        format,
        config: values.config,
        color: values.color && Boolean(process.stdout.isTTY),
        out: values.out,
      });
    case 'init':
      return runInitCommand();
    case 'generate':
      return comingSoon('generate', 'Phase 2');
    case 'run':
      return comingSoon('run', 'Phase 3');
    case 'coverage':
      return comingSoon('coverage', 'Phase 3');
    case 'record':
      return comingSoon('record', 'Phase 5');
    default:
      process.stderr.write(`flowproof: unknown command "${command}"\n\n${HELP}`);
      return 2;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`flowproof: unexpected error: ${(err as Error).stack ?? err}\n`);
    process.exitCode = 1;
  });

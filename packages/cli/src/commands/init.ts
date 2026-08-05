/** `flowproof init` — scaffold a starter config. */
import { writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const TEMPLATE = {
  $schema: 'https://flowproof.dev/schema/config.json',
  source: { kind: 'file', path: './workflows/my-workflow.json' },
  lint: {
    rules: {
      'no-unhandled-io': 'error',
      'leftover-pindata': 'error',
      'hardcoded-secret': 'error',
      'deprecated-node-version': 'warn',
      'no-error-trigger': 'off',
    },
  },
  // 100 is the default even when absent — spelled out here so the knob is
  // discoverable rather than something you find out about from an exit code.
  coverage: { branches: 100, unreachable: 'error', exclude: [] },
  report: { formats: ['pretty'], junitPath: './flowproof-results.xml' },
};

export async function runInitCommand(): Promise<number> {
  const target = resolve(process.cwd(), 'flowproof.config.json');
  if (existsSync(target)) {
    process.stderr.write(
      'flowproof: flowproof.config.json already exists; leaving it untouched.\n',
    );
    return 0;
  }
  await writeFile(target, JSON.stringify(TEMPLATE, null, 2) + '\n', 'utf8');
  process.stdout.write(
    `Created flowproof.config.json\n\nNext:\n  1. Point "source.path" at your exported workflow JSON.\n  2. Run: flowproof lint\n`,
  );
  return 0;
}

import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLintCommand } from './commands/lint.js';
import { runCompileCommand } from './commands/compile.js';
import { runRunCommand } from './commands/run.js';

const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, '../../../examples/workflows');

const base = {
  format: 'json' as const,
  color: false,
  instance: false,
};

function capture() {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string) => {
    chunks.push(String(s));
    return true;
  }) as typeof process.stdout.write;
  return {
    text: () => chunks.join(''),
    restore: () => {
      process.stdout.write = orig;
    },
  };
}

describe('flowproof lint command', () => {
  it('exits 0 on a clean workflow (trivial)', async () => {
    const cap = capture();
    const code = await runLintCommand({ ...base, positionalSource: `${examples}/trivial.json` });
    cap.restore();
    expect(code).toBe(0);
  });

  it('exits 1 on the buggy workflow and reports error findings', async () => {
    const cap = capture();
    const code = await runLintCommand({ ...base, positionalSource: `${examples}/buggy.json` });
    const out = JSON.parse(cap.text());
    cap.restore();
    expect(code).toBe(1);
    expect(out.errorCount).toBeGreaterThan(0);
    const ruleIds = new Set<string>(out.findings.map((f: { ruleId: string }) => f.ruleId));
    expect(ruleIds.has('leftover-pindata')).toBe(true);
    expect(ruleIds.has('hardcoded-secret')).toBe(true);
    expect(ruleIds.has('hardcoded-url')).toBe(true);
    expect(ruleIds.has('no-unhandled-io')).toBe(true);
    expect(ruleIds.has('orphan-node')).toBe(true);
  });

  it('exits 2 with a clear message on a missing file', async () => {
    const cap = capture();
    const code = await runLintCommand({ ...base, positionalSource: `${examples}/nope.json` });
    cap.restore();
    expect(code).toBe(2);
  });

  it('exits 0 (warnings only) on the well-handled heavy-io workflow', async () => {
    const cap = capture();
    const code = await runLintCommand({ ...base, positionalSource: `${examples}/heavy-io.json` });
    const out = JSON.parse(cap.text());
    cap.restore();
    expect(code).toBe(0);
    expect(out.errorCount).toBe(0);
  });
});

describe('flowproof compile / run commands', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'fp-cli-'));

  it('scaffolds fixtures and exits 3 when none exist', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'heavy-io.json'), wf);

    const code = await runCompileCommand({ positionalSource: wf });

    expect(code).toBe(3); // "fixtures scaffolded, fill them in"
    const fixtures = JSON.parse(readFileSync(join(dir, 'wf.fixtures.json'), 'utf8'));
    expect(Object.keys(fixtures).sort()).toEqual([
      'Fetch Orders',
      'Notify Slack',
      'Upsert Postgres',
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('compiles to a safe artifact once fixtures exist', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'heavy-io.json'), wf);
    writeFileSync(
      join(dir, 'wf.fixtures.json'),
      JSON.stringify({
        'Fetch Orders': [{ json: { id: 1 } }],
        'Upsert Postgres': [{ json: {} }],
        'Notify Slack': [{ json: {} }],
      }),
    );

    const code = await runCompileCommand({ positionalSource: wf });
    expect(code).toBe(0);

    const compiled = JSON.parse(readFileSync(join(dir, 'wf.compiled.json'), 'utf8'));
    // Nothing impure and no credentials survive into the artifact.
    expect(compiled.nodes.some((n: { type: string }) => n.type.includes('httpRequest'))).toBe(
      false,
    );
    expect(compiled.nodes.some((n: { credentials?: unknown }) => n.credentials)).toBe(false);
    // Schedule trigger can't start a CLI run, so a manual one is injected.
    expect(compiled.nodes[0].type).toBe('n8n-nodes-base.manualTrigger');
    rmSync(dir, { recursive: true, force: true });
  });

  it('honours an explicit --fixtures path and --out', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'trivial.json'), wf);
    const fx = join(dir, 'custom.json');
    writeFileSync(fx, JSON.stringify({}));
    const out = join(dir, 'artifact.json');

    const code = await runCompileCommand({ positionalSource: wf, fixtures: fx, out });
    expect(code).toBe(0);
    expect(existsSync(out)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports a missing n8n rather than crashing', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'trivial.json'), wf);
    writeFileSync(join(dir, 'wf.fixtures.json'), JSON.stringify({}));

    const code = await runRunCommand({
      positionalSource: wf,
      n8n: 'definitely-not-a-real-n8n-binary',
    });
    expect(code).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });

  it('requires --fixtures for instance sources', async () => {
    const code = await runCompileCommand({
      instance: true,
      url: 'http://localhost:5678',
      workflowId: 'abc',
    });
    expect(code).toBe(2);
  });
});

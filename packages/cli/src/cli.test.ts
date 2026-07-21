import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { runLintCommand } from './commands/lint.js';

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

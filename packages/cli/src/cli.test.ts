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
import { runCoverageCommand } from './commands/coverage.js';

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

  it('writes the fixtures template beside --out, not beside the source', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'heavy-io.json'), wf);
    const outDir = tmp();
    const out = join(outDir, 'artifact.json');

    const code = await runCompileCommand({ positionalSource: wf, out });

    expect(code).toBe(3);
    // The user asked for generated files over there, so the template goes there
    // too — a compile must not litter the directory the workflow was read from.
    expect(existsSync(join(outDir, 'artifact.fixtures.json'))).toBe(true);
    expect(existsSync(join(dir, 'wf.fixtures.json'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  });

  it('still finds fixtures beside the workflow when --out points elsewhere', async () => {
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
    const outDir = tmp();
    const out = join(outDir, 'artifact.json');

    const cap = capture();
    const code = await runCompileCommand({ positionalSource: wf, out });
    cap.restore();

    expect(code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(existsSync(join(outDir, 'artifact.fixtures.json'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  });

  it('needs no fixtures at all for an all-pure workflow', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'branching.json'), wf);

    const cap = capture();
    const code = await runCompileCommand({ positionalSource: wf });
    cap.restore();

    // Zero nodes need a fixture, so there is nothing to fill in: compile through
    // rather than scaffolding an empty template and exiting 3.
    expect(code).toBe(0);
    expect(existsSync(join(dir, 'wf.fixtures.json'))).toBe(false);
    expect(existsSync(join(dir, 'wf.compiled.json'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('run reaches the runner on an all-pure workflow instead of asking for fixtures', async () => {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, 'branching.json'), wf);

    const code = await runRunCommand({
      positionalSource: wf,
      n8n: 'definitely-not-a-real-n8n-binary',
    });

    // 2 = "no usable n8n", i.e. it got as far as execution. 3 would mean it
    // dead-ended on an empty fixtures template.
    expect(code).toBe(2);
    expect(existsSync(join(dir, 'wf.fixtures.json'))).toBe(false);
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

describe('flowproof coverage command', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'fp-cov-'));

  /**
   * Always copy the workflow into a tmpdir first: the fixture scaffolder writes
   * `<workflow>.fixtures.json` beside the source, so pointing a test at
   * examples/ would litter the repo.
   */
  function copyExample(name: string): { dir: string; wf: string } {
    const dir = tmp();
    const wf = join(dir, 'wf.json');
    copyFileSync(resolve(examples, name), wf);
    return { dir, wf };
  }

  it('scaffolds fixtures and exits 3 when none exist', async () => {
    const { dir, wf } = copyExample('heavy-io.json');
    const code = await runCoverageCommand({ positionalSource: wf, format: 'json', color: false });
    expect(code).toBe(3);
    expect(existsSync(join(dir, 'wf.fixtures.json'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports a missing n8n as an operational error, having got as far as execution', async () => {
    const { dir, wf } = copyExample('branching.json');
    const code = await runCoverageCommand({
      positionalSource: wf,
      format: 'json',
      color: false,
      n8n: 'definitely-not-a-real-n8n-binary',
    });
    expect(code).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  });

  it('exits 2 on a missing source file', async () => {
    const code = await runCoverageCommand({
      positionalSource: `${examples}/nope.json`,
      format: 'json',
      color: false,
    });
    expect(code).toBe(2);
  });

  /**
   * The real thing, gated exactly like runner/src/local.test.ts: spawn n8n,
   * generate the scenario suite, execute all of it, score it.
   *
   * Not all eleven branches of branching.json are reachable deterministically —
   * its Switch routes on `outputKey` rather than on conditions, so three of them
   * have nothing to invert — and one loop cardinality target is unobservable. So
   * the default 100% gate must fail with exit 1. That is the assertion, not an
   * accident of the fixture.
   */
  describe.skipIf(!process.env.FLOWPROOF_E2E)('end to end on branching.json', () => {
    it('executes the whole generated suite, not one default run', async () => {
      const { dir, wf } = copyExample('branching.json');
      const cap = capture();
      const code = await runCoverageCommand({ positionalSource: wf, format: 'json', color: false });
      const card = JSON.parse(cap.text());
      cap.restore();

      expect(code).toBe(1);
      expect(card.version).toBe(1);
      expect(card.branchCounts.total).toBe(11);
      expect(card.branchCounts.covered).toBeLessThan(card.branchCounts.coverable);
      expect(card.threshold.branches).toBe(100);

      // The guard for the wiring itself. Scoring a single default execution
      // covered exactly one branch and named its run `scenario-1` — buildScorecard
      // auto-names bare results — so both of these assertions fail the moment the
      // suite stops being generated and executed.
      const names: string[] = card.scenarios.map((s: { name: string }) => s.name);
      expect(names.length).toBeGreaterThan(1);
      expect(names.every((n) => !/^scenario-\d+$/.test(n))).toBe(true);
      // A floor, not an expectation: raising it is progress, dropping below it
      // means the suite regressed. One run alone managed 1.
      expect(card.branchCounts.covered).toBeGreaterThanOrEqual(6);

      rmSync(dir, { recursive: true, force: true });
    }, 180_000);

    it('passes when the threshold is one the suite can meet', async () => {
      const { dir, wf } = copyExample('branching.json');
      const cap = capture();
      const code = await runCoverageCommand({
        positionalSource: wf,
        format: 'pretty',
        color: false,
        threshold: 0,
      });
      cap.restore();
      expect(code).toBe(0);
      rmSync(dir, { recursive: true, force: true });
    }, 180_000);
  });
});

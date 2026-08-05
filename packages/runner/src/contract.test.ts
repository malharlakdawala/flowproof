import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getRun } from '@malharlakdawala/flowproof-core';
import { parseJsonBlock } from './extract.js';
import { toRunResult } from './parse.js';

/**
 * The n8n CLI contract LocalRunner is built on — asserted directly.
 *
 * This contract has already broken once: `n8n execute --file` was removed, which
 * is why the runner has to `import:workflow --input=…` and then `execute
 * --id=… --rawOutput`. When it breaks again every FlowProof run stops working,
 * so check the surface itself rather than waiting for a downstream integration
 * test to fail with a confusing message.
 *
 * The calls here go through `execFile` rather than through LocalRunner on
 * purpose: LocalRunner is the thing whose assumptions are under test, so it must
 * not be the thing supplying them.
 *
 * Opt-in like the other integration tests — a real n8n is required:
 *
 *   FLOWPROOF_E2E=1 pnpm test                    # n8n on PATH
 *   FLOWPROOF_E2E=1 FLOWPROOF_N8N_PATH=… pnpm test
 *
 * CI runs this against a matrix of pinned n8n versions (see the `e2e` job in
 * .github/workflows/ci.yml).
 */
const enabled = process.env.FLOWPROOF_E2E === '1';
const n8nPath = process.env.FLOWPROOF_N8N_PATH ?? 'n8n';

/** Supported n8n majors. Keep in sync with the range documented in README.md. */
const SUPPORTED_MAJORS = [2];

/** A manualTrigger → set workflow: startable by the CLI with no compilation. */
const WORKFLOW = join(__dirname, '../../../examples/workflows/trivial.json');
const WORKFLOW_ID = 'fpContract000001';

const exec = promisify(execFile);

/**
 * Minimal version of LocalRunner's environment, duplicated deliberately — see
 * the note above. NODE_ENV matters most: n8n writes the execution payload
 * through a logger that goes silent under NODE_ENV=test, and vitest sets it.
 */
function env(userFolder: string): Record<string, string | undefined> {
  return {
    ...process.env,
    NODE_ENV: 'production',
    N8N_USER_FOLDER: userFolder,
    N8N_ENCRYPTION_KEY: 'flowproof-ephemeral',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    DB_TYPE: 'sqlite',
    GENERIC_TIMEZONE: 'UTC',
    TZ: 'UTC',
  };
}

describe.skipIf(!enabled)('n8n CLI contract', { timeout: 180_000 }, () => {
  let userFolder: string;

  /** Run n8n, returning both streams — help and failures land on either one. */
  const n8n = async (args: string[]) => {
    try {
      const { stdout, stderr } = await exec(n8nPath, args, {
        env: env(userFolder),
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
      });
      return { stdout, stderr, code: 0 };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; code?: number | string };
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? '',
        code: typeof e.code === 'number' ? e.code : 1,
      };
    }
  };

  beforeAll(async () => {
    userFolder = await mkdtemp(join(tmpdir(), 'flowproof-contract-'));
  });

  afterAll(async () => {
    await rm(userFolder, { recursive: true, force: true }).catch(() => {});
  });

  it('is an n8n version FlowProof claims to support', async () => {
    const { stdout, stderr } = await n8n(['--version']);
    const version = /(\d+)\.(\d+)\.(\d+)/.exec(`${stdout}\n${stderr}`);
    expect(version, `could not read a version out of "${stdout || stderr}"`).not.toBeNull();

    // Reported so a matrix failure names the version in its output.
    console.log(`n8n ${version![0]} (${n8nPath})`);
    expect(SUPPORTED_MAJORS).toContain(Number(version![1]));
  });

  it('still loads a workflow with import:workflow --input=<file>', async () => {
    const file = join(userFolder, 'contract.json');
    const workflow = JSON.parse(readFileSync(WORKFLOW, 'utf8'));
    await writeFile(file, JSON.stringify({ ...workflow, id: WORKFLOW_ID }), 'utf8');

    const { stdout, stderr, code } = await n8n(['import:workflow', `--input=${file}`]);
    expect(code, `import:workflow failed:\n${stderr || stdout}`).toBe(0);

    // A rename or removal of --input shows up as an unknown-flag error, not a
    // zero exit, so the assertion above is the real check; this one keeps the
    // failure legible if n8n ever starts exiting 0 on a bad flag.
    expect(`${stdout}\n${stderr}`).not.toMatch(/Nonexistent flag|Unexpected argument/i);
  });

  it('still executes by id and still writes the payload with --rawOutput', async () => {
    const { stdout, stderr } = await n8n(['execute', `--id=${WORKFLOW_ID}`, '--rawOutput']);
    expect(
      stdout.length,
      `execute --id --rawOutput produced no stdout. stderr:\n${stderr.slice(0, 1000)}`,
    ).toBeGreaterThan(0);

    // --rawOutput has never actually been raw: startup logging precedes the
    // payload, which is why extraction exists. Assert the payload is *findable*,
    // not that stdout is clean.
    const payload = parseJsonBlock(stdout) as Record<string, unknown>;
    expect(payload.status).toBe('success');
    expect(payload.mode).toBe('cli');
    expect(payload.finished).toBe(true);
  });

  it('still shapes runData as { [nodeName]: [{ data: { main: [items] } }] }', async () => {
    const { stdout } = await n8n(['execute', `--id=${WORKFLOW_ID}`, '--rawOutput']);
    type Slots = Array<Array<{ json: Record<string, unknown> }> | null>;
    const payload = parseJsonBlock(stdout) as {
      data?: { resultData?: { runData?: Record<string, Array<{ data?: { main?: Slots } }>> } };
    };

    // Keyed by node *name*, one entry per execution of the node, items per
    // output slot. Every coverage claim FlowProof makes reads off this shape.
    const runData = payload.data?.resultData?.runData;
    expect(runData && Object.keys(runData)).toEqual(
      expect.arrayContaining(['When clicked', 'Set Greeting']),
    );
    const slots = runData!['Set Greeting']![0]!.data!.main!;
    expect(slots).toHaveLength(1);
    // toMatchObject, not toEqual: n8n also attaches pairedItem to each item.
    expect(slots[0]![0]).toMatchObject({ json: { greeting: 'hello world' } });

    // And the whole thing still lands in a RunResult the assertions understand.
    const result = toRunResult(payload);
    expect(result.status).toBe('success');
    expect(result.finished).toBe(true);
    const run = getRun(result, 'Set Greeting');
    expect(run!.itemCount).toBe(1);
    expect(run!.outputs[0]![0].json.greeting).toBe('hello world');
  });
});

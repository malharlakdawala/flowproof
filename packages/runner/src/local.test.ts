import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkflowModel, didEmit, didRun, getRun } from '@malharlakdawala/flowproof-core';
import { compileWorkflow } from '@malharlakdawala/flowproof-mock';
import { LocalRunner } from './local.js';
import { NotStartableError } from './types.js';
import type { Session } from './types.js';

/**
 * These drive a real n8n, so they are opt-in: CI has no n8n installed and
 * should not pull a 2.5 GB dependency to run unit tests.
 *
 *   FLOWPROOF_E2E=1 pnpm test                    # n8n on PATH
 *   FLOWPROOF_E2E=1 FLOWPROOF_N8N_PATH=… pnpm test
 *
 * Each `n8n execute` costs roughly 2s of fixed process startup, so keep the
 * number of executions here small.
 */
const enabled = process.env.FLOWPROOF_E2E === '1';
const n8nPath = process.env.FLOWPROOF_N8N_PATH ?? 'n8n';
const EXAMPLES = join(__dirname, '../../../examples/workflows');

const load = (name: string) =>
  buildWorkflowModel(JSON.parse(readFileSync(join(EXAMPLES, `${name}.json`), 'utf8')));

describe.skipIf(!enabled)('LocalRunner (integration)', { timeout: 180_000 }, () => {
  let session: Session | undefined;

  afterAll(async () => {
    await session?.dispose();
  });

  it('reports availability', async () => {
    expect(await LocalRunner.isAvailable(n8nPath)).toBe(true);
  });

  it('runs a compiled IO-heavy workflow without touching a real service', async () => {
    // Every impure node here points at a real endpoint. If compilation or the
    // runner were broken this would fail with a network error, not pass.
    const model = load('heavy-io');
    const { workflow } = compileWorkflow(
      model,
      {
        'Fetch Orders': [{ json: { id: 1, total: 42.5 } }, { json: { id: 2, total: 99 } }],
        'Upsert Postgres': [{ json: { rowsAffected: 2 } }],
        'Notify Slack': [{ json: { ok: true } }],
      },
      { workflowId: 'fpTestHeavyIo' },
    );

    session = await new LocalRunner({ n8nPath }).start();
    const id = await session.load(workflow);
    const result = await session.execute(id);

    expect(result.status).toBe('success');
    expect(result.finished).toBe(true);
    expect(result.mode).toBe('cli');

    // The compiled trigger and the synthetic start node both ran.
    expect(didRun(result, '__flowproof_start__')).toBe(true);
    expect(didRun(result, 'Schedule')).toBe(true);

    // Fixtures came through, including the two-item one.
    expect(getRun(result, 'Fetch Orders')!.itemCount).toBe(2);
    expect(getRun(result, 'Fetch Orders')!.outputs[0]![0].json).toMatchObject({ id: 1 });
    expect(didEmit(result, 'Notify Slack', 0)).toBe(true);
  });

  it('routes an $error fixture down a wired error branch', async () => {
    // n8n 2.31.7 delivers `onError: continueErrorOutput` to an extra *main*
    // output slot, not to a connection keyed "error". heavy-io.json uses the
    // "error" key, which never routes (see #22), so wire it properly here.
    const src = JSON.parse(readFileSync(join(EXAMPLES, 'heavy-io.json'), 'utf8'));
    src.connections['Upsert Postgres'] = {
      main: [
        [{ node: 'Notify Slack', type: 'main', index: 0 }],
        [{ node: 'Handle DB Error', type: 'main', index: 0 }],
      ],
    };
    const { workflow } = compileWorkflow(
      buildWorkflowModel(src),
      {
        'Fetch Orders': [{ json: { id: 1 } }],
        'Upsert Postgres': { $error: { message: 'deadlock detected' } },
        'Notify Slack': [{ json: { ok: true } }],
      },
      { workflowId: 'fpTestErrBranch' },
    );

    session ??= await new LocalRunner({ n8nPath }).start();
    const result = await session.execute(await session.load(workflow));

    // The error branch ran and the happy path did not — the point of $error.
    expect(didRun(result, 'Handle DB Error')).toBe(true);
    expect(didRun(result, 'Notify Slack')).toBe(false);

    // With error handling configured n8n does not record a run-level error; it
    // passes the failure downstream as data on the error slot.
    expect(didEmit(result, 'Upsert Postgres', 1)).toBe(true);
    expect(getRun(result, 'Upsert Postgres')!.outputs[1]![0].json.error).toContain(
      'deadlock detected',
    );
  });

  it('turns an error into a data item when the node sets continueOnFail', async () => {
    // "Fetch Orders" has continueOnFail: true, so the run survives and the
    // error arrives downstream as { error: … } rather than failing the node.
    const model = load('heavy-io');
    const { workflow } = compileWorkflow(
      model,
      {
        'Fetch Orders': { $error: { message: '503 Service Unavailable' } },
        'Upsert Postgres': [{ json: {} }],
        'Notify Slack': [{ json: {} }],
      },
      { workflowId: 'fpTestErrSwallow' },
    );

    session ??= await new LocalRunner({ n8nPath }).start();
    const result = await session.execute(await session.load(workflow));

    expect(result.status).toBe('success');
    expect(getRun(result, 'Fetch Orders')!.outputs[0]![0].json.error).toContain(
      '503 Service Unavailable',
    );
    expect(didRun(result, 'Notify Slack')).toBe(true);
  });

  it('explains that an uncompiled workflow is not startable', async () => {
    // heavy-io is schedule-triggered; the CLI cannot start it uncompiled.
    const model = load('heavy-io');
    session ??= await new LocalRunner({ n8nPath }).start();
    const id = await session.load({ ...model.raw, id: 'fpTestUncompiled' });
    await expect(session.execute(id)).rejects.toThrow(NotStartableError);
  });
});

describe('LocalRunner (unit)', () => {
  it('reports a missing binary rather than throwing ENOENT', async () => {
    expect(await LocalRunner.isAvailable('definitely-not-a-real-n8n-binary')).toBe(false);
  });

  it('refuses a workflow with no id', async () => {
    const runner = new LocalRunner({ n8nPath: 'definitely-not-a-real-n8n-binary' });
    const s = await runner.start();
    await expect(s.load({ nodes: [], connections: {} })).rejects.toThrow(/no id/);
    await s.dispose();
  });

  it('does not let NODE_ENV=test reach the child process', async () => {
    // n8n silences all output under NODE_ENV=test, which would make every run
    // return zero bytes. Test runners set it, so this is the common case.
    expect(process.env.NODE_ENV).toBe('test'); // premise: vitest sets it

    // Stand in for the n8n binary with something that reports its environment.
    const s = await new LocalRunner({ n8nPath: process.execPath }).start();
    const echo = s as unknown as {
      n8n(args: string[]): Promise<{ stdout: string }>;
    };
    const { stdout } = await echo.n8n(['-e', 'process.stdout.write(String(process.env.NODE_ENV))']);
    expect(stdout).toBe('production');
    await s.dispose();
  });

  it('rejects use after dispose', async () => {
    const s = await new LocalRunner({ n8nPath: 'definitely-not-a-real-n8n-binary' }).start();
    await s.dispose();
    await expect(s.execute('x')).rejects.toThrow(/disposed/);
    await expect(s.dispose()).resolves.toBeUndefined();
  });
});

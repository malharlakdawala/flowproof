/**
 * LocalRunner — execute workflows with an n8n installed on this machine.
 *
 * No Docker required, which makes the project contributable without a multi-
 * gigabyte image pull and keeps the iteration loop fast. The trade-off is that
 * it provides **no isolation**: there is no `--network none` equivalent, so the
 * only thing standing between a test run and a real API call is the mock
 * compiler having done its job. Use DockerRunner for untrusted workflows.
 *
 * The CLI contract (verified against n8n 2.31.7):
 *   - `n8n execute --file` no longer exists; import first, then execute by id
 *   - `--rawOutput` is not pure JSON (see extract.ts)
 *   - only manualTrigger / executeWorkflowTrigger / manualChatTrigger can start
 *     a run, which is why workflows must be compiled first
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RawN8nWorkflow, RunResult } from '@malharlakdawala/flowproof-core';
import { parseRunOutput } from './parse.js';
import {
  NotStartableError,
  RunnerError,
  RunnerUnavailableError,
  type Runner,
  type Session,
} from './types.js';

const run = promisify(execFile);

export interface LocalRunnerOptions {
  /** Path to the n8n executable. Defaults to `n8n` on PATH. */
  n8nPath?: string;
  /**
   * Directory for n8n's state. Defaults to a fresh temp dir removed on
   * dispose, so runs never see each other's workflows.
   */
  userFolder?: string;
  /** Per-command timeout in milliseconds. Default 120000. */
  timeoutMs?: number;
  /** Extra environment variables, merged last. */
  env?: Record<string, string>;
}

/**
 * A deliberately boring environment: fixed UTC, no telemetry, no version
 * checks. Timezone especially — a dateTime node in a different zone changes
 * output, which is the first determinism control we owe users.
 */
function baseEnv(userFolder: string): Record<string, string> {
  return {
    // n8n silences its logger when NODE_ENV === 'test', and the execution
    // payload is written *through* that logger — so `--rawOutput` yields zero
    // bytes and every run looks like an unexplained failure.
    //
    // This matters because FlowProof's whole point is being called from a test
    // suite, and vitest, jest, and most CI runners all set NODE_ENV=test. The
    // child must not inherit it. Measured: 0 bytes vs 26,243 for the same
    // command with NODE_ENV=production.
    NODE_ENV: 'production',
    N8N_USER_FOLDER: userFolder,
    N8N_ENCRYPTION_KEY: 'flowproof-ephemeral',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_ONBOARDING_FLOW_DISABLED: 'true',
    DB_TYPE: 'sqlite',
    GENERIC_TIMEZONE: 'UTC',
    TZ: 'UTC',
  };
}

interface ExecOutcome {
  stdout: string;
  stderr: string;
  code: number;
}

class LocalSession implements Session {
  private disposed = false;

  constructor(
    private readonly n8nPath: string,
    private readonly userFolder: string,
    private readonly ownsUserFolder: boolean,
    private readonly timeoutMs: number,
    private readonly extraEnv: Record<string, string>,
    private readonly workDir: string,
  ) {}

  private async n8n(args: string[]): Promise<ExecOutcome> {
    try {
      const { stdout, stderr } = await run(this.n8nPath, args, {
        env: { ...process.env, ...baseEnv(this.userFolder), ...this.extraEnv },
        timeout: this.timeoutMs,
        // n8n's execution payload is easily hundreds of KB.
        maxBuffer: 64 * 1024 * 1024,
      });
      return { stdout, stderr, code: 0 };
    } catch (err) {
      const e = err as NodeJS.ErrnoException & {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        killed?: boolean;
      };
      if (e.code === 'ENOENT') {
        throw new RunnerUnavailableError(
          `Could not run "${this.n8nPath}". Install n8n (npm i -g n8n) or pass ` +
            '{ n8nPath } pointing at the executable.',
          err,
        );
      }
      if (e.killed) {
        throw new RunnerError(`n8n timed out after ${this.timeoutMs}ms (${args[0]}).`, err);
      }
      // A non-zero exit is normal for a workflow whose nodes failed — the
      // payload is still on stdout, so hand it back rather than throwing.
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? '',
        code: typeof e.code === 'number' ? e.code : 1,
      };
    }
  }

  async load(workflow: RawN8nWorkflow): Promise<string> {
    this.assertLive();
    if (!workflow.id) {
      throw new RunnerError(
        'Compiled workflow has no id. compileWorkflow() assigns a synthetic one; ' +
          'pass { workflowId } if you need a specific value.',
      );
    }
    const file = join(this.workDir, `${workflow.id}.json`);
    await writeFile(file, JSON.stringify(workflow), 'utf8');

    const { stdout, stderr, code } = await this.n8n(['import:workflow', `--input=${file}`]);
    if (code !== 0) {
      throw new RunnerError(`n8n import:workflow failed:\n${stderr || stdout}`);
    }
    return workflow.id;
  }

  async execute(workflowId: string): Promise<RunResult> {
    this.assertLive();
    const { stdout, stderr } = await this.n8n(['execute', `--id=${workflowId}`, '--rawOutput']);
    const combined = `${stdout}\n${stderr}`;

    if (/Missing node to start execution/.test(combined)) {
      throw new NotStartableError(
        `Workflow "${workflowId}" has no trigger n8n's CLI can start from. ` +
          'Only manualTrigger, executeWorkflowTrigger, and manualChatTrigger work. ' +
          'Compile the workflow first — compileWorkflow() injects a startable trigger. ' +
          "(n8n's own message suggests adding an Execute Workflow Trigger node; ignore it.)",
      );
    }

    try {
      return parseRunOutput(stdout);
    } catch (err) {
      // Include both streams: n8n writes most of its diagnostics to stdout, so
      // reporting only stderr usually shows an empty string and tells nobody
      // anything.
      throw new RunnerError(
        `Could not read the result of executing "${workflowId}".\n` +
          `--- stdout (${stdout.length} bytes) ---\n${stdout.slice(0, 2000)}\n` +
          `--- stderr (${stderr.length} bytes) ---\n${stderr.slice(0, 1000)}`,
        err,
      );
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await rm(this.workDir, { recursive: true, force: true }).catch(() => {});
    if (this.ownsUserFolder) {
      await rm(this.userFolder, { recursive: true, force: true }).catch(() => {});
    }
  }

  private assertLive(): void {
    if (this.disposed) throw new RunnerError('Session has been disposed.');
  }
}

export class LocalRunner implements Runner {
  constructor(private readonly opts: LocalRunnerOptions = {}) {}

  /** Whether an n8n executable is usable, for a preflight check. */
  static async isAvailable(n8nPath = 'n8n'): Promise<boolean> {
    try {
      await run(n8nPath, ['--version'], { timeout: 60_000 });
      return true;
    } catch {
      return false;
    }
  }

  async start(): Promise<Session> {
    const n8nPath = this.opts.n8nPath ?? 'n8n';
    const ownsUserFolder = !this.opts.userFolder;
    const userFolder = this.opts.userFolder ?? (await mkdtemp(join(tmpdir(), 'flowproof-n8n-')));
    const workDir = await mkdtemp(join(tmpdir(), 'flowproof-wf-'));

    return new LocalSession(
      n8nPath,
      userFolder,
      ownsUserFolder,
      this.opts.timeoutMs ?? 120_000,
      this.opts.env ?? {},
      workDir,
    );
  }
}

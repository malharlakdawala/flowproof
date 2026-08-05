/** `flowproof compile <source>` — produce the safe-to-execute artifact. */
import { writeFile } from 'node:fs/promises';
import {
  compileWorkflow,
  assertCompiled,
  UnmockedNodesError,
} from '@malharlakdawala/flowproof-mock';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { WorkflowSource } from '@malharlakdawala/flowproof-connect';
import { loadConfig } from '../config.js';
import { resolveSource, loadModel, type SourceArgs } from '../source.js';
import { fixturePaths, loadOrScaffoldFixtures } from '../fixtures.js';

export interface CompileCommandArgs extends SourceArgs {
  fixtures?: string;
  out?: string;
  config?: string;
}

export const EXIT_FIXTURES_NEEDED = 3;

/** Shared by compile and run: resolve source, model, and fixtures. */
export async function prepare(args: CompileCommandArgs): Promise<
  | {
      ok: true;
      model: WorkflowModel;
      source: WorkflowSource;
      fixtures: Record<string, unknown>;
      fixturePath: string;
    }
  | { ok: false; code: number }
> {
  let config;
  try {
    config = await loadConfig(args.config);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return { ok: false, code: 2 };
  }

  let source: WorkflowSource;
  let model: WorkflowModel;
  try {
    source = resolveSource(args, config);
    model = await loadModel(source);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return { ok: false, code: 2 };
  }

  const paths = fixturePaths(source, { explicit: args.fixtures, out: args.out });
  if (!paths) {
    process.stderr.write(
      'flowproof: --fixtures <path> is required for instance sources ' +
        '(there is no local workflow file to sit beside).\n',
    );
    return { ok: false, code: 2 };
  }

  let loaded;
  try {
    loaded = await loadOrScaffoldFixtures(model, paths);
  } catch (err) {
    process.stderr.write(`flowproof: ${(err as Error).message}\n`);
    return { ok: false, code: 2 };
  }

  if (loaded.scaffolded) {
    process.stderr.write(
      `flowproof: no fixtures found, so I wrote a template to ${loaded.path}\n` +
        `  ${loaded.unfilled.length} node(s) need values. Fields the workflow actually reads\n` +
        `  were pre-filled as "TODO:<field>". Replace them and re-run.\n`,
    );
    return { ok: false, code: EXIT_FIXTURES_NEEDED };
  }
  if (loaded.unfilled.length > 0) {
    process.stderr.write(
      `flowproof: warning — still TODO in ${loaded.path}: ${loaded.unfilled.join(', ')}\n`,
    );
  }

  return { ok: true, model, source, fixtures: loaded.fixtures, fixturePath: loaded.path };
}

/** Turn a compiler failure into an actionable message. */
export function reportCompileError(err: unknown): number {
  if (err instanceof UnmockedNodesError) {
    process.stderr.write(`flowproof: ${err.message}\n`);
    return 1;
  }
  process.stderr.write(`flowproof: ${(err as Error).message}\n`);
  return 1;
}

export async function runCompileCommand(args: CompileCommandArgs): Promise<number> {
  const prepared = await prepare(args);
  if (!prepared.ok) return prepared.code;
  const { model, source, fixtures } = prepared;

  let compiled;
  try {
    compiled = compileWorkflow(model, fixtures as never);
    assertCompiled(compiled.workflow);
  } catch (err) {
    return reportCompileError(err);
  }

  const out =
    args.out ??
    (source.kind === 'file' && source.path
      ? source.path.replace(/\.json$/i, '') + '.compiled.json'
      : 'flowproof.compiled.json');

  await writeFile(out, JSON.stringify(compiled.workflow, null, 2) + '\n', 'utf8');

  process.stdout.write(
    `Compiled ${model.name}\n` +
      `  mocked nodes    ${compiled.compiledNodes.join(', ') || '(none)'}\n` +
      `  mocked triggers ${compiled.compiledTriggers.join(', ') || '(none)'}\n` +
      `  start node      ${compiled.startNode ?? '(already CLI-startable)'}\n` +
      `  wrote           ${out}\n`,
  );
  return 0;
}

/** Locating, loading, and scaffolding a workflow's fixture file. */
import { readFile, writeFile } from 'node:fs/promises';
import {
  scaffoldFixtures,
  unfilledFixtures,
  type FixtureSet,
} from '@malharlakdawala/flowproof-mock';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { WorkflowSource } from '@malharlakdawala/flowproof-connect';

export interface FixturePathArgs {
  /** An explicit `--fixtures` path; wins over every default. */
  explicit?: string;
  /** `--out`, the path the compiled artifact is written to. */
  out?: string;
}

export interface FixturePaths {
  /** Candidates to load fixtures from, in priority order. */
  read: string[];
  /** Where a scaffolded template is written. */
  write: string;
}

/** `orders.json` → `orders.fixtures.json` */
function fixturesBeside(path: string): string {
  return path.replace(/\.json$/i, '') + '.fixtures.json';
}

/**
 * Where a workflow's fixtures live.
 *
 * By default they sit alongside the workflow: `orders.json` →
 * `orders.fixtures.json`. When `--out` says generated files belong elsewhere, a
 * scaffolded template goes beside *that* instead of littering the directory the
 * source workflow was read from — but fixtures already sitting beside the
 * workflow are still picked up, so keeping them there and compiling into a build
 * directory keeps working.
 *
 * Instance sources have no local file to sit beside, so they must say where
 * fixtures live; `undefined` means "nowhere to default to".
 */
export function fixturePaths(
  source: WorkflowSource,
  args: FixturePathArgs = {},
): FixturePaths | undefined {
  if (args.explicit) return { read: [args.explicit], write: args.explicit };

  const besideOut = args.out ? fixturesBeside(args.out) : undefined;
  const besideSource =
    source.kind === 'file' && source.path ? fixturesBeside(source.path) : undefined;

  const write = besideOut ?? besideSource;
  if (!write) return undefined;
  const read = [...new Set([besideOut, besideSource].filter((p): p is string => p !== undefined))];
  return { read, write };
}

export interface FixtureLoad {
  fixtures: FixtureSet;
  /** True when no fixture file existed and a template was written. */
  scaffolded: boolean;
  /** The file the fixtures came from, or the template that was written. */
  path: string;
  /** Nodes whose fixture still holds an untouched TODO placeholder. */
  unfilled: string[];
}

export async function loadOrScaffoldFixtures(
  model: WorkflowModel,
  paths: FixturePaths,
): Promise<FixtureLoad> {
  for (const path of paths.read) {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      continue;
    }

    let fixtures: FixtureSet;
    try {
      fixtures = JSON.parse(text) as FixtureSet;
    } catch (err) {
      throw new Error(`Could not parse fixtures at ${path}: ${(err as Error).message}`);
    }
    if (!fixtures || typeof fixtures !== 'object' || Array.isArray(fixtures)) {
      throw new Error(`Fixtures at ${path} must be an object keyed by node name.`);
    }
    return { fixtures, scaffolded: false, path, unfilled: unfilledFixtures(fixtures) };
  }

  const template = scaffoldFixtures(model);
  // An all-pure workflow needs no fixtures at all. Writing an empty template and
  // stopping to ask for values would dead-end a workflow that is already ready
  // to compile, so there is nothing to scaffold and nothing to say.
  if (Object.keys(template).length === 0) {
    return { fixtures: template, scaffolded: false, path: paths.write, unfilled: [] };
  }

  await writeFile(paths.write, JSON.stringify(template, null, 2) + '\n', 'utf8');
  return {
    fixtures: template,
    scaffolded: true,
    path: paths.write,
    unfilled: unfilledFixtures(template),
  };
}

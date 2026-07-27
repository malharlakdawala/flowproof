/** Locating, loading, and scaffolding a workflow's fixture file. */
import { readFile, writeFile } from 'node:fs/promises';
import {
  scaffoldFixtures,
  unfilledFixtures,
  type FixtureSet,
} from '@malharlakdawala/flowproof-mock';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { WorkflowSource } from '@malharlakdawala/flowproof-connect';

/**
 * Default fixture path: alongside the workflow, `orders.json` →
 * `orders.fixtures.json`. Instance sources have no local file to sit beside, so
 * they must say where fixtures live.
 */
export function defaultFixturePath(source: WorkflowSource, explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (source.kind === 'file' && source.path) {
    return source.path.replace(/\.json$/i, '') + '.fixtures.json';
  }
  return undefined;
}

export interface FixtureLoad {
  fixtures: FixtureSet;
  /** True when the file did not exist and a template was written. */
  scaffolded: boolean;
  path: string;
  /** Nodes whose fixture still holds an untouched TODO placeholder. */
  unfilled: string[];
}

export async function loadOrScaffoldFixtures(
  model: WorkflowModel,
  path: string,
): Promise<FixtureLoad> {
  let text: string | undefined;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    const template = scaffoldFixtures(model);
    await writeFile(path, JSON.stringify(template, null, 2) + '\n', 'utf8');
    return { fixtures: template, scaffolded: true, path, unfilled: unfilledFixtures(template) };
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

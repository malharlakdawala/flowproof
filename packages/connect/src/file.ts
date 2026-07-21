/**
 * FileSource — load a workflow from a `.json` path, a raw JSON string, or an
 * already-parsed object. Also tolerates the partial "copy nodes from canvas"
 * clipboard JSON, which may omit top-level fields.
 */
import { readFile } from 'node:fs/promises';
import {
  buildWorkflowModel,
  type WorkflowModel,
  type RawN8nWorkflow,
} from '@malharlakdawala/flowproof-core';
import { ConnectError } from './types.js';

function parseJson(text: string, origin: string): RawN8nWorkflow {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new ConnectError(`Could not parse JSON from ${origin}: ${(err as Error).message}`, err);
  }
  return normalizeShape(data, origin);
}

/**
 * Accept both full exports and clipboard fragments. A clipboard fragment is an
 * object with `nodes` (and usually `connections`) but no `name`/`id`. We fill
 * in benign defaults so the model builder gets a well-formed shape.
 */
function normalizeShape(data: unknown, origin: string): RawN8nWorkflow {
  if (!data || typeof data !== 'object') {
    throw new ConnectError(`${origin} did not contain a workflow object.`);
  }
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.nodes)) {
    throw new ConnectError(
      `${origin} is missing a "nodes" array — it does not look like an n8n workflow or a canvas copy.`,
    );
  }
  return {
    ...obj,
    name: typeof obj.name === 'string' ? obj.name : 'Untitled Workflow',
    connections: (obj.connections as RawN8nWorkflow['connections']) ?? {},
  } as RawN8nWorkflow;
}

export async function loadFromFile(source: {
  path?: string;
  json?: string | object;
}): Promise<WorkflowModel> {
  let raw: RawN8nWorkflow;
  if (source.json !== undefined) {
    raw =
      typeof source.json === 'string'
        ? parseJson(source.json, 'inline JSON')
        : normalizeShape(source.json, 'inline object');
  } else if (source.path) {
    let text: string;
    try {
      text = await readFile(source.path, 'utf8');
    } catch (err) {
      throw new ConnectError(`Could not read workflow file "${source.path}".`, err);
    }
    raw = parseJson(text, `"${source.path}"`);
  } else {
    throw new ConnectError('FileSource requires either "path" or "json".');
  }
  return buildWorkflowModel(raw);
}

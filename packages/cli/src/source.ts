/** Resolve a WorkflowSource from CLI args, env, and config. */
import { connector, type WorkflowSource } from '@malharlakdawala/flowproof-connect';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';
import type { FlowProofConfig } from './config.js';

export interface SourceArgs {
  positionalSource?: string;
  instance?: boolean;
  url?: string;
  workflowId?: string;
}

export function resolveSource(args: SourceArgs, config: FlowProofConfig): WorkflowSource {
  if (args.instance) {
    const baseUrl = args.url ?? process.env.N8N_URL ?? '';
    const apiKey = process.env.N8N_API_KEY ?? '';
    const workflowId =
      args.workflowId ??
      (config.source?.kind === 'instance' ? config.source.workflowId : undefined) ??
      '';
    if (!baseUrl) throw new Error('Instance mode needs a base URL (--url or N8N_URL env).');
    if (!apiKey) throw new Error('Instance mode needs an API key (N8N_API_KEY env).');
    if (!workflowId) throw new Error('Instance mode needs a workflow id (--workflow-id).');
    return { kind: 'instance', baseUrl, apiKey, workflowId };
  }

  if (args.positionalSource) {
    return { kind: 'file', path: args.positionalSource };
  }

  if (config.source) {
    if (config.source.kind === 'file') return { kind: 'file', path: config.source.path };
    return config.source;
  }

  throw new Error(
    'No workflow source. Pass a JSON file path, use --instance, or add a "source" to flowproof.config.json.',
  );
}

export function loadModel(source: WorkflowSource): Promise<WorkflowModel> {
  return connector.load(source);
}

/** Human-readable label for a source, with secrets stripped. */
export function describeSource(source: WorkflowSource): string {
  return source.kind === 'file'
    ? `file: ${source.path ?? '(inline)'}`
    : `instance: ${source.baseUrl} · workflow ${source.workflowId}`;
}

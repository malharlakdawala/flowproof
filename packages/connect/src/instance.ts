/**
 * InstanceSource — fetch a workflow from a live n8n instance via the public
 * REST API. Works for both Cloud (`https://<tenant>.app.n8n.cloud/api/v1`) and
 * self-hosted (`http://host:5678/api/v1`).
 *
 * Auth is the `X-N8N-API-KEY` header. The key is read from config/env by the
 * caller and is NEVER logged here.
 */
import {
  buildWorkflowModel,
  type WorkflowModel,
  type RawN8nWorkflow,
} from '@malharlakdawala/flowproof-core';
import { AuthError, ConnectError } from './types.js';

/** Injected for testing; defaults to global fetch (Node ≥ 20). */
export type FetchLike = typeof fetch;

function normalizeBaseUrl(baseUrl: string): string {
  let url = baseUrl.trim().replace(/\/+$/, '');
  if (!/\/api\/v\d+$/.test(url)) url += '/api/v1';
  return url;
}

export interface InstanceOptions {
  baseUrl: string;
  apiKey: string;
  workflowId: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export async function loadFromInstance(opts: InstanceOptions): Promise<WorkflowModel> {
  const { apiKey, workflowId } = opts;
  if (!apiKey) throw new AuthError('An n8n API key is required for instance sources.');
  if (!workflowId) throw new ConnectError('A workflowId is required for instance sources.');

  const base = normalizeBaseUrl(opts.baseUrl);
  const url = `${base}/workflows/${encodeURIComponent(workflowId)}`;
  const doFetch = opts.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);

  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { 'X-N8N-API-KEY': apiKey, accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (err) {
    // Redact everything network-level; never surface the URL with any token.
    throw new ConnectError(
      `Could not reach n8n instance at ${base}. Check the URL and network. (${(err as Error).name})`,
      err,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (res.status === 401 || res.status === 403) {
    throw new AuthError(
      'n8n rejected the API key (HTTP ' +
        res.status +
        '). Check N8N_API_KEY and that the public API is enabled (not available on the free Cloud trial).',
    );
  }
  if (res.status === 404) {
    throw new ConnectError(`Workflow "${workflowId}" was not found on ${base}.`);
  }
  if (!res.ok) {
    throw new ConnectError(
      `n8n API returned HTTP ${res.status} fetching workflow "${workflowId}".`,
    );
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new ConnectError('n8n API returned a non-JSON response.', err);
  }

  // The API may return the workflow directly or wrapped in { data: {...} }.
  const raw = ((body as { data?: unknown }).data ?? body) as RawN8nWorkflow;
  if (!raw || !Array.isArray(raw.nodes)) {
    throw new ConnectError('n8n API response did not contain a workflow with a "nodes" array.');
  }

  const n8nVersion =
    (raw.meta as { instanceVersion?: string } | undefined)?.instanceVersion ?? undefined;
  return buildWorkflowModel(raw, { n8nVersion });
}

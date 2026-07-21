import { describe, it, expect } from 'vitest';
import { loadFromFile } from './file.js';
import { loadFromInstance } from './instance.js';
import { AuthError, ConnectError } from './types.js';

const NB = 'n8n-nodes-base.';

const workflow = {
  id: 'abc',
  name: 'From Instance',
  nodes: [
    { id: '1', name: 'Trigger', type: `${NB}manualTrigger` },
    { id: '2', name: 'Set', type: `${NB}set` },
  ],
  connections: { Trigger: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
};

describe('loadFromFile', () => {
  it('loads from a raw JSON string', async () => {
    const m = await loadFromFile({ json: JSON.stringify(workflow) });
    expect(m.name).toBe('From Instance');
    expect(m.nodes).toHaveLength(2);
  });

  it('loads from an object', async () => {
    const m = await loadFromFile({ json: workflow });
    expect(m.getNode('Set')?.purity).toBe('pure');
  });

  it('tolerates partial canvas-copy JSON (no name/connections)', async () => {
    const fragment = { nodes: [{ id: '1', name: 'X', type: `${NB}set` }] };
    const m = await loadFromFile({ json: fragment });
    expect(m.name).toBe('Untitled Workflow');
    expect(m.edges).toHaveLength(0);
  });

  it('gives a clear error on malformed JSON, not a stack trace', async () => {
    await expect(loadFromFile({ json: '{ not json ' })).rejects.toBeInstanceOf(ConnectError);
  });

  it('errors when neither path nor json is provided', async () => {
    await expect(loadFromFile({})).rejects.toThrow(/requires either/);
  });
});

describe('loadFromInstance', () => {
  const okFetch = (async () =>
    new Response(JSON.stringify(workflow), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;

  it('normalizes base URL and fetches the workflow', async () => {
    let seenUrl = '';
    let seenKey = '';
    const spy = (async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seenKey = (init?.headers as Record<string, string>)['X-N8N-API-KEY'] ?? '';
      return new Response(JSON.stringify({ data: workflow }), { status: 200 });
    }) as unknown as typeof fetch;

    const m = await loadFromInstance({
      baseUrl: 'https://tenant.app.n8n.cloud',
      apiKey: 'secret-key',
      workflowId: 'abc',
      fetchImpl: spy,
    });
    expect(m.name).toBe('From Instance');
    expect(seenUrl).toBe('https://tenant.app.n8n.cloud/api/v1/workflows/abc');
    expect(seenKey).toBe('secret-key');
  });

  it('unwraps a bare (non-data-wrapped) response', async () => {
    const m = await loadFromInstance({
      baseUrl: 'http://localhost:5678/api/v1',
      apiKey: 'k',
      workflowId: 'abc',
      fetchImpl: okFetch,
    });
    expect(m.nodes).toHaveLength(2);
  });

  it('throws AuthError on 401', async () => {
    const f = (async () => new Response('nope', { status: 401 })) as unknown as typeof fetch;
    await expect(
      loadFromInstance({
        baseUrl: 'http://h/api/v1',
        apiKey: 'bad',
        workflowId: 'x',
        fetchImpl: f,
      }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('throws ConnectError on 404', async () => {
    const f = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    await expect(
      loadFromInstance({ baseUrl: 'http://h/api/v1', apiKey: 'k', workflowId: 'x', fetchImpl: f }),
    ).rejects.toThrow(/not found/);
  });

  it('requires an api key', async () => {
    await expect(
      loadFromInstance({ baseUrl: 'http://h', apiKey: '', workflowId: 'x' }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('never includes the api key in a network error message', async () => {
    const f = (async () => {
      throw new Error('boom');
    }) as unknown as typeof fetch;
    const err = await loadFromInstance({
      baseUrl: 'http://h/api/v1',
      apiKey: 'super-secret',
      workflowId: 'x',
      fetchImpl: f,
    }).catch((e) => e as Error);
    expect(err.message).not.toContain('super-secret');
  });
});

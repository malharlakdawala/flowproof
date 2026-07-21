# @malharlakdawala/flowproof-connect

Workflow sources for [FlowProof](../../README.md). Two loaders, one output type (`WorkflowModel`).

```ts
import { connect } from '@malharlakdawala/flowproof-connect';

// From an exported JSON file
const a = await connect.file('./onboarding.json');

// From a live n8n instance (Cloud or self-hosted)
const b = await connect.instance({
  baseUrl: process.env.N8N_URL!, // https://tenant.app.n8n.cloud  or  http://host:5678
  apiKey: process.env.N8N_API_KEY!, // sent as X-N8N-API-KEY, never logged
  workflowId: 'abc123',
});
```

- **FileSource** accepts a path, a raw JSON string, or a parsed object — and tolerates partial "copy from canvas" fragments.
- **InstanceSource** calls `GET /api/v1/workflows/{id}`, auto-appends `/api/v1` to a bare base URL, and raises a clear `AuthError` on 401/403. The n8n public API is not available on the free Cloud trial.

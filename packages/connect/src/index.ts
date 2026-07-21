/** Public API for @malharlakdawala/flowproof-connect. */
import { loadFromFile } from './file.js';
import { loadFromInstance } from './instance.js';
import type { Connector, WorkflowSource } from './types.js';
import type { WorkflowModel } from '@malharlakdawala/flowproof-core';

export * from './types.js';
export { loadFromFile } from './file.js';
export { loadFromInstance, type InstanceOptions, type FetchLike } from './instance.js';

/** Default connector that dispatches on source kind. */
export const connector: Connector = {
  async load(source: WorkflowSource): Promise<WorkflowModel> {
    if (source.kind === 'file') return loadFromFile(source);
    return loadFromInstance(source);
  },
};

/** Ergonomic helpers mirroring the SDK's `connect.file(...)` / `connect.instance(...)`. */
export const connect = {
  file: (pathOrJson: string | object): Promise<WorkflowModel> =>
    typeof pathOrJson === 'string' && /\n|\{/.test(pathOrJson)
      ? loadFromFile({ json: pathOrJson })
      : typeof pathOrJson === 'string'
        ? loadFromFile({ path: pathOrJson })
        : loadFromFile({ json: pathOrJson }),
  instance: (opts: {
    baseUrl: string;
    apiKey: string;
    workflowId: string;
  }): Promise<WorkflowModel> => loadFromInstance(opts),
};

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.{test,spec}.ts'],
    environment: 'node',
    /**
     * The integration suites (`runner/local.test.ts`, `runner/contract.test.ts`)
     * each spawn a real n8n, and a spawned n8n binds its Task Broker to a fixed
     * port (5679) and shares one SQLite database via N8N_USER_FOLDER. Two of them
     * at once collide, and the loser exits 0 having written no payload — which
     * surfaces as `ExtractError: No JSON object found in n8n output`, a confusing
     * way to say "another n8n held the port".
     *
     * Only the E2E runs are affected, so only they give up file parallelism; the
     * default unit run stays parallel and fast.
     */
    fileParallelism: process.env.FLOWPROOF_E2E !== '1',
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['packages/*/src/**/*.{test,spec}.ts', 'packages/*/src/index.ts'],
      /**
       * A ratchet, not an aspiration: set at or just under what the suite
       * actually covers, so the gate is green today and can only be raised.
       * Raise these as coverage rises; never lower them to make a red build
       * green.
       *
       * Deliberately *not* restating the current measurement here — the numbers
       * moved the moment #13/#14/#15 landed, and a stale figure in a comment is
       * worse than none, because it invites a contributor to read a regression
       * as normal. `pnpm test:coverage` prints the live numbers.
       */
      thresholds: {
        statements: 78,
        branches: 79,
        functions: 85,
        lines: 78,
      },
    },
  },
});

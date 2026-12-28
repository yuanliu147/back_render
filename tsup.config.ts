import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { cli: 'src/cli/index.ts', 'prewarm-worker': 'src/market/prewarm-worker.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outExtension: () => ({ js: '.js' }),
  removeNodeProtocol: false,
  external: ['node:sqlite', '@duckdb/node-api'],
});

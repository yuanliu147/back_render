#!/usr/bin/env node
process.removeAllListeners('warning');
const { runCli } = await import('../dist/cli.js');
await runCli(process.argv.slice(2)).catch((e) => {
  console.error(e?.message || e);
  process.exitCode = 1;
});

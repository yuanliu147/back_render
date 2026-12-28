import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

// 顶层先解析共享临时根目录：Playwright 先加载 config 再 fork worker，
// 主进程写入的 E2E_TMP_HOME 会被 worker 与 globalTeardown 继承，保证全局唯一目录。
const E2E_HOME =
  process.env.E2E_TMP_HOME ??
  (process.env.E2E_TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'br-e2e-')));

fs.mkdirSync(E2E_HOME, { recursive: true });
process.env.BACK_RENDER_HOME = E2E_HOME;
process.env.BACK_RENDER_BROWSER_CMD = 'true';
process.env.BACK_RENDER_BIN = `${process.execPath} ${path.resolve('bin/back-render.mjs')}`;

const configFile = path.join(E2E_HOME, 'config.json');
if (!fs.existsSync(configFile)) {
  fs.writeFileSync(configFile, JSON.stringify({ serverPort: 18871 }), 'utf8');
}

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/globalSetup.ts',
  globalTeardown: './e2e/globalTeardown.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    headless: true,
    actionTimeout: 20_000,
    launchOptions: {
      executablePath:
        process.env.BACK_RENDER_CHROME_PATH ||
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--no-first-run', '--disable-gpu'],
    },
  },
});

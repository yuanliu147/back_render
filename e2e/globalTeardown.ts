import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function stopHome(home: string): void {
  try {
    execFileSync(process.execPath, [path.resolve('bin/back-render.mjs'), 'stop'], {
      cwd: process.cwd(),
      env: { ...process.env, BACK_RENDER_HOME: home },
      stdio: 'ignore',
      timeout: 15_000,
    });
  } catch {
    // 忽略停止异常，继续兜底清理
  }
}

export default async function globalTeardown(): Promise<void> {
  const home = process.env.E2E_TMP_HOME;
  if (!home) return;
  stopHome(home);
  try {
    for (const ent of fs.readdirSync(home, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name.startsWith('lc-home-')) {
        stopHome(path.join(home, ent.name));
      }
    }
  } catch {
    // 目录可能已不存在
  }
  fs.rmSync(home, { recursive: true, force: true });
}

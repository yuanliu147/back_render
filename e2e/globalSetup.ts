import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export default async function globalSetup(): Promise<void> {
  const home = process.env.E2E_TMP_HOME || process.env.BACK_RENDER_HOME;
  if (home) {
    fs.mkdirSync(home, { recursive: true });
    const configFile = path.join(home, 'config.json');
    if (!fs.existsSync(configFile)) {
      fs.writeFileSync(configFile, JSON.stringify({ serverPort: 18871 }), 'utf8');
    }
  }
  execFileSync('pnpm', ['build'], {
    cwd: process.cwd(),
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    stdio: 'inherit',
    timeout: 180_000,
  });
}

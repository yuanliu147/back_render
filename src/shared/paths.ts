import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ResolvedPaths {
  home: string;
  runsDir: string;
  cacheDir: string;
  configDir: string;
  configFile: string;
  runsIndexFile: string;
  marketCacheFile: string;
  serverJson: string;
  serverLog: string;
}

export function resolvePaths(env?: NodeJS.ProcessEnv): ResolvedPaths {
  const e = env ?? process.env;
  const brHome = e.BACK_RENDER_HOME;
  let home: string;
  let runsDir: string;
  let cacheDir: string;
  let configDir: string;
  if (brHome) {
    home = path.resolve(brHome);
    runsDir = path.join(home, 'runs');
    cacheDir = path.join(home, 'cache');
    configDir = home;
  } else {
    const base = os.homedir();
    home = path.join(base, '.back-render');
    runsDir = path.join(home, 'runs');
    cacheDir = path.join(base, '.cache', 'back-render');
    configDir = path.join(base, '.config', 'back-render');
  }
  const configFile = path.join(configDir, 'config.json');
  return {
    home,
    runsDir,
    cacheDir,
    configDir,
    configFile,
    runsIndexFile: path.join(cacheDir, 'runs-index.json'),
    marketCacheFile: path.join(cacheDir, 'market_cache.sqlite'),
    serverJson: path.join(cacheDir, 'server.json'),
    serverLog: path.join(cacheDir, 'server.log'),
  };
}

function findDistRootUp(startDir: string, rel: string): string | null {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'dist', rel))) {
      return path.join(dir, 'dist', rel);
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function resolveDistFile(rel: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (path.basename(here) === 'dist' && fs.existsSync(path.join(here, rel))) {
    return path.join(here, rel);
  }
  const fromCwd = findDistRootUp(process.cwd(), rel);
  if (fromCwd) return fromCwd;
  const fromHere = findDistRootUp(here, rel);
  if (fromHere) return fromHere;
  throw new Error(`未找到构建产物 dist/${rel}，请先运行 pnpm build`);
}

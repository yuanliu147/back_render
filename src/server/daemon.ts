import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { resolveDistFile, type ResolvedPaths } from '../shared/paths';
import { readConfigJson } from '../datasources/config.js';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function safeResolveCliJs(): string | null {
  try {
    return resolveDistFile('cli.js');
  } catch {
    return null;
  }
}

export function isBackRenderDaemonPid(pid: number, home: string, cliJsPath?: string | null): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  let cmdline = '';
  try {
    cmdline = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return false;
  }
  const cliMatch = cmdline.includes('dist/cli.js') || (cliJsPath ? cmdline.includes(cliJsPath) : false);
  return cliMatch && cmdline.includes('--daemon-child') && cmdline.includes('--br-home') && cmdline.includes(home);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

async function waitPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    if (!isPidAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
}

async function probeHealth(port: number, token: string, timeoutMs = 500): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: token ? { 'x-br-token': token } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean; app?: string };
    return body?.ok === true && body?.app === 'back-render';
  } catch {
    return false;
  }
}

function readLogTail(logFile: string, lines = 20): string {
  try {
    const text = fs.readFileSync(logFile, 'utf8');
    return text.trimEnd().split('\n').slice(-lines).join('\n') || '(日志为空)';
  } catch {
    return '(暂无 server.log 日志)';
  }
}

export function readConfigServerPort(configFile: string): number | null {
  const cfg = readConfigJson(configFile);
  const p = Number(cfg.serverPort);
  if (Number.isInteger(p) && p > 0 && p < 65536) return p;
  return null;
}

function acquireLock(lockFile: string): number | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeSync(fd, String(process.pid));
      return fd;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockFile);
        if (Date.now() - st.mtimeMs > 30_000) {
          fs.unlinkSync(lockFile);
          continue;
        }
      } catch {
        // 锁刚好被别人释放则重试一次
        continue;
      }
      return null;
    }
  }
  return null;
}

export async function ensureDaemon(paths: ResolvedPaths): Promise<{ port: number; token: string; urlBase: string }> {
  fs.mkdirSync(paths.cacheDir, { recursive: true });

  const tryReuse = async (): Promise<{ port: number; token: string; urlBase: string } | null> => {
    let info: any = null;
    try {
      info = JSON.parse(fs.readFileSync(paths.serverJson, 'utf8'));
    } catch {
      return null;
    }
    if (!info || info.home !== paths.home || typeof info.port !== 'number' || !info.token) return null;
    if (await probeHealth(info.port, String(info.token), 500)) {
      return { port: info.port, token: String(info.token), urlBase: `http://127.0.0.1:${info.port}` };
    }
    return null;
  };

  const reused0 = await tryReuse();
  if (reused0) return reused0;

  const lockFile = path.join(paths.cacheDir, 'server.lock');

  // 外层循环支持「等待者发现持锁者已异常退出（锁消失）后接管重新抢锁一次」
  for (let round = 0; round < 2; round++) {
    const fd = acquireLock(lockFile);
    if (fd === null) {
      // 等待者分支：轮询 server.json + health，最多 8 秒
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        await sleep(100);
        const r = await tryReuse();
        if (r) return r;
        if (!fs.existsSync(lockFile)) break; // 持锁者提前退出，跳出等待去重新抢锁
      }
      if (!fs.existsSync(lockFile) && round === 0) continue;
      throw new Error(
        `等待后台服务启动超时（其它进程持有启动锁但未就绪）。server.log 末尾：\n${readLogTail(paths.serverLog, 20)}`,
      );
    }

    // 抢到锁的分支
    try {
      const reused = await tryReuse();
      if (reused) return reused;

      const cliJsPath = resolveDistFile('cli.js');
      // 清理已确认属于本 home 的残留旧 daemon（绝不碰身份不明的 PID）
      let stale: any = null;
      try {
        stale = JSON.parse(fs.readFileSync(paths.serverJson, 'utf8'));
      } catch {
        stale = null;
      }
      if (stale && typeof stale.pid === 'number' && isBackRenderDaemonPid(stale.pid, paths.home, cliJsPath)) {
        try {
          process.kill(stale.pid, 'SIGTERM');
        } catch {
          // 已退出则忽略
        }
        await waitPidExit(stale.pid, 2000);
        if (isPidAlive(stale.pid)) {
          throw new Error(`旧后台服务（PID ${stale.pid}）未停止，已中止启动以避免进程堆积；请手动检查该进程后重试`);
        }
      }
      try {
        fs.unlinkSync(paths.serverJson);
      } catch {
        // 不存在忽略
      }

      const startPort = readConfigServerPort(paths.configFile) ?? 18765;
      fs.mkdirSync(path.dirname(paths.serverLog), { recursive: true });
      const logFd = fs.openSync(paths.serverLog, 'a');
      let child;
      try {
        child = spawn(
          process.execPath,
          [
            cliJsPath,
            'serve',
            '--daemon-child',
            '--br-home',
            paths.home,
            '--br-runs-dir',
            paths.runsDir,
            '--br-cache-dir',
            paths.cacheDir,
            '--br-config-file',
            paths.configFile,
            '--port',
            String(startPort),
          ],
          {
            detached: true,
            stdio: ['ignore', logFd, logFd],
            env: { ...process.env },
          },
        );
      } finally {
        fs.closeSync(logFd);
      }
      child.on('error', () => {});
      child.unref();

      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        await sleep(100);
        const r = await tryReuse();
        if (r) return r;
      }
      throw new Error(
        `后台服务启动超时（8 秒内未通过健康检查）。server.log 末尾：\n${readLogTail(paths.serverLog, 20)}`,
      );
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        // 忽略关闭异常
      }
      try {
        if (fs.readFileSync(lockFile, 'utf8') === String(process.pid)) {
          fs.unlinkSync(lockFile);
        }
      } catch {
        // 锁已不存在则忽略
      }
    }
  }

  throw new Error(`后台服务启动失败，请查看日志：${paths.serverLog}`);
}

export async function stopDaemon(paths: ResolvedPaths): Promise<boolean> {
  let info: any = null;
  try {
    info = JSON.parse(fs.readFileSync(paths.serverJson, 'utf8'));
  } catch {
    return false;
  }

  const pid = Number(info?.pid);
  const cliJsPath = safeResolveCliJs();
  if (!isBackRenderDaemonPid(pid, paths.home, cliJsPath)) {
    // 身份校验不通过（含 PID 复用 / 测试自身 / 陈旧文件）：绝不发 HTTP、绝不 kill
    try {
      fs.unlinkSync(paths.serverJson);
    } catch {
      // 忽略
    }
    return false;
  }

  const httpStart = Date.now();
  if (typeof info.port === 'number' && info.token) {
    try {
      await fetch(`http://127.0.0.1:${info.port}/api/shutdown`, {
        method: 'POST',
        headers: { 'x-br-token': String(info.token) },
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // 超时或连接拒绝时继续走轮询与 SIGTERM 兜底
    }
  }
  const remain = Math.max(0, 5000 - (Date.now() - httpStart));
  const exitedGracefully = await waitPidExit(pid, remain);
  if (!exitedGracefully && isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // 忽略
    }
    const exitedAfterTerm = await waitPidExit(pid, 3000);
    if (!exitedAfterTerm && isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // 忽略，最终按 PID 存活状态处理
      }
      await waitPidExit(pid, 2000);
    }
  }

  const stopped = !isPidAlive(pid);
  if (stopped) {
    try {
      fs.unlinkSync(paths.serverJson);
    } catch {
      // 忽略
    }
  } else {
    console.error(`后台服务 PID ${pid} 在 SIGTERM/SIGKILL 后仍未退出，已保留 server.json；请手动检查并处理该进程`);
  }
  return stopped;
}

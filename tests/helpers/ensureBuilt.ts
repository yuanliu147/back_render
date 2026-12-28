import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HASH = crypto.createHash('sha1').update(PROJECT_ROOT).digest('hex').slice(0, 16);
const LOCK_FILE = path.join(os.tmpdir(), `back-render-ensure-built-${HASH}.lock`);
const DONE_FILE = path.join(os.tmpdir(), `back-render-ensure-built-${HASH}.done`);

const POLL_INTERVAL_MS = 200;
const WAIT_TIMEOUT_MS = 120_000;
const STALE_LOCK_MS = 180_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tryAcquireLock(): boolean {
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
  try {
    const fd = fs.openSync(LOCK_FILE, 'wx');
    fs.writeFileSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
    throw err;
  }
}

function cleanStaleLock(): void {
  try {
    const st = fs.statSync(LOCK_FILE);
    if (Date.now() - st.mtimeMs > STALE_LOCK_MS) {
      fs.rmSync(LOCK_FILE, { force: true });
    }
  } catch {
    // 锁已被持有者释放，忽略
  }
}

function runBuildStep(cmd: string, args: string[]): void {
  try {
    execFileSync(cmd, args, {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err: any) {
    const out = err?.stdout ? String(err.stdout) : '';
    const errOut = err?.stderr ? String(err.stderr) : '';
    throw new Error(`构建命令失败: ${cmd} ${args.join(' ')}\n${out}\n${errOut}`, { cause: err });
  }
}

/**
 * 跨 vitest worker 文件锁保证 dist/cli.js 与自包含 dist/web/index.html 构建安全：
 * - 抢到 wx 锁者执行 tsup + build-web.mjs，写完成标记后删锁（跨独立 vitest 调用绝不复用陈旧标记）；
 * - 没抢到锁（说明确有他人正在构建）者每 200ms 轮询，他人释放锁且完成标记为本次等待期间新写入时复用其成果；
 * - 等锁超过 120s 超时抛错，mtime > 180s 的陈旧锁自动清理。
 */
export async function ensureBuilt(): Promise<void> {
  const start = Date.now();
  let firstSawLockAt: number | null = null;

  const hasFreshDoneFromPeer = (): boolean => {
    if (firstSawLockAt === null) return false;
    try {
      return fs.statSync(DONE_FILE).mtimeMs >= firstSawLockAt;
    } catch {
      return false;
    }
  };

  while (true) {
    // 已观察到他人正在构建：一旦对方完成（DONE_FILE 为本次等待期间写入）立即复用，绝不再抢锁触发第二次构建清空 dist/web
    if (hasFreshDoneFromPeer()) return;

    if (tryAcquireLock()) {
      try {
        // 抢到锁瞬间二次复查，避免排队交接时重复构建
        if (hasFreshDoneFromPeer()) return;
        runBuildStep('pnpm', ['exec', 'tsup']);
        runBuildStep(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'build-web.mjs')]);
        if (
          !fs.existsSync(path.join(PROJECT_ROOT, 'dist', 'cli.js')) ||
          !fs.existsSync(path.join(PROJECT_ROOT, 'dist', 'web', 'index.html'))
        ) {
          throw new Error('构建完成但缺少 dist/cli.js 或 dist/web/index.html');
        }
        fs.writeFileSync(DONE_FILE, String(Date.now()));
        return;
      } finally {
        fs.rmSync(LOCK_FILE, { force: true });
      }
    }

    if (firstSawLockAt === null) firstSawLockAt = Date.now();
    if (Date.now() - start > WAIT_TIMEOUT_MS) {
      throw new Error(`等待测试构建产物超时（${WAIT_TIMEOUT_MS / 1000}s）：${LOCK_FILE}`);
    }
    cleanStaleLock();
    await sleep(POLL_INTERVAL_MS);
  }
}

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import type { Manifest } from '../src/shared/types';
import { ensureDaemon, isBackRenderDaemonPid, stopDaemon } from '../src/server/daemon';
import { createBackRenderServer } from '../src/server/httpServer';
import { runCli } from '../src/cli/index';

const ROOT = path.resolve(__dirname, '..');
const CLI_JS = path.join(ROOT, 'dist', 'cli.js');
const BIN_JS = path.join(ROOT, 'bin', 'back-render.mjs');
const FAKE_BROWSER = path.join(ROOT, 'tests', 'helpers', 'fakeBrowser.mjs');

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'br-cli-test-'));
const home1 = path.join(rootTmp, 'home1');
const paths1 = resolvePaths({ BACK_RENDER_HOME: home1 });
const browserLog = path.join(rootTmp, 'fake-browser.log');

const savedEnv: Record<string, string | undefined> = {};
function setEnv(key: string, value: string): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  process.env[key] = value;
}

function baseEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    BACK_RENDER_HOME: home1,
    BACK_RENDER_BROWSER_CMD: `${process.execPath} ${FAKE_BROWSER}`,
    FAKE_BROWSER_LOG: browserLog,
    ...overrides,
  };
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function spawnTermIgnoringDaemon(home: string) {
  return spawn(
    process.execPath,
    ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000);', '--', '--daemon-child', '--br-home', home, CLI_JS],
    { stdio: 'ignore' },
  );
}

async function waitFor(cond: () => boolean, timeoutMs = 8000, label = '条件'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await sleep(100);
  }
  throw new Error(`等待超时: ${label}`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

function readServerJson(p: ResolvedPaths): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p.serverJson, 'utf8'));
  } catch {
    return null;
  }
}

function readBrowserLog(): string[] {
  if (!fs.existsSync(browserLog)) return [];
  return fs.readFileSync(browserLog, 'utf8').split('\n').filter(Boolean);
}

function sampleDates(): string[] {
  const out: string[] = [];
  let cur = '2023-11-01';
  while (out.length < 30) {
    const dow = new Date(cur + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(cur);
    cur = new Date(Date.parse(cur + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  }
  return out;
}

function makePayload() {
  const dates = sampleDates();
  return {
    title: '策略复盘测试',
    initCash: 1000000,
    daily: dates.map((date, i) => ({ date, equity: 1000000 + i * 8000 })),
    trades: [
      { type: 'stock', code: '600000', name: '浦发银行', buyDate: dates[1], sellDate: dates[10], buyPrice: 7, sellPrice: 7.5, shares: 1000 },
      { type: 'stock', code: '000001', name: '平安银行', buyDate: dates[5], buyPrice: 10, shares: 2000, sellDate: null },
    ],
    positions: [
      {
        date: dates[1],
        items: [
          { type: 'stock', code: '600000', name: '浦发银行', shares: 1000 },
          { type: 'board', code: '881101', name: '种植业与林业', shares: 100 },
        ],
      },
    ],
    events: [{ date: dates[1], side: 'buy', code: '600000', msg: '开盘买入平安银行' }],
  };
}

function runNodeSync(args: string[], env = baseEnv(), timeout = 20000) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', timeout, env });
}

const state: {
  runId?: string;
  runDir?: string;
  port?: number;
  token?: string;
  pid1?: number;
  dataEndDate?: string;
} = {};

describe('Task 6: CLI / HTTP server / daemon', () => {
  beforeAll(() => {
    execFileSync('pnpm', ['exec', 'tsup'], { cwd: ROOT, stdio: 'ignore', timeout: 120000 });
    expect(fs.existsSync(CLI_JS)).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'dist', 'prewarm-worker.js'))).toBe(true);

    fs.mkdirSync(paths1.cacheDir, { recursive: true });
    return getFreePort().then((port) => {
      writeJson(paths1.configFile, { serverPort: port });
    });
  }, 180000);

  afterAll(async () => {
    for (const h of [home1, path.join(rootTmp, 'home2'), path.join(rootTmp, 'split', 'home')]) {
      await stopDaemon(resolvePaths({ BACK_RENDER_HOME: h })).catch(() => {});
    }
    const p3: ResolvedPaths = {
      ...resolvePaths({ BACK_RENDER_HOME: path.join(rootTmp, 'split', 'home') }),
      runsDir: path.join(rootTmp, 'split', 'custom-runs'),
      cacheDir: path.join(rootTmp, 'split', 'custom-cache', 'deep'),
      configDir: path.join(rootTmp, 'split', 'custom-cfg'),
      configFile: path.join(rootTmp, 'split', 'custom-cfg', 'cfg.json'),
    };
    p3.runsIndexFile = path.join(p3.cacheDir, 'runs-index.json');
    p3.marketCacheFile = path.join(p3.cacheDir, 'market_cache.sqlite');
    p3.serverJson = path.join(p3.cacheDir, 'server.json');
    p3.serverLog = path.join(p3.cacheDir, 'server.log');
    await stopDaemon(p3).catch(() => {});
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }, 60000);

  it('1. stdin 中文按 1 字节跨 chunk 读取无乱码，--no-open 落盘且不拉 daemon', async () => {
    setEnv('BACK_RENDER_HOME', home1);
    setEnv('BACK_RENDER_BROWSER_CMD', `${process.execPath} ${FAKE_BROWSER}`);
    setEnv('FAKE_BROWSER_LOG', browserLog);

    const payload = makePayload();
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_JS, 'open', '--stdin-json', '--no-open', '--json'], {
        env: baseEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('stdin CLI 超时: ' + stderr));
      }, 20000);
      child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
      child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      for (let i = 0; i < buf.length; i++) {
        child.stdin.write(buf.subarray(i, i + 1));
      }
      child.stdin.end();
    });

    expect(result.code, result.stderr).toBe(0);
    const out = JSON.parse(result.stdout);
    expect(typeof out.runDir).toBe('string');
    expect(out.url ?? null).toBeNull();
    const manifest = JSON.parse(fs.readFileSync(path.join(out.runDir, 'manifest.json'), 'utf8')) as Manifest;
    expect(manifest.title).toBe('策略复盘测试');
    expect(manifest.generator).toBe('back-render');
    expect(manifest.layers?.sector).toBe(true);

    const planMeta = manifest.plans.find((p) => p.id === manifest.defaultPlan)!;
    const events = JSON.parse(
      fs.readFileSync(path.join(out.runDir, 'events', planMeta.fileKey + '.json'), 'utf8'),
    ) as { msg: string }[];
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].msg).toBe('开盘买入平安银行');
    expect(events[0].msg).not.toContain('�');
    expect(fs.existsSync(paths1.serverJson)).toBe(false);
    expect(readBrowserLog()).toEqual([]);
  }, 30000);

  it('2. --out 与 --run-id 同传报错退出码非 0 且 stderr 中文提示', async () => {
    const payloadFile = path.join(rootTmp, 'payload-main.json');
    writeJson(payloadFile, makePayload());
    const outDir = path.join(rootTmp, 'conflict-out');
    const res = runNodeSync([CLI_JS, 'open', payloadFile, '--out', outDir, '--run-id', 'abc', '--json']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/[一-龥]/);
    expect(res.stderr).toContain('--out');
    expect(fs.existsSync(outDir)).toBe(false);
  }, 30000);

  it('2b. config.json 损坏时 open --no-open 非零退出且 stderr 给中文 JSON 错误', async () => {
    const badHome = path.join(rootTmp, 'bad-config-home');
    const p = resolvePaths({ BACK_RENDER_HOME: badHome });
    fs.mkdirSync(p.configDir, { recursive: true });
    fs.writeFileSync(p.configFile, '{"serverPort": 18871,}', 'utf8');
    const payloadFile = path.join(rootTmp, 'payload-bad-config.json');
    writeJson(payloadFile, makePayload());
    const res = runNodeSync(
      [CLI_JS, 'open', payloadFile, '--no-open', '--json'],
      baseEnv({ BACK_RENDER_HOME: badHome }),
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('配置文件 JSON 格式错误');
    expect(res.stderr).toContain(p.configFile);
  }, 30000);

  it('2c. 全部净值无效时 CLI 非零退出且不写 run 目录', async () => {
    const badHome = path.join(rootTmp, 'invalid-equity-home');
    const payloadFile = path.join(rootTmp, 'payload-invalid-equity.json');
    writeJson(payloadFile, {
      title: '无效净值',
      daily: [{ date: '2023-01-03', equity: null }, { date: '2023-01-04', equity: 'bad' }],
    });
    const outDir = path.join(rootTmp, 'invalid-equity-run');
    const res = runNodeSync(
      [CLI_JS, 'open', payloadFile, '--out', outDir, '--no-open', '--json'],
      baseEnv({ BACK_RENDER_HOME: badHome }),
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('缺少有效净值/权益数据');
    expect(fs.existsSync(outDir)).toBe(false);
  }, 30000);

  it('3. 省略子命令 back-render <payload.json> 自动走 open，--data-end-date 生效', async () => {
    const payloadFile = path.join(rootTmp, 'payload-omit.json');
    const payload = makePayload();
    writeJson(payloadFile, payload);
    const cutDate = sampleDates()[20];
    const res = runNodeSync([CLI_JS, payloadFile, '--no-open', '--data-end-date', cutDate, '--json']);
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout);
    expect(fs.existsSync(path.join(out.runDir, 'manifest.json'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(out.runDir, 'manifest.json'), 'utf8')) as Manifest;
    expect(manifest.dataEndDate).toBe(cutDate);
  }, 30000);

  it('4. 默认 open 冷启动拉起 daemon（spawnSync 管道捕获 20s 内退出不卡）并打开浏览器', async () => {
    const payloadFile = path.join(rootTmp, 'payload-open.json');
    writeJson(payloadFile, makePayload());
    const res = runNodeSync(['dist/cli.js', 'open', payloadFile, '--json'].map((a) => (a === 'dist/cli.js' ? CLI_JS : a)), baseEnv(), 20000);
    expect(res.error).toBeUndefined();
    expect(res.signal).toBeNull();
    expect(res.status, `stderr: ${res.stderr}\nstdout: ${res.stdout}`).toBe(0);

    const out = JSON.parse(res.stdout);
    expect(typeof out.runId).toBe('string');
    expect(typeof out.runDir).toBe('string');
    expect(out.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(out.url).toContain(`run=${encodeURIComponent(out.runId)}`);

    await waitFor(() => readBrowserLog().includes(out.url), 8000, 'fakeBrowser 记录 URL');
    const info = readServerJson(paths1)!;
    expect(info).toBeTruthy();
    expect(info.home).toBe(home1);
    expect(isPidAlive(info.pid)).toBe(true);

    state.runId = out.runId;
    state.runDir = out.runDir;
    state.port = Number(out.url.match(/:(\d+)/)![1]);
    state.token = info.token;
    state.pid1 = info.pid;
  }, 40000);

  it('5. 复用已运行 daemon（pid 不变），manifest / data / kline / market 路由正确', async () => {
    const pidBefore = readServerJson(paths1)!.pid;
    const browserCountBefore = readBrowserLog().length;

    const res = runNodeSync([CLI_JS, 'open', state.runId!, '--no-browser', '--json']);
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout);
    expect(out.runId).toBe(state.runId);
    expect(out.url).toContain(`:${state.port}/`);
    expect(readServerJson(paths1)!.pid).toBe(pidBefore);
    expect(readBrowserLog().length).toBe(browserCountBefore);

    const base = `http://127.0.0.1:${state.port}`;
    const mRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/manifest`);
    expect(mRes.status).toBe(200);
    const manifest = (await mRes.json()) as Manifest;
    expect(manifest.dataEndDate).toBe(sampleDates()[29]);
    expect(manifest.title).toBe('策略复盘测试');

    const rRes = await fetch(`${base}/api/runs`);
    expect(rRes.status).toBe(200);
    const runsBody = (await rRes.json()) as { runs: { runId: string }[] };
    expect(runsBody.runs.some((r) => r.runId === state.runId)).toBe(true);

    const planId = manifest.defaultPlan;
    const dRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/data/daily/${encodeURIComponent(planId)}`);
    expect(dRes.status).toBe(200);
    const daily = (await dRes.json()) as { date: string }[];
    expect(Array.isArray(daily)).toBe(true);
    expect(daily.length).toBe(30);
    expect(daily[0].date).toBe(sampleDates()[0]);

    const kRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/kline?kind=stock&code=600000`);
    expect(kRes.status).toBe(200);
    const kline = (await kRes.json()) as { bars: { date: string }[]; dates: string[] };
    expect(Array.isArray(kline.bars)).toBe(true);
    expect(kline.bars.length).toBeGreaterThan(0);
    expect(kline.bars.length).toBe(kline.dates.length);
    for (const b of kline.bars) expect(b.date <= manifest.dataEndDate).toBe(true);

    const mkRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/market?planId=${encodeURIComponent(planId)}`);
    expect(mkRes.status).toBe(200);
    const market = (await mkRes.json()) as { dates: string[]; hs300Close: (number | null)[] };
    expect(market.dates.length).toBe(daily.length);
    expect(market.hs300Close.some((v) => typeof v === 'number')).toBe(true);

    const closeDate = sampleDates()[2];
    const closesRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/closes?date=${closeDate}&codes=600000,000001`);
    expect(closesRes.status).toBe(200);
    const closesBody = (await closesRes.json()) as { closes: Record<string, number | null> };
    expect(typeof closesBody.closes['600000']).toBe('number');
    expect(typeof closesBody.closes['000001']).toBe('number');

    const endRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/closes?date=2024-12-31&codes=600000`);
    const endBody = (await endRes.json()) as { closes: Record<string, number | null> };
    const atEndRes = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/closes?date=${manifest.dataEndDate}&codes=600000`);
    const atEndBody = (await atEndRes.json()) as { closes: Record<string, number | null> };
    expect(endBody.closes['600000']).toBe(atEndBody.closes['600000']);

    const badCode = await fetch(`${base}/api/runs/${encodeURIComponent(state.runId!)}/closes?date=${closeDate}&codes=60X000`);
    expect(badCode.status).toBe(400);
  }, 60000);

  it('6. --out 外部目录 run 能被复用服务读到，路径穿越被拒，refresh 校验 token', async () => {
    const externalOut = path.join(rootTmp, 'external-runs', 'my-out-run');
    const res = runNodeSync([CLI_JS, 'open', path.join(rootTmp, 'payload-open.json'), '--out', externalOut, '--json']);
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout);
    expect(path.resolve(out.runDir)).toBe(path.resolve(externalOut));
    expect(out.url).toContain(`run=${encodeURIComponent(out.runId)}`);
    expect(readServerJson(paths1)!.pid).toBe(state.pid1);

    const base = `http://127.0.0.1:${state.port}`;
    const mRes = await fetch(`${base}/api/runs/${encodeURIComponent(out.runId)}/manifest`);
    expect(mRes.status).toBe(200);
    expect(((await mRes.json()) as Manifest).title).toBe('策略复盘测试');

    const traversals = [
      `/api/runs/..%2F..%2Fetc/passwd/manifest`,
      `/api/runs/${encodeURIComponent('../etc')}/manifest`,
      `/api/runs/${encodeURIComponent(out.runId)}/data/${encodeURIComponent('../../manifest')}/main`,
      `/api/runs/${encodeURIComponent(out.runId)}/data/unknownKind/main`,
    ];
    for (const p of traversals) {
      const r = await fetch(base + p);
      expect([400, 404]).toContain(r.status);
      const text = await r.text();
      expect(text).not.toContain('root:');
      expect(text).not.toContain('浦发银行');
    }

    const noToken = await fetch(`${base}/api/runs/refresh`, { method: 'POST' });
    expect(noToken.status).toBe(403);
    const badToken = await fetch(`${base}/api/runs/refresh`, { method: 'POST', headers: { 'x-br-token': 'wrong' } });
    expect(badToken.status).toBe(403);
    const okRefresh = await fetch(`${base}/api/runs/refresh`, {
      method: 'POST',
      headers: { 'x-br-token': readServerJson(paths1)!.token },
    });
    expect(okRefresh.status).toBe(200);
    expect(await okRefresh.json()).toEqual({ ok: true });

    // open 复用 daemon 时即使服务端已缓存了「找不到」，refresh 也会清缓存——直接验证刷新后新注册的外部目录立即可读
    const manualRunId = 'manual-external-refresh-case';
    const manualDir = path.join(rootTmp, 'manual-ext', manualRunId);
    fs.cpSync(state.runDir!, manualDir, { recursive: true });
    // 先请求一次（未注册，404）
    const before = await fetch(`${base}/api/runs/${manualRunId}/manifest`);
    expect(before.status).toBe(404);
    // 外部进程直接改 runs-index.json（不经过 open），再通知 refresh
    const idxFile = paths1.runsIndexFile;
    const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    idx[manualRunId] = { runDir: manualDir, title: '策略复盘测试', lastOpenedAt: new Date().toISOString() };
    writeJson(idxFile, idx);
    const afterRefresh = await fetch(`${base}/api/runs/refresh`, {
      method: 'POST',
      headers: { 'x-br-token': readServerJson(paths1)!.token },
    });
    expect(afterRefresh.status).toBe(200);
    const after = await fetch(`${base}/api/runs/${manualRunId}/manifest`);
    expect(after.status).toBe(200);
  }, 60000);

  it('7. 中文 planId 映射 fileKey 可正常读取，不存在的方案返回 404', async () => {
    const daily = makePayload().daily;
    const cnPayload = { title: '中文方案测试', byPlan: { 方案一: { daily } } };
    const cnFile = path.join(rootTmp, 'payload-cn.json');
    writeJson(cnFile, cnPayload);
    const res = runNodeSync([CLI_JS, 'open', cnFile, '--no-browser', '--json']);
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout);

    const base = `http://127.0.0.1:${state.port}`;
    const mRes = await fetch(`${base}/api/runs/${encodeURIComponent(out.runId)}/manifest`);
    expect(mRes.status).toBe(200);
    const manifest = (await mRes.json()) as Manifest;
    const plan = manifest.plans.find((p) => p.id === '方案一')!;
    expect(plan).toBeTruthy();
    expect(plan.fileKey).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(plan.fileKey).not.toBe('方案一');

    const dRes = await fetch(`${base}/api/runs/${encodeURIComponent(out.runId)}/data/daily/${encodeURIComponent('方案一')}`);
    expect(dRes.status).toBe(200);
    const rows = (await dRes.json()) as unknown[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);

    const missing = await fetch(`${base}/api/runs/${encodeURIComponent(out.runId)}/data/daily/${encodeURIComponent('不存在方案')}`);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toBe('未找到该方案数据');
  }, 60000);

  it('8. 并发冷启动 ensureDaemon 只拉起一个 daemon（且使用拆分目录参数）', async () => {
    const home2 = path.join(rootTmp, 'home2');
    const p2 = resolvePaths({ BACK_RENDER_HOME: home2 });
    const port2 = await getFreePort();
    writeJson(p2.configFile, { serverPort: port2 });

    const [r1, r2] = await Promise.all([ensureDaemon(p2), ensureDaemon(p2)]);
    expect(r1.port).toBe(r2.port);
    expect(r1.token).toBe(r2.token);
    expect(r1.urlBase).toBe(`http://127.0.0.1:${r1.port}`);

    const info = readServerJson(p2)!;
    expect(info.home).toBe(home2);
    expect(info.port).toBe(r1.port);

    const psOut = execFileSync('ps', ['-eo', 'command='], { encoding: 'utf8' });
    const matched = psOut
      .split('\n')
      .filter((l) => l.includes('--daemon-child') && l.includes('--br-home') && l.includes(home2));
    expect(matched.length).toBe(1);

    // 第二次 ensureDaemon 直接复用
    const r3 = await ensureDaemon(p2);
    expect(r3.port).toBe(r1.port);

    const stopped = await stopDaemon(p2);
    expect(stopped).toBe(true);
    expect(fs.existsSync(p2.serverJson)).toBe(false);
    await waitFor(() => !isPidAlive(info.pid), 5000, 'home2 daemon 退出');
  }, 60000);

  it('9. 防误杀红线：PID 身份不符时绝不发 shutdown、绝不 kill，只清理 server.json', async () => {
    let shutdownHits = 0;
    const honeypot = http.createServer((req, res) => {
      if (req.url?.includes('/api/shutdown')) shutdownHits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => honeypot.listen(0, '127.0.0.1', () => resolve()));
    const honeypotPort = (honeypot.address() as net.AddressInfo).port;

    try {
      // 9a: pid 为当前测试进程
      const fakeHome = path.join(rootTmp, 'fake-home-self');
      const pf = resolvePaths({ BACK_RENDER_HOME: fakeHome });
      fs.mkdirSync(pf.cacheDir, { recursive: true });
      writeJson(pf.serverJson, { pid: process.pid, port: honeypotPort, token: 'bad', home: pf.home });
      const rSelf = await stopDaemon(pf);
      expect(rSelf).toBe(false);
      expect(fs.existsSync(pf.serverJson)).toBe(false);
      expect(shutdownHits).toBe(0);

      // 9b: pid 为一个无关存活子进程（如 sleep 30）
      const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
      try {
        await sleep(150);
        const fakeHome2 = path.join(rootTmp, 'fake-home-sleeper');
        const pf2 = resolvePaths({ BACK_RENDER_HOME: fakeHome2 });
        fs.mkdirSync(pf2.cacheDir, { recursive: true });
        writeJson(pf2.serverJson, { pid: sleeper.pid!, port: honeypotPort, token: 'bad', home: pf2.home });
        const rSleep = await stopDaemon(pf2);
        expect(rSleep).toBe(false);
        expect(fs.existsSync(pf2.serverJson)).toBe(false);
        expect(isPidAlive(sleeper.pid!)).toBe(true);
        expect(shutdownHits).toBe(0);
      } finally {
        sleeper.kill('SIGKILL');
      }
    } finally {
      honeypot.closeAllConnections?.();
      await new Promise<void>((resolve) => honeypot.close(() => resolve()));
    }
  }, 30000);

  it('9c. 已确认身份的 daemon 忽略 SIGTERM 时补 SIGKILL，退出后删除 server.json', async () => {
    const home = path.join(rootTmp, 'sigkill-home');
    const p = resolvePaths({ BACK_RENDER_HOME: home });
    fs.mkdirSync(p.cacheDir, { recursive: true });
    const child = spawnTermIgnoringDaemon(home);
    const pid = child.pid!;
    writeJson(p.serverJson, { pid, port: await getFreePort(), token: 'fake', home });
    try {
      await waitFor(() => isPidAlive(pid), 2000, '假 daemon 启动');
      const stopped = await stopDaemon(p);
      expect(stopped).toBe(true);
      expect(isPidAlive(pid)).toBe(false);
      expect(fs.existsSync(p.serverJson)).toBe(false);
    } finally {
      if (isPidAlive(pid)) child.kill('SIGKILL');
    }
  }, 20000);

  it('9d. ensureDaemon 清理旧进程失败时抛中文错，绝不堆积新 daemon', async () => {
    const home = path.join(rootTmp, 'stale-still-alive-home');
    const p = resolvePaths({ BACK_RENDER_HOME: home });
    fs.mkdirSync(p.cacheDir, { recursive: true });
    const child = spawnTermIgnoringDaemon(home);
    const pid = child.pid!;
    writeJson(p.serverJson, { pid, port: await getFreePort(), token: 'stale', home });
    writeJson(p.configFile, { serverPort: await getFreePort() });
    try {
      await waitFor(() => isBackRenderDaemonPid(pid, home, CLI_JS), 2000, '假 daemon 身份可校验');
      await sleep(150); // 等待 node -e 安装 SIGTERM 忽略处理器
      await expect(ensureDaemon(p)).rejects.toThrow(/旧后台服务.*未停止/);
      expect(isPidAlive(pid)).toBe(true);
      expect(readServerJson(p)?.pid).toBe(pid);
    } finally {
      if (isPidAlive(pid)) child.kill('SIGKILL');
      await stopDaemon(p).catch(() => {});
    }
  }, 20000);

  it('主控补充用例：非标准三父目录拆分的 ResolvedPaths 下 ensureDaemon / stopDaemon 成功', async () => {
    // 故意让 process.env.BACK_RENDER_HOME 保持 home1，验证 --br-* 显式覆盖生效
    const splitRoot = path.join(rootTmp, 'split');
    const p3: ResolvedPaths = {
      home: path.join(splitRoot, 'home'),
      runsDir: path.join(splitRoot, 'custom-runs'),
      cacheDir: path.join(splitRoot, 'custom-cache', 'deep'),
      configDir: path.join(splitRoot, 'custom-cfg'),
      configFile: path.join(splitRoot, 'custom-cfg', 'cfg.json'),
      runsIndexFile: '',
      marketCacheFile: '',
      serverJson: '',
      serverLog: '',
    };
    p3.runsIndexFile = path.join(p3.cacheDir, 'runs-index.json');
    p3.marketCacheFile = path.join(p3.cacheDir, 'market_cache.sqlite');
    p3.serverJson = path.join(p3.cacheDir, 'server.json');
    p3.serverLog = path.join(p3.cacheDir, 'server.log');
    const splitPort = await getFreePort();
    writeJson(p3.configFile, { serverPort: splitPort });

    const d = await ensureDaemon(p3);
    expect(d.urlBase).toBe(`http://127.0.0.1:${d.port}`);
    expect(d.port).toBe(splitPort); // 证明读的是 p3.configFile 而非其它 config
    const info = readServerJson(p3)!;
    expect(info.home).toBe(p3.home);
    expect(fs.existsSync(path.join(p3.home, 'cache', 'server.json'))).toBe(false);
    const health = await fetch(`${d.urlBase}/api/health`, { headers: { 'x-br-token': d.token } });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, app: 'back-render' });

    // 直接往 p3.runsDir 与 p3.runsIndexFile 写入 run，验证 daemon 用的是 --br-runs-dir / --br-cache-dir 覆盖后的路径
    const localRunId = 'split-local-run';
    const localRunDir = path.join(p3.runsDir, localRunId);
    fs.cpSync(state.runDir!, localRunDir, { recursive: true });
    const localM = await fetch(`http://127.0.0.1:${d.port}/api/runs/${localRunId}/manifest`);
    expect(localM.status).toBe(200); // 若 --br-runs-dir 未生效（用了 <home>/runs）这里会 404

    const extRunId = 'split-index-only-run';
    const extRunDir = path.join(rootTmp, 'split-ext-dir');
    fs.cpSync(state.runDir!, extRunDir, { recursive: true });
    writeJson(p3.runsIndexFile, {
      [extRunId]: { runDir: extRunDir, title: '策略复盘测试', lastOpenedAt: new Date().toISOString() },
    });
    const refresh = await fetch(`${d.urlBase}/api/runs/refresh`, {
      method: 'POST',
      headers: { 'x-br-token': d.token },
    });
    expect(refresh.status).toBe(200);
    const extM = await fetch(`http://127.0.0.1:${d.port}/api/runs/${extRunId}/manifest`);
    expect(extM.status).toBe(200); // 若 runsIndexFile 未跟随 --br-cache-dir 派生则 404

    const runsList = await (await fetch(`${d.urlBase}/api/runs`)).json();
    expect(runsList.runs.some((r: { runId: string }) => r.runId === localRunId)).toBe(true);
    expect(readServerJson(p3)!.pid).toBe(info.pid);

    const stopped = await stopDaemon(p3);
    expect(stopped).toBe(true);
    expect(fs.existsSync(p3.serverJson)).toBe(false);
    await waitFor(() => !isPidAlive(info.pid), 5000, '拆分目录 daemon 退出');
  }, 60000);

  it('createBackRenderServer 静态资源 / SPA fallback / Host 头校验 / 鉴权', async () => {
    const webRoot = path.join(rootTmp, 'fake-web-root');
    fs.mkdirSync(path.join(webRoot, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(webRoot, 'index.html'), '<html><body>SPA-SHELL-OK</body></html>', 'utf8');
    fs.writeFileSync(path.join(webRoot, 'assets', 'app.js'), 'console.log("app");', 'utf8');
    const staticPaths = resolvePaths({ BACK_RENDER_HOME: path.join(rootTmp, 'static-home') });
    const { server, closeDrivers } = await createBackRenderServer({
      paths: staticPaths,
      token: 'static-token',
      webRoot,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const h = await fetch(`${base}/api/health`);
      expect(h.status).toBe(200);
      expect(await h.json()).toEqual({ ok: true, app: 'back-render' });

      const root = await fetch(`${base}/`);
      expect(root.status).toBe(200);
      expect(root.headers.get('content-type')).toContain('text/html');
      expect(await root.text()).toContain('SPA-SHELL-OK');

      const spa = await fetch(`${base}/dashboard/view`);
      expect(spa.status).toBe(200);
      expect(await spa.text()).toContain('SPA-SHELL-OK');

      const js = await fetch(`${base}/assets/app.js`);
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toMatch(/javascript/);

      const badAsset = await fetch(`${base}/assets/..%2F..%2Fpackage.json`);
      expect([400, 403, 404]).toContain(badAsset.status);

      const badHost = await new Promise<{ status: number }>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: '/api/runs', headers: { Host: 'evil.example.com' } },
          (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(badHost.status).toBe(403);
    } finally {
      await closeDrivers();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);

  it('runs / open-run / runCli 直接调用 / build 子命令注册与离线分支', async () => {
    const runsRes = runNodeSync([CLI_JS, 'runs', '--json']);
    expect(runsRes.status, runsRes.stderr).toBe(0);
    const runs = JSON.parse(runsRes.stdout);
    expect(Array.isArray(runs)).toBe(true);
    expect(runs.some((r: { runId: string }) => r.runId === state.runId)).toBe(true);

    const openRunRes = runNodeSync([CLI_JS, 'open-run', state.runId!, '--no-browser', '--json']);
    expect(openRunRes.status, openRunRes.stderr).toBe(0);
    expect(JSON.parse(openRunRes.stdout).runId).toBe(state.runId);

    // 直接 import 的 runCli 调用
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await runCli(['runs', '--json']);
    } finally {
      spy.mockRestore();
    }
    expect(process.exitCode ?? 0).toBe(0);

    // build 命令已注册（--help 含全部子命令），且 --help 只执行一次
    const help = runNodeSync([BIN_JS, '--help']);
    expect(help.status).toBe(0);
    for (const cmd of ['open', 'build', 'serve', 'stop', 'runs', 'open-run']) {
      expect(help.stdout).toContain(cmd);
    }
    expect(help.stdout.match(/Usage:/g)?.length).toBe(1);

    // build 子命令已注册且错误路径正确返回非 0：不存在的路径报中文错误、退出码非 0、不弹浏览器
    const beforeBrowser = readBrowserLog().length;
    const missingInput = path.join(os.tmpdir(), `br-nonexistent-build-${process.pid}-${Date.now()}`);
    expect(fs.existsSync(missingInput)).toBe(false);
    const buildRes = runNodeSync([
      CLI_JS,
      'build',
      missingInput,
      '--json',
    ]);
    expect(buildRes.status).not.toBe(0);
    expect(buildRes.stderr).toMatch(/[一-龥]/);
    expect(buildRes.stderr).toContain('错误');
    expect(readBrowserLog().length).toBe(beforeBrowser);
  }, 60000);

  it('10. stop 命令优雅停机，删除 server.json，pid1 退出', async () => {
    const pid1 = state.pid1!;
    expect(isPidAlive(pid1)).toBe(true);
    const res = spawnSync(process.execPath, [BIN_JS, 'stop'], {
      encoding: 'utf8',
      timeout: 20000,
      env: baseEnv(),
    });
    expect(res.status, res.stderr).toBe(0);
    expect(fs.existsSync(paths1.serverJson)).toBe(false);
    await waitFor(() => {
      try {
        process.kill(pid1, 0);
        return false;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ESRCH';
      }
    }, 5000, 'pid1 ESRCH');
    expect(isPidAlive(pid1)).toBe(false);
  }, 40000);
});

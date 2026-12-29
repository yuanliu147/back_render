import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import {
  PRESET_DAY_MODE_SCRIPT,
  binPath,
  ensureFixtures,
  makeIsolatedHome,
  runCliSync,
  serverBaseUrl,
  stopIsolatedHome,
  waitForKlineRendered,
} from './e2eEnv';

const pythonDir = path.resolve('python');

function runPython(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 12_000,
): { status: number | null; stdout: string; stderr: string; ms: number } {
  const t0 = Date.now();
  const r = spawnSync('python3', ['-B', '-c', script, ...args], {
    cwd: process.cwd(),
    env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: r.status,
    stdout: (r.stdout ?? '').trim(),
    stderr: r.stderr ?? '',
    ms: Date.now() - t0,
  };
}

async function assertPageRendersReport(page: Page, url: string): Promise<void> {
  await page.addInitScript(PRESET_DAY_MODE_SCRIPT);
  await page.goto(url);
  await page.waitForSelector('[data-testid="stock-kline-card"]', { timeout: 20_000 });
  await expect(page.locator('.br-title').first()).toContainText('两层策略演示');
  await waitForKlineRendered(page, 'stock-kline-card');
}

test.describe('入口生命周期与隔离（spec #1、#2、#10 前半）', () => {
  const homesToClean = new Set<string>();

  test.beforeAll(async () => {
    ensureFixtures();
    await serverBaseUrl();
  });

  test.afterAll(() => {
    for (const h of homesToClean) stopIsolatedHome(h);
  });

  test('spec #1 入口 A stdin 调用：Python subprocess 5s 内退出、stdout JSON 含 url 且页面可渲染；--no-open 不起服务不开浏览器', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    const lcHome1 = makeIsolatedHome('lc-home-1', 18920);
    const lcHome2 = makeIsolatedHome('lc-home-2', 18960);
    homesToClean.add(lcHome1);
    homesToClean.add(lcHome2);
    const payloadPath = path.join(fx.dir, 'two_layer.json');

    // 1) spec §9.2 #1 原文：Python subprocess.run 直接调 open --stdin-json --json（内层 timeout=5 秒）
    const pyDirect = [
      'import json, subprocess, sys, time',
      'payload = open(sys.argv[1], "r", encoding="utf-8").read()',
      'cmd = [sys.argv[2], sys.argv[3], "open", "--stdin-json", "--json"]',
      't0 = time.monotonic()',
      'p = subprocess.run(cmd, input=payload, text=True, capture_output=True, timeout=5)',
      'dt = time.monotonic() - t0',
      'obj = json.loads(p.stdout)',
      'print(json.dumps({"code": p.returncode, "elapsed": dt, "url": obj.get("url"), "runDir": obj.get("runDir"), "stderr": p.stderr[-400:]}))',
    ].join('\n');

    const direct = runPython(
      pyDirect,
      [payloadPath, process.execPath, binPath],
      { ...process.env, BACK_RENDER_HOME: lcHome1, BACK_RENDER_BROWSER_CMD: 'true' },
      12_000,
    );
    expect(direct.status, `python stderr: ${direct.stderr}`).toBe(0);
    expect(direct.ms).toBeLessThan(8000);
    const dObj = JSON.parse(direct.stdout) as { code: number; elapsed: number; url: string | null };
    expect(dObj.code).toBe(0);
    expect(dObj.elapsed).toBeLessThan(5);
    expect(dObj.url).toBeTruthy();
    expect(dObj.url!).toContain('http://127.0.0.1:');
    await assertPageRendersReport(page, dObj.url!);

    // 2) Python replay_helper 入口（open_backtest_replay），timeout_s=5 传进 helper 内部 subprocess.run
    const pyHelper = [
      'import json, sys, time',
      'sys.path.insert(0, sys.argv[1])',
      'from replay_helper import open_backtest_replay',
      'payload = json.load(open(sys.argv[2], "r", encoding="utf-8"))',
      't0 = time.monotonic()',
      'res = open_backtest_replay(payload, open_browser=True, timeout_s=5)',
      'dt = time.monotonic() - t0',
      'print(json.dumps({"url": res.get("url"), "runDir": res.get("runDir"), "elapsed": dt}))',
    ].join('\n');

    const helper = runPython(
      pyHelper,
      [pythonDir, payloadPath],
      {
        ...process.env,
        BACK_RENDER_HOME: lcHome1,
        BACK_RENDER_BROWSER_CMD: 'true',
        BACK_RENDER_BIN: `${process.execPath} ${binPath}`,
      },
      12_000,
    );
    expect(helper.status, `python stderr: ${helper.stderr}`).toBe(0);
    expect(helper.ms).toBeLessThan(8000);
    const hObj = JSON.parse(helper.stdout) as { url: string; elapsed: number };
    expect(hObj.elapsed).toBeLessThan(5);
    expect(hObj.url).toContain('http://127.0.0.1:');
    await assertPageRendersReport(page, hObj.url);

    // 3) --no-open（open_backtest_replay open_browser=False）在全新 lcHome2 下：不起 daemon、不调浏览器命令
    const markerFile = path.join(lcHome2, 'browser-opened.log');
    const recorderScript = path.join(lcHome2, 'record-browser.sh');
    fs.writeFileSync(recorderScript, `#!/bin/sh\necho "$@" >> "${markerFile}"\n`, 'utf8');
    fs.chmodSync(recorderScript, 0o755);

    const pyNoOpen = [
      'import json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'from replay_helper import open_backtest_replay',
      'payload = json.load(open(sys.argv[2], "r", encoding="utf-8"))',
      'res = open_backtest_replay(payload, open_browser=False, timeout_s=10)',
      'print(json.dumps(res))',
    ].join('\n');
    const noOpen = runPython(
      pyNoOpen,
      [pythonDir, payloadPath],
      {
        ...process.env,
        BACK_RENDER_HOME: lcHome2,
        BACK_RENDER_BROWSER_CMD: recorderScript,
        BACK_RENDER_BIN: `${process.execPath} ${binPath}`,
      },
      15_000,
    );
    expect(noOpen.status, `python stderr: ${noOpen.stderr}`).toBe(0);
    const noObj = JSON.parse(noOpen.stdout) as { url: string | null; runDir: string };
    expect(noObj.url).toBeNull();
    expect(fs.existsSync(path.join(noObj.runDir, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(lcHome2, 'cache', 'server.json'))).toBe(false);
    expect(fs.existsSync(markerFile)).toBe(false);
  });

  test('spec #10（前半）服务复用与热启动 < 3s：Python 再次 open 复用同一 daemon pid 且退出码 0', async () => {
    const fx = ensureFixtures();
    const lcHome1 = path.join(fx.dir, '..', 'lc-home-1');
    const lcHome = path.resolve(lcHome1);
    makeIsolatedHome('lc-home-1', 18920);
    homesToClean.add(lcHome);

    // 若独立运行时本 home 尚无 daemon，先拉起一次作为“已运行服务”基线
    const serverJson = path.join(lcHome, 'cache', 'server.json');
    if (!fs.existsSync(serverJson)) {
      runCliSync(['open', fx.runs.twoLayer.runDir, '--no-browser', '--json'], {
        BACK_RENDER_HOME: lcHome,
        BACK_RENDER_BROWSER_CMD: 'true',
      });
    }
    const pidBefore = (JSON.parse(fs.readFileSync(serverJson, 'utf8')) as { pid: number }).pid;

    const payloadPath = path.join(fx.dir, 'two_layer.json');
    const pyWarm = [
      'import json, sys, time',
      'sys.path.insert(0, sys.argv[1])',
      'from replay_helper import open_backtest_replay',
      'payload = json.load(open(sys.argv[2], "r", encoding="utf-8"))',
      't0 = time.monotonic()',
      'res = open_backtest_replay(payload, open_browser=True, timeout_s=10)',
      'dt = time.monotonic() - t0',
      'print(json.dumps({"url": res.get("url"), "elapsed": dt}))',
    ].join('\n');

    const warm = runPython(
      pyWarm,
      [pythonDir, payloadPath],
      {
        ...process.env,
        BACK_RENDER_HOME: lcHome,
        BACK_RENDER_BROWSER_CMD: 'true',
        BACK_RENDER_BIN: `${process.execPath} ${binPath}`,
      },
      12_000,
    );
    console.log(`[spec #10a] lcHome1 热启动耗时: ${warm.ms}ms`);
    expect(warm.status, `python stderr: ${warm.stderr}`).toBe(0);
    const wObj = JSON.parse(warm.stdout) as { url: string; elapsed: number };
    expect(wObj.elapsed).toBeLessThan(3);
    expect(wObj.url).toContain('http://127.0.0.1:');

    const pidAfter = (JSON.parse(fs.readFileSync(serverJson, 'utf8')) as { pid: number }).pid;
    expect(pidAfter).toBe(pidBefore);

    // 按 brief 测完用对应 env 调 stop 清理 lcHome1 独立 daemon
    runCliSync(['stop'], { BACK_RENDER_HOME: lcHome, BACK_RENDER_BROWSER_CMD: 'true' });
    expect(fs.existsSync(serverJson)).toBe(false);
  });

  test('spec #2 入口 B CSV 调用：生成标准目录，positions 稀疏文件非空、000001 补零完整、未平仓交易推导持仓到最后一天', () => {
    const fx = ensureFixtures();
    const csvHome = makeIsolatedHome('lc-home-csv', 18980);
    homesToClean.add(csvHome);
    const navCsv = path.join(fx.dir, 'stock_only_nav.csv');
    const tradesCsv = path.join(fx.dir, 'stock_only_trades.csv');

    const out = runCliSync(
      ['open', '--nav', navCsv, '--trades', tradesCsv, '--no-open', '--json'],
      { BACK_RENDER_HOME: csvHome, BACK_RENDER_BROWSER_CMD: 'true' },
    );
    const res = JSON.parse(out.trim()) as { runId: string; runDir: string; url: string | null };
    expect(res.url).toBeNull();
    expect(fs.existsSync(path.join(csvHome, 'cache', 'server.json'))).toBe(false);

    const manifest = JSON.parse(fs.readFileSync(path.join(res.runDir, 'manifest.json'), 'utf8')) as {
      defaultPlan: string;
      plans: { id: string; fileKey: string }[];
      layers: { stock: boolean; sector: boolean };
    };
    const plan = manifest.plans.find((p) => p.id === manifest.defaultPlan) ?? manifest.plans[0];
    const fk = plan.fileKey;

    const positions = JSON.parse(
      fs.readFileSync(path.join(res.runDir, 'positions', `${fk}.json`), 'utf8'),
    ) as { date: string; items: { type: string; code: string }[] }[];
    const trades = JSON.parse(
      fs.readFileSync(path.join(res.runDir, 'trades', `${fk}.json`), 'utf8'),
    ) as { type: string; code: string; buyDate: string; sellDate: string | null; sellPrice: number | null }[];
    const daily = JSON.parse(
      fs.readFileSync(path.join(res.runDir, 'daily', `${fk}.json`), 'utf8'),
    ) as { date: string }[];

    expect(positions.length).toBeGreaterThan(0);
    const allCodes = positions.flatMap((s) => s.items.map((it) => it.code));
    expect(allCodes).toContain('000001');
    expect(allCodes).not.toContain('1');
    for (const c of allCodes) {
      expect(c).toMatch(/^\d{6}$/);
    }

    // 未平仓（sellDate 为 null）的 000001 交易
    const openTrades = trades.filter((t) => t.code === '000001' && t.sellDate === null);
    expect(openTrades.length).toBeGreaterThan(0);
    for (const t of openTrades) expect(t.sellPrice).toBeNull();

    const lastDay = daily[daily.length - 1].date;
    const lastSnap = [...positions].reverse().find((s) => s.date <= lastDay);
    expect(lastSnap, `应有 <= ${lastDay} 的持仓快照`).toBeTruthy();
    for (const t of openTrades) {
      expect(t.buyDate <= lastDay).toBe(true);
      expect(
        lastSnap!.items.some((it) => it.code === t.code && it.type === 'stock'),
        `${t.code} 应持有到最后一天 ${lastDay}`,
      ).toBe(true);
    }
  });
});

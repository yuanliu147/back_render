import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';

export const E2E_HOME = process.env.E2E_TMP_HOME || process.env.BACK_RENDER_HOME || '';
export const binPath = path.resolve('bin/back-render.mjs');
export const pythonBin = 'python3';

export const CHROME_PATH =
  process.env.BACK_RENDER_CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export type RunKey = 'twoLayer' | 'blindCut' | 'stockOnly' | 'sectorOnly' | 'navOnly';

export interface FixtureRun {
  runDir: string;
  runId: string;
}

export interface FixturesBundle {
  dir: string;
  runs: Record<RunKey, FixtureRun>;
  meta: Record<string, any>;
}

let fixturesCache: FixturesBundle | null = null;

export function runCliSync(
  args: string[],
  envOverride?: NodeJS.ProcessEnv,
  timeoutMs = 60_000,
): string {
  return execFileSync(process.execPath, [binPath, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ...envOverride },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function ensureFixtures(): FixturesBundle {
  if (fixturesCache) return fixturesCache;

  const dir = path.join(E2E_HOME, 'fixtures');
  const doneFile = path.join(dir, '.done');
  const fixedIds: Record<RunKey, string> = {
    twoLayer: 'e2e-two-layer',
    blindCut: 'e2e-blind-cut',
    stockOnly: 'e2e-stock-only',
    sectorOnly: 'e2e-sector-only',
    navOnly: 'e2e-nav-only',
  };

  if (fs.existsSync(doneFile)) {
    try {
      const cached = readJson(doneFile) as { runs: Record<RunKey, FixtureRun> };
      const allOk = (Object.keys(fixedIds) as RunKey[]).every(
        (k) =>
          cached.runs?.[k]?.runId === fixedIds[k] &&
          fs.existsSync(path.join(cached.runs[k].runDir, 'manifest.json')),
      );
      if (allOk && fs.existsSync(path.join(dir, 'fixtures_meta.json'))) {
        fixturesCache = { dir, runs: cached.runs, meta: readJson(path.join(dir, 'fixtures_meta.json')) };
        return fixturesCache;
      }
    } catch {
      // 缓存损坏则重新生成
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  execFileSync(pythonBin, ['-B', path.resolve('examples/generate_fixtures.py'), '--out', dir], {
    cwd: process.cwd(),
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    stdio: 'pipe',
    timeout: 60_000,
  });

  const envBase: NodeJS.ProcessEnv = {
    ...process.env,
    BACK_RENDER_HOME: E2E_HOME,
    BACK_RENDER_BROWSER_CMD: 'true',
  };
  const twoJson = path.join(dir, 'two_layer.json');
  const sectorJson = path.join(dir, 'sector_only.json');
  const stockNav = path.join(dir, 'stock_only_nav.csv');
  const stockTrades = path.join(dir, 'stock_only_trades.csv');
  const navOnlyCsv = path.join(dir, 'nav_only.csv');

  const mk = (key: RunKey, args: string[]): FixtureRun => {
    const runId = fixedIds[key];
    const out = runCliSync(['open', ...args, '--no-open', '--json', '--run-id', runId], envBase);
    const parsed = JSON.parse(out.trim()) as { runDir: string; runId: string };
    const runDir = parsed.runDir || path.join(E2E_HOME, 'runs', runId);
    if (!fs.existsSync(path.join(runDir, 'manifest.json'))) {
      throw new Error(`夹具 run 生成失败（缺少 manifest.json）: ${key} -> ${runDir}`);
    }
    return { runDir: path.resolve(runDir), runId };
  };

  const runs: Record<RunKey, FixtureRun> = {
    twoLayer: mk('twoLayer', [twoJson]),
    blindCut: mk('blindCut', [twoJson, '--data-end-date', '2022-12-30']),
    stockOnly: mk('stockOnly', ['--nav', stockNav, '--trades', stockTrades]),
    sectorOnly: mk('sectorOnly', [sectorJson]),
    navOnly: mk('navOnly', ['--nav', navOnlyCsv]),
  };

  const meta = readJson(path.join(dir, 'fixtures_meta.json')) as Record<string, any>;
  fs.writeFileSync(doneFile, JSON.stringify({ runs }), 'utf8');
  fixturesCache = { dir, runs, meta };
  return fixturesCache;
}

async function isHealthy(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function serverBaseUrl(envOverride?: NodeJS.ProcessEnv): Promise<string> {
  const fx = ensureFixtures();
  const home = envOverride?.BACK_RENDER_HOME || E2E_HOME;
  const out = runCliSync(
    ['open', fx.runs.twoLayer.runDir, '--no-browser', '--json'],
    { BACK_RENDER_HOME: home, BACK_RENDER_BROWSER_CMD: 'true', ...envOverride },
  );
  let origin = '';
  try {
    const parsed = JSON.parse(out.trim()) as { url?: string | null };
    if (parsed.url) origin = new URL(parsed.url).origin;
  } catch {
    // 兜底读取 server.json
  }
  if (!origin) {
    const srv = readJson(path.join(home, 'cache', 'server.json')) as { port: number };
    origin = `http://127.0.0.1:${srv.port}`;
  }
  if (!origin.startsWith('http://127.0.0.1:')) {
    throw new Error(`隔离服务返回了非预期地址: ${origin}`);
  }
  for (let i = 0; i < 30; i++) {
    if (await isHealthy(origin)) return origin;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`隔离服务健康检查未通过: ${origin}`);
}

export const PRESET_DAY_MODE_SCRIPT =
  "try { if (!window.localStorage.getItem('br:viewMode:v1')) window.localStorage.setItem('br:viewMode:v1', 'date'); } catch {}";

export async function openReportPage(
  page: Page,
  runId: string,
  opts?: { viewMode?: 'batch' | 'date' },
): Promise<void> {
  const mode = opts?.viewMode ?? 'date';
  const base = await serverBaseUrl();
  if (mode === 'batch') {
    await page.addInitScript("try { window.localStorage.setItem('br:viewMode:v1', 'batch'); } catch {}");
    await page.goto(`${base}/?run=${encodeURIComponent(runId)}`);
    await page.getByTestId('batch-summary-bar').waitFor({ state: 'visible', timeout: 20_000 });
    await page
      .locator('[data-testid="batch-timeline-panel"], [data-testid="batch-timeline-compact"]')
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 });
    return;
  }
  await page.addInitScript(PRESET_DAY_MODE_SCRIPT);
  await page.goto(`${base}/?run=${encodeURIComponent(runId)}`);
  await page.waitForSelector(
    '[data-testid="stock-kline-card"], [data-testid="board-kline-card"], [data-testid="ref-index-kline-card"]',
    { timeout: 20_000 },
  );
  await expect
    .poll(async () => ((await page.getByTestId('timeline-date').textContent()) ?? '').trim(), {
      timeout: 20_000,
    })
    .toMatch(/^\d{4}-\d{2}-\d{2}$/);
}

export async function waitForKlineRendered(page: Page, testId: string): Promise<void> {
  const card = page.getByTestId(testId).first();
  await expect(card).toBeVisible();
  await card.locator('svg.kline-main-svg').waitFor({ state: 'visible', timeout: 20_000 });
  await expect
    .poll(async () => card.locator('rect.candle-up, rect.candle-down').count(), { timeout: 20_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(
      async () =>
        card.locator('svg.kline-main-svg').evaluate((el) => {
          const svg = el as SVGSVGElement;
          return Math.abs(svg.clientWidth - svg.viewBox.baseVal.width);
        }),
      { timeout: 10_000 },
    )
    .toBeLessThan(2);
}

/** 在展开态时间轴输入 YYYY-MM-DD 并回车跳转 */
export async function jumpToDate(page: Page, date: string): Promise<void> {
  const input = page.getByTestId('input-jump-date');
  await input.fill(date);
  await input.press('Enter');
}

export function makeIsolatedHome(name: string, serverPort: number): string {
  const home = path.join(E2E_HOME, name);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ serverPort }), 'utf8');
  return home;
}

export function stopIsolatedHome(home: string): void {
  try {
    runCliSync(['stop'], { BACK_RENDER_HOME: home, BACK_RENDER_BROWSER_CMD: 'true' }, 20_000);
  } catch {
    // 幂等忽略
  }
}

/** Playwright 1.66 客户端未暴露 clock.uninstall()，调用注入端 controller.uninstall() 恢复原生计时器 */
export async function uninstallClock(page: Page): Promise<void> {
  try {
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        __pwClock?: { controller?: { uninstall?: () => void } };
      };
      w.__pwClock?.controller?.uninstall?.();
    });
  } catch {
    // 页面已导航时无需恢复
  }
}

/** 取消时间轴「遮罩未来走势」勾选 / 重新勾选，并校验真实 checked 状态 */
export async function setMaskFuture(page: Page, on: boolean): Promise<void> {
  const label = page.locator('label.ant-checkbox-wrapper', { hasText: '遮罩未来走势' }).first();
  const input = label.locator('input.ant-checkbox-input');
  await expect(label).toBeVisible();
  if ((await input.isChecked()) !== on) {
    await label.click();
  }
  if (on) {
    await expect(input).toBeChecked();
  } else {
    await expect(input).not.toBeChecked();
  }
}

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  DataSourcesMap,
  KBar,
  KlineKind,
  KlinePayload,
  Manifest,
} from '../shared/types';
import { resolvePaths, resolveDistFile, type ResolvedPaths } from '../shared/paths';
import { addDays, alignSeriesByDate, isBoardCode, normalizeCode6 } from '../shared/dateCode';
import { openDrivers } from '../datasources/factory';
import { collectStockNames, loadKlinePayload } from '../datasources/kline';
import { ensureMarketComplete } from '../market/service';
import { readPlanDataFile } from './runStore';

export interface OfflineBuildOptions {
  outDir?: string;
  positionsOnly?: boolean;
  maxOfflineStocks?: number;
  includeCodes?: string[];
  dataSources?: DataSourcesMap;
  paths?: ResolvedPaths;
}

type PlanDataKind = 'daily' | 'positions' | 'candidates' | 'events' | 'trades';
type SevenTuple = (number | null)[];

const PLAN_DATA_KINDS: readonly PlanDataKind[] = ['daily', 'positions', 'candidates', 'events', 'trades'];
const OFFLINE_SITE_META = '<meta name="back-render-site" content="1">';
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function assertSafeSegment(value: string, label: string): string {
  if (typeof value !== 'string' || !value || !SAFE_SEGMENT_RE.test(value) || value.includes('..')) {
    throw new Error(`非法的${label}（须匹配 ^[A-Za-z0-9_.-]+$ 且不含 ".."）: ${String(value)}`);
  }
  return value;
}

function round4(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  return Math.round(n * 10000) / 10000;
}

function classifyItem(it: unknown): { stock?: string; board?: string } {
  if (!it || typeof it !== 'object') return {};
  const rawCode = (it as { code?: unknown }).code;
  if (rawCode == null) return {};
  const rawStr = String(rawCode).trim();
  if (!rawStr) return {};
  const c6 = normalizeCode6(rawStr);
  const code = /^\d+$/.test(rawStr) ? c6 : rawStr;
  const rawType = (it as { type?: unknown }).type;
  const t = typeof rawType === 'string' ? rawType.trim() : '';
  if (t === 'board') return { board: code };
  if (t === 'stock') return { stock: code };
  if (isBoardCode(code)) return { board: code };
  return { stock: code };
}

function parseIncludeCodes(raw: unknown): string[] {
  if (raw == null) return [];
  const out: string[] = [];
  const pushOne = (v: unknown) => {
    if (v == null) return;
    for (const part of String(v).split(',')) {
      const s = part.trim();
      if (s) out.push(normalizeCode6(s));
    }
  };
  if (Array.isArray(raw)) {
    for (const v of raw) pushOne(v);
  } else {
    pushOne(raw);
  }
  return out.filter(Boolean);
}

interface CollectedTargets {
  stockCodes: string[];
  boardCodes: string[];
  indexCodes: string[];
  truncationNote?: string;
}

function collectTargetCodes(
  manifest: Manifest,
  planRows: Map<string, Record<PlanDataKind, unknown[]>>,
  opts: OfflineBuildOptions,
): CollectedTargets {
  const positionsOnly = opts.positionsOnly === true;
  const heldStocks = new Set<string>();
  const heldBoards = new Set<string>();
  const allBoards = new Set<string>();
  const candStockFreq = new Map<string, number>();

  for (const c of manifest.sectorScores?.codes ?? []) {
    const code = String(c).trim();
    if (code) allBoards.add(code);
  }

  for (const rowsByKind of planRows.values()) {
    // 持仓快照是稀疏 [{ date, items }]：标的代码必须从每个快照的 items 数组里取
    for (const snap of rowsByKind.positions) {
      const items = (snap as { items?: unknown })?.items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const c = classifyItem(item);
        if (c.stock) heldStocks.add(c.stock);
        if (c.board) {
          heldBoards.add(c.board);
          allBoards.add(c.board);
        }
      }
    }

    for (const t of rowsByKind.trades) {
      const c = classifyItem(t);
      if (c.stock) heldStocks.add(c.stock);
      if (c.board) {
        heldBoards.add(c.board);
        allBoards.add(c.board);
      }
    }

    for (const snap of rowsByKind.candidates) {
      const items = (snap as { items?: unknown })?.items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const c = classifyItem(item);
        if (c.board) allBoards.add(c.board);
        if (c.stock && !positionsOnly) {
          candStockFreq.set(c.stock, (candStockFreq.get(c.stock) ?? 0) + 1);
        }
      }
    }

    for (const ev of rowsByKind.events) {
      const c = classifyItem(ev);
      if (c.board) allBoards.add(c.board);
      if (c.stock && !positionsOnly) {
        candStockFreq.set(c.stock, (candStockFreq.get(c.stock) ?? 0) + 1);
      }
    }
  }

  const stockSet = new Set<string>();
  let truncationNote: string | undefined;
  if (positionsOnly) {
    for (const c of heldStocks) stockSet.add(c);
  } else {
    const maxN =
      typeof opts.maxOfflineStocks === 'number' &&
      Number.isInteger(opts.maxOfflineStocks) &&
      opts.maxOfflineStocks > 0
        ? opts.maxOfflineStocks
        : 1500;

    const base = Array.from(heldStocks).sort();
    for (const c of base) stockSet.add(c);

    const extraCands = Array.from(candStockFreq.keys())
      .filter((c) => !heldStocks.has(c))
      .sort((a, b) => {
        const diff = (candStockFreq.get(b) ?? 0) - (candStockFreq.get(a) ?? 0);
        return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
      });

    for (const c of extraCands) {
      if (stockSet.size >= maxN) break;
      stockSet.add(c);
    }

    const dropped = extraCands.length - (stockSet.size - base.length);
    if (dropped > 0) {
      truncationNote = `离线导出达到个股上限 maxOfflineStocks=${maxN}，已截断 ${dropped} 只低频候选股（全部 ${base.length} 只持仓/成交个股均保留）`;
      console.error('[back-render] ' + truncationNote);
    }
  }

  for (const c of parseIncludeCodes(opts.includeCodes)) stockSet.add(c);

  return {
    stockCodes: Array.from(stockSet).sort(),
    boardCodes: Array.from(positionsOnly ? heldBoards : allBoards).sort(),
    indexCodes: ['sh.000001', 'sh.000300'],
    ...(truncationNote ? { truncationNote } : {}),
  };
}

function buildCompactRows(bars: KBar[], datesAxis: string[]): (SevenTuple | null)[] {
  const byDate = new Map<string, KBar>();
  for (const b of bars) {
    if (b && typeof b.date === 'string') byDate.set(b.date, b);
  }
  return datesAxis.map((d) => {
    const b = byDate.get(d);
    if (!b) return null;
    return [
      round4(b.open),
      round4(b.high),
      round4(b.low),
      round4(b.close),
      round4(b.volume),
      round4(b.amount),
      round4(b.preclose),
    ];
  });
}

function isBusySqliteError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(msg);
}

/** 只读 SQLite 在其它进程短暂持有 WAL 写锁时默认 busy_timeout=0 会立即报 locked，此处做有限次退避重试 */
async function withBusyRetry<T>(fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (attempt >= maxAttempts || !isBusySqliteError(err)) throw err;
      await new Promise<void>((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}

function collectCoveredKlineDates(runDir: string, dataEndDate: string, into: Set<string>): void {
  const klineDir = path.join(runDir, 'klines');
  let files: string[] = [];
  try {
    if (!fs.statSync(klineDir).isDirectory()) return;
    files = fs.readdirSync(klineDir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return;
  }
  for (const f of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(klineDir, f), 'utf8')) as { bars?: KBar[] };
      if (!Array.isArray(parsed?.bars)) continue;
      for (const b of parsed.bars) {
        if (b && typeof b.date === 'string' && b.date <= dataEndDate) into.add(b.date);
      }
    } catch (err) {
      console.error(`[back-render] warning: 读取自带覆盖 K 线文件失败 ${f}: ${(err as Error).message}`);
    }
  }
}

function isOfflineSiteDir(dir: string): boolean {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    const indexFile = path.join(dir, 'index.html');
    if (!fs.existsSync(indexFile)) return false;
    return fs.readFileSync(indexFile, 'utf8').includes(OFFLINE_SITE_META);
  } catch {
    return false;
  }
}

function assembleOfflineIndexHtml(shellHtml: string): string {
  if (shellHtml.includes('type="module"') || shellHtml.includes("type='module'")) {
    throw new Error('dist/web/index.html 含 type="module"（未经自包含内联构建），请先运行 pnpm build');
  }
  const inject =
    OFFLINE_SITE_META +
    '<script>window.__BACK_RENDER_MODE__ = "static";</script>' +
    '<script src="./data/meta.js"></script>' +
    '<script src="./data/kline_dates.js"></script>';
  // 紧跟 <head> 起始标签插入：4 个注入标签必定在 <head> 内且先于任何内联 bundle <script> 执行
  if (/<head\b[^>]*>/i.test(shellHtml)) {
    return shellHtml.replace(/<head\b[^>]*>/i, (m) => `${m}${inject}`);
  }
  if (/<html\b[^>]*>/i.test(shellHtml)) {
    return shellHtml.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${inject}</head>`);
  }
  return `<head>${inject}</head>${shellHtml}`;
}

function readValidRunManifest(runDir: string): Manifest {
  const manifestFile = path.join(runDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    throw new Error(`离线导出失败：目录缺少 manifest.json（不是标准回测目录）: ${runDir}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (err) {
    throw new Error(`离线导出失败：manifest.json 不是合法 JSON（${runDir}）: ${(err as Error).message}`);
  }
  const m = parsed as Partial<Manifest> | null;
  if (!m || typeof m !== 'object' || m.generator !== 'back-render' || m.schemaVersion !== 1) {
    throw new Error(`离线导出失败：manifest.json 的 generator/schemaVersion 不是 back-render/1: ${runDir}`);
  }
  if (typeof m.dataEndDate !== 'string' || !m.dataEndDate || typeof m.startDate !== 'string' || !m.startDate) {
    throw new Error(`离线导出失败：manifest.json 缺少有效的 startDate/dataEndDate: ${runDir}`);
  }
  if (!Array.isArray(m.plans)) {
    throw new Error(`离线导出失败：manifest.json 缺少 plans 数组: ${runDir}`);
  }
  return m as Manifest;
}

/**
 * 生成可 zip 分享的离线静态站点目录（自包含内联 IIFE HTML + 自初始化 data/*.js，无 assets 依赖）。
 * 目标目录覆盖红线：仅当目标不存在，或为含 <meta name="back-render-site" content="1"> 的 index.html 目录时允许原子替换。
 */
export async function buildOfflineSite(
  runDir: string,
  opts: OfflineBuildOptions = {},
): Promise<{ siteDir: string; indexHtmlPath: string; exportedStocks: number }> {
  const absRunDir = path.resolve(runDir);
  const manifest = readValidRunManifest(absRunDir);
  const dataEndDate = manifest.dataEndDate;
  const paths = opts.paths ?? resolvePaths();
  const positionsOnly = opts.positionsOnly === true;

  const absOutDir = opts.outDir ? path.resolve(opts.outDir) : path.resolve(absRunDir + '-offline');
  if (absOutDir === absRunDir || absRunDir.startsWith(absOutDir + path.sep)) {
    throw new Error(`输出目录不能与 run 目录相同或是其父目录（避免覆盖源目录）: ${absOutDir}`);
  }
  if (fs.existsSync(absOutDir) && !isOfflineSiteDir(absOutDir)) {
    throw new Error(
      `拒绝覆盖非离线站点目录（目录已存在，但缺少含 back-render-site 标记的 index.html）: ${absOutDir}`,
    );
  }

  // 提前校验 fileKey 合法性（所有写盘文件名拼接前阻断路径穿越）
  for (const p of manifest.plans) {
    assertSafeSegment(p.fileKey, `方案 ${p.id} 的 fileKey`);
  }

  const shellHtml = fs.readFileSync(resolveDistFile('web/index.html'), 'utf8');
  const outIndexHtml = assembleOfflineIndexHtml(shellHtml);

  const parent = path.dirname(absOutDir);
  const base = path.basename(absOutDir);
  fs.mkdirSync(parent, { recursive: true });
  const rand = randomBytes(6).toString('hex');
  const tmpDir = path.join(parent, `.tmp-${base}-${rand}`);
  const bakDir = path.join(parent, `.bak-${base}-${rand}`);

  let backedUp = false;
  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });

    // 第一阶段：在驱动开启期间完成全部数据读取与内存组装，finally 确保关闭驱动
    const files = new Map<string, string>();
    const drivers = await openDrivers(manifest, paths, opts.dataSources);
    let klineFilesCount = 0;
    try {
      const planRows = new Map<string, Record<PlanDataKind, unknown[]>>();
      for (const p of manifest.plans) {
        const entry = {} as Record<PlanDataKind, unknown[]>;
        for (const kind of PLAN_DATA_KINDS) {
          entry[kind] = (await readPlanDataFile(absRunDir, manifest, kind, p.id)) ?? [];
        }
        planRows.set(p.id, entry);
      }

      const nameLists: unknown[][] = [];
      for (const entry of planRows.values()) {
        for (const kind of ['trades', 'positions', 'candidates', 'events'] as PlanDataKind[]) {
          if (Array.isArray(entry[kind])) nameLists.push(entry[kind]);
        }
      }
      const stockNames = collectStockNames(nameLists);

      const targets = collectTargetCodes(manifest, planRows, opts);

      // 全局交易日轴 datesAxis：沪深300 交易日 + 覆盖 K 线额外日期；为空时用已加载标的 K 线日期并集兜底
      const axisStart = addDays(manifest.startDate, -320);
      const axisSet = new Set<string>();
      try {
        const idxBars = await withBusyRetry(() =>
          drivers.indices.getIndexKline('sh.000300', axisStart, dataEndDate, dataEndDate),
        );
        for (const b of idxBars ?? []) {
          if (b && typeof b.date === 'string' && b.date <= dataEndDate) axisSet.add(b.date);
        }
      } catch (err) {
        console.error(`[back-render] warning: 离线交易日历读取沪深300指数失败，尝试使用 K 线日期兜底: ${(err as Error).message}`);
      }
      collectCoveredKlineDates(absRunDir, dataEndDate, axisSet);

      const targetTriples: { kind: KlineKind; code: string }[] = [
        ...targets.stockCodes.map((code) => ({ kind: 'stock' as const, code })),
        ...targets.boardCodes.map((code) => ({ kind: 'board' as const, code })),
        ...targets.indexCodes.map((code) => ({ kind: 'index' as const, code })),
      ];

      const loadedKlines: { kind: KlineKind; code: string; kd: KlinePayload }[] = [];
      const loadedDateSet = new Set<string>();
      for (const t of targetTriples) {
        assertSafeSegment(t.code, '标的代码');
        const kd = await withBusyRetry(() =>
          loadKlinePayload(t.kind, t.code, { manifest, runDir: absRunDir, drivers, stockNames }),
        );
        if ('missing' in kd) {
          console.error(`[back-render] warning: 离线导出跳过缺失行情的标的 ${t.kind}:${t.code}（${kd.reason}）`);
          continue;
        }
        loadedKlines.push({ kind: t.kind, code: t.code, kd });
        for (const d of kd.dates) if (d <= dataEndDate) loadedDateSet.add(d);
      }

      if (axisSet.size === 0) {
        for (const d of loadedDateSet) axisSet.add(d);
      }
      const datesAxis = Array.from(axisSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (datesAxis.length === 0) {
        throw new Error('离线导出失败：无法生成全局交易日轴（指数交易日与标的 K 线日期均为空）');
      }

      const klineIndex: NonNullable<Manifest['klineIndex']> = {};
      for (const { kind, code, kd } of loadedKlines) {
        const rows = buildCompactRows(kd.bars, datesAxis);
        const name = kd.name || code;
        const payload: Record<string, unknown> = { kind, code, name, rows };
        if (kd.extra) {
          payload.extra = {
            score: alignSeriesByDate(datesAxis, kd.dates, kd.extra.score ?? []),
            rank: alignSeriesByDate(datesAxis, kd.dates, kd.extra.rank ?? []),
          };
        }
        const rel = `data/kline/${kind}_${code}.js`;
        files.set(
          rel,
          `window.__BR_KLINES__ = window.__BR_KLINES__ || {};\n` +
            `window.__BR_KLINES__[${JSON.stringify(`${kind}_${code}`)}] = ${safeJson(payload)};\n`,
        );
        klineIndex[`${kind}:${code}`] = {
          name,
          startDate: kd.dates[0] ?? '',
          endDate: kd.dates[kd.dates.length - 1] ?? dataEndDate,
          file: rel,
        };
        klineFilesCount++;
      }

      // 各方案 5 类数据文件（空也写 []）与完整 market 文件
      for (const p of manifest.plans) {
        const rowsByKind = planRows.get(p.id)!;
        for (const kind of PLAN_DATA_KINDS) {
          const rows = Array.isArray(rowsByKind[kind]) ? rowsByKind[kind] : [];
          files.set(
            `data/${kind}_${p.fileKey}.js`,
            `window.__BR_DATA__ = window.__BR_DATA__ || {};\n` +
              `window.__BR_DATA__[${JSON.stringify(`${kind}:${p.fileKey}`)}] = ${safeJson(rows)};\n`,
          );
        }

        const dailyRows = rowsByKind.daily as { date?: unknown }[];
        const dailyDates = Array.from(
          new Set(
            (Array.isArray(dailyRows) ? dailyRows : [])
              .map((r) => (r && typeof r.date === 'string' ? r.date : ''))
              .filter((d) => d !== '' && d <= dataEndDate),
          ),
        ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

        const marketPayload = await withBusyRetry(() =>
          ensureMarketComplete(
            drivers,
            paths,
            p.id,
            dailyDates,
            dataEndDate,
            (doneDays, totalDays) => {
              if (doneDays === totalDays || doneDays % 200 === 0) {
                console.error(`[back-render] 离线市场数据预热 ${p.label || p.id}: ${doneDays}/${totalDays}`);
              }
            },
          ),
        );
        files.set(
          `data/market_${p.fileKey}.js`,
          `window.__BR_DATA__ = window.__BR_DATA__ || {};\n` +
            `window.__BR_DATA__[${JSON.stringify('market:' + p.id)}] = ${safeJson(marketPayload)};\n`,
        );
      }

      const manifestOut: Manifest = { ...manifest };
      if (targets.truncationNote) {
        manifestOut.notes = [...(manifest.notes ?? []), targets.truncationNote];
      }
      manifestOut.klineIndex = klineIndex;

      files.set('data/meta.js', `window.__BR_META__ = ${safeJson(manifestOut)};\n`);
      files.set('data/kline_dates.js', `window.__BR_KLINE_DATES__ = ${safeJson(datesAxis)};\n`);
    } finally {
      drivers.closeAll();
    }

    // 第二阶段：驱动已关闭，把完整内容写入同级临时目录（只写 index.html 与 data/，不复制 assets/）
    files.set('index.html', outIndexHtml);
    for (const [rel, content] of files.entries()) {
      const absFile = path.resolve(tmpDir, rel);
      if (!absFile.startsWith(tmpDir + path.sep)) {
        throw new Error(`非法的离线文件相对路径（越界）: ${rel}`);
      }
      await fs.promises.mkdir(path.dirname(absFile), { recursive: true });
      await fs.promises.writeFile(absFile, content, 'utf8');
    }

    if (!fs.existsSync(path.join(tmpDir, 'index.html'))) {
      throw new Error(`临时离线目录写入不完整，缺少 index.html: ${tmpDir}`);
    }

    // 原子交换：旧目录 rename 备份 -> 临时目录 rename 目标 -> 删备份（异常回滚）
    if (fs.existsSync(absOutDir)) {
      await fs.promises.rename(absOutDir, bakDir);
      backedUp = true;
    }
    await fs.promises.rename(tmpDir, absOutDir);
    if (backedUp) {
      await fs.promises.rm(bakDir, { recursive: true, force: true });
      backedUp = false;
    }

    return {
      siteDir: absOutDir,
      indexHtmlPath: path.join(absOutDir, 'index.html'),
      exportedStocks: klineFilesCount,
    };
  } catch (err) {
    if (backedUp && !fs.existsSync(absOutDir)) {
      try {
        await fs.promises.rename(bakDir, absOutDir);
        backedUp = false;
      } catch {
        // 回滚失败保留备份目录以便人工恢复
      }
    }
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

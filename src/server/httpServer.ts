import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { ResolvedPaths } from '../shared/paths';
import { resolveDistFile } from '../shared/paths';
import type { KlineKind, Manifest } from '../shared/types';
import { addDays, indexAtOrBefore, normalizeDate } from '../shared/dateCode';
import { closeAllDrivers, openDrivers } from '../datasources/factory.js';
import type { ResolvedDrivers } from '../datasources/types.js';
import { collectStockNames, loadKlinePayload } from '../datasources/kline.js';
import { getMarketPayload } from '../market/service.js';
import {
  listRuns,
  readPlanDataFile,
  readValidManifest,
  readRunsIndex,
  resolveRunDir,
  type PlanDataKind,
} from './runStore.js';

const PLAN_KINDS = new Set<PlanDataKind>(['daily', 'positions', 'candidates', 'events', 'trades']);
const KLINE_KINDS = new Set<KlineKind>(['stock', 'index', 'board']);

function defaultWebRoot(): string {
  try {
    return path.join(path.dirname(resolveDistFile('cli.js')), 'web');
  } catch {
    return path.resolve('dist', 'web');
  }
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function safeDecode(seg: string): string | null {
  try {
    return decodeURIComponent(seg);
  } catch {
    return null;
  }
}

function contentTypeFor(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

function sendFile(res: http.ServerResponse, file: string, mime: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': mime });
    res.end(buf);
    return true;
  } catch {
    return false;
  }
}

export async function createBackRenderServer(opts: {
  paths: ResolvedPaths;
  token: string;
  webRoot?: string;
}): Promise<{
  server: http.Server;
  closeDrivers: () => Promise<void>;
  shutdown: () => void;
}> {
  const webRoot = path.resolve(opts.webRoot ?? defaultWebRoot());
  const runInfoCache = new Map<string, { runDir: string; manifest: Manifest }>();
  const stockNamesCache = new Map<string, Record<string, string>>();
  const driversCache = new Map<string, ResolvedDrivers>();
  const driverRefreshChains = new Map<string, Promise<void>>();
  const retiredDrivers = new Set<ResolvedDrivers>();
  let closeDriversPromise: Promise<void> | null = null;
  let shutdownStarted = false;

  const closeDrivers = (): Promise<void> => {
    if (closeDriversPromise) return closeDriversPromise;
    closeDriversPromise = (async () => {
      await Promise.allSettled(Array.from(driverRefreshChains.values()));
      const active = Array.from(driversCache.values());
      driversCache.clear();
      for (const d of [...active, ...retiredDrivers]) {
        try {
          d.closeAll();
        } catch {
          // 幂等忽略
        }
      }
      retiredDrivers.clear();
      closeAllDrivers();
    })();
    return closeDriversPromise;
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    });
  });

  function shutdown(): void {
    if (shutdownStarted) return;
    shutdownStarted = true;
    const timer = setTimeout(() => process.exit(0), 2000);
    timer.unref();
    void (async () => {
      try {
        await closeDrivers();
      } catch {
        // 忽略关闭驱动异常
      }
      try {
        const info = JSON.parse(fs.readFileSync(opts.paths.serverJson, 'utf8'));
        if (info && info.pid === process.pid) {
          fs.unlinkSync(opts.paths.serverJson);
        }
      } catch {
        // 不存在或非本进程记录则忽略
      }
      try {
        server.close(() => process.exit(0));
        server.closeAllConnections?.();
      } catch {
        process.exit(0);
      }
    })();
  }

  async function getRunInfo(runId: string): Promise<{ runDir: string; manifest: Manifest } | null> {
    const hit = runInfoCache.get(runId);
    if (hit) return hit;
    const runDir = resolveRunDir(runId, opts.paths);
    if (!runDir) return null;
    const manifest = readValidManifest(runDir);
    if (!manifest) return null;
    const info = { runDir, manifest };
    runInfoCache.set(runId, info);
    return info;
  }

  async function getDrivers(runDir: string, manifest: Manifest): Promise<ResolvedDrivers> {
    // 只串行化短暂的 freshness 获取与替换，查询仍在锁外并发执行。
    const previous = driverRefreshChains.get(runDir) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = previous.then(() => gate);
    driverRefreshChains.set(runDir, chain);
    await previous;
    try {
      const next = await openDrivers(manifest, opts.paths);
      const cached = driversCache.get(runDir);
      if (!cached) {
        driversCache.set(runDir, next);
        return next;
      }
      if (
        cached.stocks === next.stocks &&
        cached.indices === next.indices &&
        cached.boards === next.boards
      ) {
        next.closeAll(); // 释放本次多拿的引用；cached 持有的引用不受影响
        return cached;
      }

      driversCache.set(runDir, next);
      retiredDrivers.add(cached);
      const timer = setTimeout(() => {
        cached.closeAll();
        retiredDrivers.delete(cached);
      }, 60_000);
      timer.unref();
      return next;
    } finally {
      release();
      if (driverRefreshChains.get(runDir) === chain) driverRefreshChains.delete(runDir);
    }
  }

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = req.headers.host ?? '';
    if (!host.startsWith('127.0.0.1:') && !host.startsWith('localhost:')) {
      sendJson(res, 403, { error: '非法 Host 请求头' });
      return;
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const rawSegs = u.pathname.split('/').filter(Boolean);
    const segs: string[] = [];
    for (const s of rawSegs) {
      const d = safeDecode(s);
      if (d === null) {
        sendJson(res, 400, { error: 'URL 编码非法' });
        return;
      }
      segs.push(d);
    }

    const isApi = segs[0] === 'api';
    if (segs.some((s) => s.includes('\\') || s.includes('\0') || s === '.' || s === '..' || (isApi && s.includes('/')))) {
      sendJson(res, 400, { error: '非法路径参数' });
      return;
    }

    const method = req.method || 'GET';

    if (isApi) {
      if (method === 'GET' && segs.length === 2 && segs[1] === 'health') {
        sendJson(res, 200, { ok: true, app: 'back-render' });
        return;
      }

      if (method === 'POST' && segs.length === 3 && segs[1] === 'runs' && segs[2] === 'refresh') {
        if (req.headers['x-br-token'] !== opts.token) {
          sendJson(res, 403, { error: 'token 校验失败' });
          return;
        }
        runInfoCache.clear();
        stockNamesCache.clear();
        readRunsIndex(opts.paths);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && segs.length === 2 && segs[1] === 'shutdown') {
        if (req.headers['x-br-token'] !== opts.token) {
          sendJson(res, 403, { error: 'token 校验失败' });
          return;
        }
        sendJson(res, 200, { ok: true });
        setImmediate(() => shutdown());
        return;
      }

      if (method === 'GET' && segs.length === 2 && segs[1] === 'runs') {
        const runs = await listRuns(opts.paths);
        sendJson(res, 200, { runs });
        return;
      }

      if (segs.length >= 3 && segs[1] === 'runs') {
        const runId = segs[2];
        if (!runId || runId.includes('..') || runId.includes('/') || runId.includes('\\')) {
          sendJson(res, 400, { error: '非法 runId' });
          return;
        }

        if (method === 'GET' && segs.length === 4 && segs[3] === 'manifest') {
          const info = await getRunInfo(runId);
          if (!info) {
            sendJson(res, 404, { error: '未找到回测记录: ' + runId });
            return;
          }
          sendJson(res, 200, info.manifest);
          return;
        }

        if (method === 'GET' && segs.length === 6 && segs[3] === 'data') {
          const kind = segs[4] as PlanDataKind;
          const planId = segs[5];
          if (!PLAN_KINDS.has(kind)) {
            sendJson(res, 400, { error: '不支持的数据类型 kind' });
            return;
          }
          const info = await getRunInfo(runId);
          if (!info) {
            sendJson(res, 404, { error: '未找到回测记录: ' + runId });
            return;
          }
          const data = await readPlanDataFile(info.runDir, info.manifest, kind, planId);
          if (data === null) {
            sendJson(res, 404, { error: '未找到该方案数据' });
            return;
          }
          sendJson(res, 200, data);
          return;
        }

        if (method === 'GET' && segs.length === 4 && segs[3] === 'closes') {
          const info = await getRunInfo(runId);
          if (!info) {
            sendJson(res, 404, { error: '未找到回测记录: ' + runId });
            return;
          }
          const date = u.searchParams.get('date') ?? '';
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || normalizeDate(date) !== date) {
            sendJson(res, 400, { error: '非法 date 参数（应为有效的 YYYY-MM-DD）' });
            return;
          }
          const codes = (u.searchParams.get('codes') ?? '').split(',');
          if (
            codes.length === 0 ||
            codes.length > 200 ||
            codes.some((code) => !/^\d{6}$/.test(code))
          ) {
            sendJson(res, 400, { error: '非法 codes 参数（最多 200 个 6 位数字股票代码）' });
            return;
          }
          const cutoff = date <= info.manifest.dataEndDate ? date : info.manifest.dataEndDate;
          const drivers = await getDrivers(info.runDir, info.manifest);
          const closes: Record<string, number | null> = {};
          for (const code of Array.from(new Set(codes))) {
            const bars = await drivers.stocks.getStockKline(
              code,
              addDays(cutoff, -15),
              cutoff,
              info.manifest.dataEndDate,
            );
            const idx = indexAtOrBefore(bars.map((b) => b.date), cutoff);
            closes[code] = idx >= 0 ? (bars[idx]?.close ?? null) : null;
          }
          sendJson(res, 200, { closes });
          return;
        }

        if (method === 'GET' && segs.length === 4 && segs[3] === 'market') {
          const info = await getRunInfo(runId);
          if (!info) {
            sendJson(res, 404, { error: '未找到回测记录: ' + runId });
            return;
          }
          const planId = u.searchParams.get('planId') || info.manifest.defaultPlan;
          const dateQuery = u.searchParams.get('date') || '';
          const daily = await readPlanDataFile(info.runDir, info.manifest, 'daily', planId);
          if (daily === null) {
            sendJson(res, 404, { error: '未找到该方案数据' });
            return;
          }
          const dailyDates = daily
            .map((r) => (r && typeof r === 'object' ? (r as { date?: unknown }).date : undefined))
            .filter((d): d is string => typeof d === 'string' && d.length > 0);
          const drivers = await getDrivers(info.runDir, info.manifest);
          const market = await getMarketPayload(
            drivers,
            info.runDir,
            planId,
            info.manifest.dataEndDate,
            dailyDates,
            {
              prewarm: true,
              priorityDate: dateQuery || dailyDates[0],
              paths: opts.paths,
            },
          );
          sendJson(res, 200, market);
          return;
        }

        if (method === 'GET' && segs.length === 4 && segs[3] === 'kline') {
          const info = await getRunInfo(runId);
          if (!info) {
            sendJson(res, 404, { error: '未找到回测记录: ' + runId });
            return;
          }
          const kindParam = u.searchParams.get('kind') || 'stock';
          const code = u.searchParams.get('code') || '';
          if (!KLINE_KINDS.has(kindParam as KlineKind)) {
            sendJson(res, 400, { error: '非法 kind（仅支持 stock/index/board）' });
            return;
          }
          if (!code || code.includes('/') || code.includes('\\') || code.includes('..')) {
            sendJson(res, 400, { error: '非法或缺失 code 参数' });
            return;
          }
          const drivers = await getDrivers(info.runDir, info.manifest);
          let stockNames: Record<string, string> | undefined;
          if (kindParam === 'stock') {
            const cachedNames = stockNamesCache.get(info.runDir);
            if (cachedNames) {
              stockNames = cachedNames;
            } else {
              const lists: unknown[][] = [];
              for (const p of info.manifest.plans ?? []) {
                for (const kind of ['trades', 'positions', 'candidates', 'events'] as PlanDataKind[]) {
                  try {
                    const rows = await readPlanDataFile(info.runDir, info.manifest, kind, p.id);
                    if (Array.isArray(rows)) lists.push(rows);
                  } catch {
                    // 单个名称来源读取失败不影响 K 线主流程
                  }
                }
              }
              stockNames = collectStockNames(lists);
              stockNamesCache.set(info.runDir, stockNames);
            }
          }
          const payload = await loadKlinePayload(kindParam as KlineKind, code, {
            manifest: info.manifest,
            runDir: info.runDir,
            drivers,
            stockNames,
          });
          if ('missing' in payload && payload.missing) {
            sendJson(res, 404, payload);
            return;
          }
          sendJson(res, 200, payload);
          return;
        }
      }

      sendJson(res, 404, { error: '接口不存在' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: '不支持的请求方法' });
      return;
    }

    const indexHtml = path.join(webRoot, 'index.html');
    if (u.pathname === '/' || u.pathname === '/index.html') {
      if (!sendFile(res, indexHtml, 'text/html; charset=utf-8')) {
        sendJson(res, 404, { error: '前端资源未构建（缺少 dist/web/index.html）' });
      }
      return;
    }

    if (segs[0] === 'assets' && segs.length >= 2) {
      const assetsRoot = path.resolve(webRoot, 'assets');
      const abs = path.resolve(assetsRoot, ...segs.slice(1));
      if (!abs.startsWith(assetsRoot + path.sep)) {
        sendJson(res, 403, { error: '非法资源路径' });
        return;
      }
      if (!sendFile(res, abs, contentTypeFor(abs))) {
        sendJson(res, 404, { error: '资源不存在' });
      }
      return;
    }

    if (!sendFile(res, indexHtml, 'text/html; charset=utf-8')) {
      sendJson(res, 404, { error: '前端资源未构建（缺少 dist/web/index.html）' });
    }
  }

  return { server, closeDrivers, shutdown };
}

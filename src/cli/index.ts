import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import type { Command } from 'commander';
import { resolvePaths, type ResolvedPaths } from '../shared/paths';
import type { DataSourcesMap, Manifest, Role } from '../shared/types';
import { normalizePayload, writeNormalizedRun, type NormalizeOptions } from '../normalize/normalize';
import { loadCsvRows, payloadFromCsvFiles } from '../normalize/csv';
import { createBackRenderServer } from '../server/httpServer';
import { ensureDaemon, readConfigServerPort, stopDaemon } from '../server/daemon';
import { readConfigJson } from '../datasources/config';
import {
  isSafeIdSegment,
  listRuns,
  readRunsIndex,
  readValidManifest,
  registerRun,
  resolveRunDir,
  writeJsonAtomic,
} from '../server/runStore';
import { emitResult, openBrowser, readStdinUtf8 } from './io';
import { createProgram, normalizeArgv } from './args';

export { readStdinUtf8, openBrowser };

process.removeAllListeners('warning');

interface PreparedRun {
  runDir: string;
  manifest: Manifest;
  runId: string;
}

function assertSafeRunId(runId: string): string {
  if (
    !runId ||
    runId.includes('/') ||
    runId.includes('\\') ||
    runId.includes('\0') ||
    runId.includes('..') ||
    runId === '.'
  ) {
    throw new Error(`非法 runId（不能包含路径分隔符或 ".."）: ${runId}`);
  }
  return runId;
}

function makeDefaultRunId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const rand = (randomBytes(5).readUIntBE(0, 5) % 36 ** 6).toString(36).padStart(6, '0');
  return `${stamp}-${rand}`;
}

function uniqueDefaultRunId(paths: ResolvedPaths): string {
  let id = makeDefaultRunId();
  while (fs.existsSync(path.join(paths.runsDir, id)) || readRunsIndex(paths)[id]) {
    id = makeDefaultRunId();
  }
  return id;
}

/** 为已确定的 runDir 挑选一个能被 resolveRunDir 正确解析的 runId */
function pickRunIdForDir(runDir: string, paths: ResolvedPaths, explicit?: string): string {
  if (explicit) return assertSafeRunId(explicit);
  const abs = path.resolve(runDir);
  if (path.resolve(path.dirname(abs)) === path.resolve(paths.runsDir)) {
    const base = path.basename(abs);
    assertSafeRunId(base);
    return base;
  }
  const base = path.basename(abs);
  const idx = readRunsIndex(paths);
  if (isSafeIdSegment(base) && !fs.existsSync(path.join(paths.runsDir, base)) && !idx[base]) {
    return base;
  }
  return uniqueDefaultRunId(paths);
}

function parseColMap(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'object') return raw as Record<string, string>;
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('colMap 必须是 JSON 对象');
    }
    return parsed as Record<string, string>;
  } catch (err) {
    throw new Error(`无效的 --col-map JSON: ${(err as Error).message}`);
  }
}

function parseCodes(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function parseDataSourceSpecs(list: unknown): DataSourcesMap {
  const out: DataSourcesMap = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const s = String(item);
    const eq = s.indexOf('=');
    if (eq <= 0) {
      throw new Error(`无效的 --data-source 格式（应为 role=type:path）: ${s}`);
    }
    const role = s.slice(0, eq).trim() as Role;
    const rest = s.slice(eq + 1);
    const colon = rest.indexOf(':');
    if (colon <= 0 || colon === rest.length - 1 || !['stocks', 'indices', 'boards'].includes(role)) {
      throw new Error(`无效的 --data-source（role 须为 stocks/indices/boards，格式 role=type:path）: ${s}`);
    }
    out[role] = { type: rest.slice(0, colon).trim(), path: rest.slice(colon + 1) };
  }
  return out;
}

function readDataSourcesFile(file: unknown): DataSourcesMap | undefined {
  if (typeof file !== 'string' || !file) return undefined;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`读取 --data-sources-file 失败（${file}）: ${(err as Error).message}`);
  }
  const ds = parsed && typeof parsed === 'object' && parsed.dataSources && typeof parsed.dataSources === 'object'
    ? parsed.dataSources
    : parsed;
  if (!ds || typeof ds !== 'object' || Array.isArray(ds)) {
    throw new Error(`--data-sources-file 内容必须是 dataSources 对象: ${file}`);
  }
  return ds as DataSourcesMap;
}

function loadSupplementRows(file: string, kind: 'trades' | 'positions' | 'events' | 'candidates', colMap?: Record<string, string>): any[] {
  if (file.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed[kind])) return parsed[kind];
    return [];
  }
  return loadCsvRows(file, colMap);
}

function buildCsvLikePayload(opts: Record<string, any>, colMap?: Record<string, string>): Record<string, any> {
  const navFile: string = opts.nav;
  let payload: Record<string, any>;
  if (!navFile.endsWith('.json') && !opts.trades?.endsWith('.json') && !opts.positions?.endsWith('.json')
    && !opts.events?.endsWith('.json') && !opts.candidates?.endsWith('.json')) {
    payload = payloadFromCsvFiles({
      nav: navFile,
      trades: opts.trades,
      positions: opts.positions,
      events: opts.events,
      candidates: opts.candidates,
      colMap,
      planId: opts.plan,
      navIsUnit: opts.navIsUnit === true ? true : undefined,
    });
  } else {
    payload = {};
    if (navFile.endsWith('.json')) {
      const parsed = JSON.parse(fs.readFileSync(navFile, 'utf8'));
      if (Array.isArray(parsed)) payload.daily = parsed;
      else if (parsed && typeof parsed === 'object') payload = { ...parsed };
    } else {
      payload.daily = loadCsvRows(navFile, colMap);
    }
    for (const k of ['trades', 'positions', 'events', 'candidates'] as const) {
      if (opts[k]) payload[k] = loadSupplementRows(opts[k], k, colMap);
    }
  }
  if (opts.plan && !payload.planId) payload.planId = opts.plan;
  if (opts.navIsUnit) payload.navIsUnit = true;
  return payload;
}

function isBackRenderDir(dir: string): boolean {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    return !!raw && raw.generator === 'back-render' && raw.schemaVersion === 1;
  } catch {
    return false;
  }
}

/** 标准 run 目录复制到 --out 目标：遵守覆盖红线（只覆盖不存在或合法 back-render 目录）+ 同级临时目录原子交换 */
function copyRunDirAtomic(srcDir: string, targetDir: string): void {
  const src = path.resolve(srcDir);
  const target = path.resolve(targetDir);
  if (src === target) return;
  if (!isBackRenderDir(src)) {
    throw new Error(`源目录不是标准 back-render run 目录: ${src}`);
  }
  if (fs.existsSync(target) && !isBackRenderDir(target)) {
    throw new Error(`拒绝覆盖非 back-render 目录: ${target}`);
  }
  const parent = path.dirname(target);
  const base = path.basename(target);
  const rand = randomBytes(5).toString('hex');
  const tmp = path.join(parent, `.tmp-${base}-${rand}`);
  const bak = path.join(parent, `.bak-${base}-${rand}`);
  fs.mkdirSync(parent, { recursive: true });
  let backedUp = false;
  try {
    fs.cpSync(src, tmp, { recursive: true });
    if (!fs.existsSync(path.join(tmp, 'manifest.json'))) {
      throw new Error(`复制后缺少 manifest.json: ${tmp}`);
    }
    if (fs.existsSync(target)) {
      fs.renameSync(target, bak);
      backedUp = true;
    }
    fs.renameSync(tmp, target);
    if (backedUp) fs.rmSync(bak, { recursive: true, force: true });
  } catch (err) {
    if (backedUp && !fs.existsSync(target) && fs.existsSync(bak)) {
      try {
        fs.renameSync(bak, target);
      } catch {
        // 回滚失败保留备份
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

async function normalizeAndWrite(
  raw: Record<string, any>,
  opts: Record<string, any>,
  paths: ResolvedPaths,
  colMap?: Record<string, string>,
): Promise<PreparedRun> {
  const payload: Record<string, any> = { ...raw };
  if (opts.defaultPlan) payload.defaultPlan = opts.defaultPlan;
  if (opts.navIsUnit) payload.navIsUnit = true;

  const dsFromFile = readDataSourcesFile(opts.dataSourcesFile) ?? {};
  const dsFromFlags = parseDataSourceSpecs(opts.dataSource);
  const baseDs = payload.dataSources && typeof payload.dataSources === 'object' ? payload.dataSources : {};
  const mergedDs: DataSourcesMap = { ...baseDs, ...dsFromFile, ...dsFromFlags };
  const hasDs = Object.keys(mergedDs).length > 0;
  if (hasDs) payload.dataSources = mergedDs;

  let initCash: number | undefined;
  if (opts.initCash !== undefined) {
    initCash = Number(opts.initCash);
    if (!Number.isFinite(initCash) || initCash <= 0) {
      throw new Error(`无效的 --init-cash 数值: ${opts.initCash}`);
    }
  }

  const normOpts: NormalizeOptions = {
    title: opts.title,
    initCash,
    dataEndDate: opts.dataEndDate,
    planId: opts.plan,
    planLabel: opts.planLabel,
    colMap,
    dataSources: hasDs ? mergedDs : undefined,
  };

  const bundle = normalizePayload(payload, normOpts);
  for (const w of bundle.warnings) {
    console.error('[back-render] 警告: ' + w);
  }

  const targetDir = opts.out ? path.resolve(opts.out) : path.join(paths.runsDir, opts.runId ? assertSafeRunId(opts.runId) : uniqueDefaultRunId(paths));
  const writtenDir = await writeNormalizedRun(bundle, targetDir);
  const runId = pickRunIdForDir(writtenDir, paths, opts.out ? undefined : path.basename(writtenDir));
  registerRun(paths, bundle.manifest, writtenDir, runId);
  return { runDir: writtenDir, manifest: bundle.manifest, runId };
}

async function prepareRun(
  input: string | undefined,
  opts: Record<string, any>,
  paths: ResolvedPaths,
  forceRunIdLookup = false,
): Promise<PreparedRun> {
  if (opts.out && opts.runId) {
    throw new Error('--out 与 --run-id 不能同时指定，请二选一（--out 指定精确目录，--run-id 指定默认目录下的 ID）');
  }

  const colMap = parseColMap(opts.colMap);

  if (forceRunIdLookup) {
    if (!input) throw new Error('请指定要打开的 runId');
    const found = resolveRunDir(input, paths);
    if (!found) throw new Error(`未找到已注册的回测记录 runId: ${input}`);
    const runDir = opts.out ? path.resolve(opts.out) : found;
    if (opts.out) copyRunDirAtomic(found, runDir);
    const manifest = readValidManifest(runDir)!;
    const runId = pickRunIdForDir(runDir, paths, opts.out ? opts.runId : input);
    registerRun(paths, manifest, runDir, runId);
    return { runDir, manifest, runId };
  }

  const modes = [
    opts.stdinJson ? 'stdin' : null,
    input !== undefined ? 'arg' : null,
    opts.nav ? 'nav' : null,
  ].filter(Boolean);
  if (modes.length > 1) {
    throw new Error('--stdin-json、位置参数 <input> 与 --nav 三种输入方式互斥，请只选择一种');
  }
  if (modes.length === 0) {
    throw new Error('缺少输入：请提供 payload JSON 文件、标准 run 目录、runId，或使用 --stdin-json / --nav');
  }

  if (opts.stdinJson) {
    const text = await readStdinUtf8();
    let raw: Record<string, any>;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error('stdin 输入不是合法的 JSON');
    }
    return await normalizeAndWrite(raw, opts, paths, colMap);
  }

  if (opts.nav) {
    const payload = buildCsvLikePayload(opts, colMap);
    return await normalizeAndWrite(payload, opts, paths, colMap);
  }

  const arg = input!;
  if (fs.existsSync(arg)) {
    const st = fs.statSync(arg);
    if (st.isDirectory()) {
      if (!isBackRenderDir(arg)) {
        throw new Error(`目录不是标准 back-render run 目录（缺少含 generator=back-render 的 manifest.json）: ${arg}`);
      }
      const runDir = opts.out ? path.resolve(opts.out) : path.resolve(arg);
      if (opts.out) copyRunDirAtomic(arg, runDir);
      const manifest = readValidManifest(runDir)!;
      const runId = pickRunIdForDir(runDir, paths, opts.runId);
      registerRun(paths, manifest, runDir, runId);
      return { runDir, manifest, runId };
    }

    let raw: Record<string, any>;
    try {
      raw = JSON.parse(fs.readFileSync(arg, 'utf8'));
    } catch (err) {
      throw new Error(`读取输入 JSON 文件失败（${arg}）: ${(err as Error).message}`);
    }
    return await normalizeAndWrite(raw, opts, paths, colMap);
  }

  // 不存在路径 → 视为已注册 runId
  const found = resolveRunDir(arg, paths);
  if (!found) {
    throw new Error(`输入路径不存在且未找到对应 runId 的回测记录: ${arg}`);
  }
  const runDir = opts.out ? path.resolve(opts.out) : found;
  if (opts.out) copyRunDirAtomic(found, runDir);
  const manifest = readValidManifest(runDir)!;
  const runId = pickRunIdForDir(runDir, paths, opts.out ? undefined : arg);
  registerRun(paths, manifest, runDir, runId);
  return { runDir, manifest, runId };
}

async function postRefresh(urlBase: string, token: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${urlBase}/api/runs/refresh`, {
      method: 'POST',
      headers: { 'x-br-token': token },
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    throw new Error(`通知后台服务刷新 run 列表失败: ${(err as Error).message}`);
  }
  if (!res.ok) {
    throw new Error(`通知后台服务刷新 run 列表失败（HTTP ${res.status}）`);
  }
}

async function handleOpen(input: string | undefined, opts: Record<string, any>, forceRunId = false): Promise<void> {
  const paths = resolvePaths(process.env);
  // 即使 --no-open 不读取行情，也应在落盘前阻断损坏的全局配置。
  readConfigJson(paths.configFile);
  const prepared = await prepareRun(input, opts, paths, forceRunId);
  const { runDir, manifest, runId } = prepared;

  if (opts.offline) {
    const { buildOfflineSite } = await import('../server/offlineBuild.js');
    const offline = await buildOfflineSite(runDir, {
      outDir: opts.offlineOut ? path.resolve(opts.offlineOut) : undefined,
      positionsOnly: opts.positionsOnly === true ? true : undefined,
      maxOfflineStocks: opts.maxOfflineStocks !== undefined ? Number(opts.maxOfflineStocks) : undefined,
      includeCodes: parseCodes(opts.includeCodes),
      dataSources: manifest.dataSources,
      paths,
    });
    const offlineHtml = offline.indexHtmlPath;
    // --no-open 优先级最高：只落盘离线文件，不开浏览器也不拉 daemon
    if (opts.open !== false) {
      openBrowser('file://' + offlineHtml);
    }
    emitResult(
      opts.json,
      { runId, runDir, url: null, offlineHtml },
      offlineHtml,
    );
    return;
  }

  if (opts.open === false) {
    emitResult(opts.json, { runId, runDir, url: null, offlineHtml: null }, runDir);
    return;
  }

  const daemon = await ensureDaemon(paths);
  // 无论刚拉起还是复用已有 daemon，都刷新服务端 run 查找缓存后再打开浏览器
  await postRefresh(daemon.urlBase, daemon.token);
  const url = `${daemon.urlBase}/?run=${encodeURIComponent(runId)}`;
  if (opts.browser !== false) {
    openBrowser(url);
  }
  emitResult(opts.json, { runId, runDir, url, offlineHtml: null }, url);
}

async function handleBuild(input: string, opts: Record<string, any>): Promise<void> {
  const paths = resolvePaths(process.env);
  // build 的 --out 是离线站点目录，不作为 run 落盘目录
  const prepared = await prepareRun(
    input,
    {
      ...opts,
      out: undefined,
      runId: undefined,
      stdinJson: false,
      nav: undefined,
      offline: false,
      open: false,
    },
    paths,
  );

  const ds = readDataSourcesFile(opts.dataSourcesFile) ?? prepared.manifest.dataSources;
  let maxOfflineStocks: number | undefined;
  if (opts.maxOfflineStocks !== undefined) {
    maxOfflineStocks = Number(opts.maxOfflineStocks);
    if (!Number.isInteger(maxOfflineStocks) || maxOfflineStocks <= 0) {
      throw new Error(`无效的 --max-offline-stocks 数值: ${opts.maxOfflineStocks}`);
    }
  }

  const { buildOfflineSite } = await import('../server/offlineBuild.js');
  const result = await buildOfflineSite(prepared.runDir, {
    outDir: opts.out ? path.resolve(opts.out) : undefined,
    positionsOnly: opts.positionsOnly === true ? true : undefined,
    maxOfflineStocks,
    includeCodes: parseCodes(opts.includeCodes),
    dataSources: ds,
    paths,
  });

  if (opts.open) {
    openBrowser('file://' + result.indexHtmlPath);
  }
  emitResult(
    opts.json,
    {
      siteDir: result.siteDir,
      indexHtmlPath: result.indexHtmlPath,
      exportedStocks: result.exportedStocks,
    },
    result.indexHtmlPath,
  );
}

function resolveServePaths(opts: Record<string, any>): ResolvedPaths {
  const env = opts.brHome ? { ...process.env, BACK_RENDER_HOME: String(opts.brHome) } : process.env;
  const base = resolvePaths(env);
  const home = opts.brHome ? path.resolve(opts.brHome) : base.home;
  const runsDir = opts.brRunsDir ? path.resolve(opts.brRunsDir) : base.runsDir;
  const cacheDir = opts.brCacheDir ? path.resolve(opts.brCacheDir) : base.cacheDir;
  const configFile = opts.brConfigFile ? path.resolve(opts.brConfigFile) : base.configFile;
  return {
    home,
    runsDir,
    cacheDir,
    configDir: path.dirname(configFile),
    configFile,
    runsIndexFile: path.join(cacheDir, 'runs-index.json'),
    marketCacheFile: path.join(cacheDir, 'market_cache.sqlite'),
    serverJson: path.join(cacheDir, 'server.json'),
    serverLog: path.join(cacheDir, 'server.log'),
  };
}

function listenOnce(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      server.off('error', onError);
      server.off('listening', onListening);
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onListening = () => {
      cleanup();
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenWithFallback(server: http.Server, startPort: number, host: string): Promise<number> {
  for (let p = startPort; p <= startPort + 20; p++) {
    try {
      await listenOnce(server, p, host);
      return p;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') continue;
      throw err;
    }
  }
  throw new Error(`端口 ${startPort}..${startPort + 20} 均被占用，无法启动本地服务`);
}

async function handleServe(opts: Record<string, any>): Promise<void> {
  const paths = resolveServePaths(opts);
  // host 强制只允许 127.0.0.1（即使传入 --host 0.0.0.0 也不对外暴露）
  const host = '127.0.0.1';
  const cfgPort = readConfigServerPort(paths.configFile);
  const startPort = opts.port !== undefined ? Number(opts.port) : (cfgPort ?? 18765);
  if (!Number.isInteger(startPort) || startPort <= 0 || startPort >= 65535) {
    throw new Error(`无效的 --port 端口号: ${opts.port}`);
  }

  const token = randomBytes(24).toString('hex');
  const { server, shutdown } = await createBackRenderServer({ paths, token });
  const actualPort = await listenWithFallback(server, startPort, host);

  process.on('SIGTERM', () => shutdown());
  process.on('SIGINT', () => shutdown());

  if (opts.daemonChild) {
    writeJsonAtomic(paths.serverJson, {
      pid: process.pid,
      port: actualPort,
      token,
      home: paths.home,
      startedAt: new Date().toISOString(),
    });
  } else {
    console.error(`back-render 本地服务已启动: http://127.0.0.1:${actualPort}（Ctrl+C 停止）`);
  }
}

async function handleStop(opts: Record<string, any>): Promise<void> {
  const paths = resolvePaths(process.env);
  const stopped = await stopDaemon(paths);
  emitResult(
    opts.json,
    { stopped, ok: true },
    stopped ? '已停止 back-render 后台服务' : '没有运行中的 back-render 后台服务（或已清理陈旧状态）',
  );
}

async function handleRuns(opts: Record<string, any>): Promise<void> {
  const paths = resolvePaths(process.env);
  const runs = await listRuns(paths);
  if (opts.json) {
    process.stdout.write(JSON.stringify(runs) + '\n');
    return;
  }
  if (runs.length === 0) {
    process.stdout.write('（暂无回测记录）\n');
    return;
  }
  for (const r of runs) {
    process.stdout.write(`${r.runId}\t${r.title}\t${r.planCount}个方案\t${r.startDate}~${r.endDate}\t截止${r.dataEndDate}\t${r.runDir}\n`);
  }
}

export async function runCli(argv: string[]): Promise<void> {
  process.removeAllListeners('warning');
  const program: Command = createProgram({
    open: (input, opts) => handleOpen(input, opts),
    build: (input, opts) => handleBuild(input, opts),
    serve: (opts) => handleServe(opts),
    stop: handleStop,
    runs: handleRuns,
    openRun: (runId, opts) => handleOpen(runId, opts, true),
  });

  try {
    await program.parseAsync(normalizeArgv(argv), { from: 'user' });
  } catch (err: any) {
    if (err && (err.code === 'commander.helpDisplayed' || err.code === 'commander.version')) {
      return;
    }
    if (err && typeof err.code === 'string' && err.code.startsWith('commander.')) {
      // commander 已将参数错误详情写入 stderr
      process.exitCode = 1;
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error('错误: ' + msg);
    process.exitCode = 1;
  }
}

// 直接以 node dist/cli.js ... 执行时触发 CLI；被 bin/back-render.mjs 或测试 import 时不自动执行
const entryArg = process.argv[1];
const isDirectRun = !!entryArg && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entryArg);
if (isDirectRun) {
  void runCli(process.argv.slice(2));
}

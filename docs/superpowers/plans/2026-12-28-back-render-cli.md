# back-render Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `/Users/admin/WorkSpace/back_render` 构建独立 Node CLI `back-render` 与内置 Web 复盘页，让任意策略在回测结束后一行调用即可自动打开层级清晰、支持经典技术指标与严格盲测保护的交互回放报告，并可导出可分享的全量离线 zip 目录。

**Architecture:** 所有入口（Python stdin JSON、JSON/CSV 文件路径）汇入 Node 端唯一的 `normalize` 规范化流水线，产出标准 run 目录；本地常驻 daemon 服务提供 API 与前端页面（默认回测完自动打开，Python 不被阻塞），`build` 命令产出 `<script>` 懒加载紧凑 K 线的离线静态目录（`file://` 直开）。前端采用 React 19 + antd 6 通用控件（Modal/Drawer/Table/Select/Segmented/InputNumber）+ 自绘 K 线与主时间轴，K 线与指标数据通过统一 `DataProvider` 接口隔离在线与离线来源。

**Tech Stack:** Node `22.22.2`（`node:sqlite` 只读 + `@duckdb/node-api` 可选 DuckDB）、TypeScript 5.x（`type: module`）、commander、`csv-parse`、tsup（CLI/server 打包）、Vite（前端 IIFE 内联构建）、React `19.3.1`、antd `6.7.4`、`@ant-design/icons` `6.3.4`、Vitest + @testing-library/react（jsdom 单测/组件测试）、Playwright（用本机 Chrome `executablePath` 跑 E2E，不下载浏览器）。

**Spec:** `/Users/admin/WorkSpace/back_render/docs/superpowers/specs/2026-12-28-back-render-cli-design.md`（实施者必须同时通读设计文档；本计划引用其章节号，如「spec §6.4」即指该文件对应章节）。

## Global Constraints

以下每条约束对所有任务生效，优先级高于实现者个人偏好：

- **目录与边界**：只在 `/Users/admin/WorkSpace/back_render` 内创建/修改文件。**禁止修改 `/Users/admin/WorkSpace/quant-trading` 下任何文件**（其 pkl、SQLite 与 `tech_indicators.py` 只允许只读访问）。
- **Git 禁令**：当前目录不是 git 仓库，主人未授权 git 操作。**全程禁止执行 `git init`、`git add`、`git commit`**。每个任务末尾用「检查点：本任务测试 + `pnpm typecheck` 全绿」代替提交。
- **运行时与包**：Node `>=22.12.0`（实测 `v22.22.2`）、pnpm `10.33.0`、`package.json` 为 `"private": true`、`"type": "module"`，bin 为 `"back-render": "./bin/back-render.mjs"`。
- **Python 侧零依赖**：所有示例与 `python/replay_helper.py` 只用 Python 标准库；对 pandas DataFrame/Series 只用鸭式方法（`.to_dict('records')` / `.tolist()`）探测转换，不 `import pandas`。
- **前端打包铁律（防 `file://` 白屏）**：antd v6 为运行时 CSS-in-JS 无需外部 css 文件。前端最终 HTML（在线与离线共用同一个壳）必须内联 **IIFE 格式** 的 JS（`format: 'iife'`, `inlineDynamicImports: true`）与 CSS，**禁止出现 `<script type="module">` 或带 `crossorigin` 的 `<script src>`**（`file://` 下 module script 会被 CORS 拦截）。数据文件 `<script src="./data/...">` 一律是普通非 module 脚本。禁止任何 CDN 外链。
- **盲测硬截止 `dataEndDate`**：默认等于所有方案 `daily` 最大 `date`；显式提供时取 `min(显式值, max(daily.date))`；策略自身 `daily/positions/candidates/events/benchmarks/sectorScores` 全部物理截断 `<= dataEndDate`（凡 `sellDate > dataEndDate` 或 `sellDate == null` 的 trade 一律按「截至截止日仍持有」清洗：`sellDate/sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 七个字段**全部置 `null`**；`trades` 落盘只保留 spec §5.2 白名单字段，丢弃原始 `sell_amount/sell_comm/stamp_tax/sell_signal_date` 等卖出派生字段），自带 `klines` 超期 bar 剔除并 warning。前端不持有超期数据。开启「遮罩未来走势」时 K 线窗口右端 `iEnd <= 当前游标日期` 且不渲染未来 B/S 标记（向右平移也不能拉出未来 K 线）。
- **停牌/日期对齐规则**：K 线数据以 `KlinePayload` 返回，`bars: KBar[]`（**紧凑且元素非 null**，只含该标的实际有行情的 bar）与 `dates: string[]` 严格等长对齐且 `bars[i].date === dates[i]`（停牌日不在 `dates` 中；指标库函数签名兼容 `(KBar|null)[]`，但组件传入紧凑 `KBar[]`）。查某回放日对应 K 线索引必须用 `indexAtOrBefore(dates, date)`（找最后一个 `dates[i] <= date` 的下标，找不到返回 `-1`），**禁止回退到数组末尾 `n-1`**。开启遮罩未来且 `dayBarIdx < 0`（回放日早于上市首日）时 `computeKlineWindow` 返回 `{ s: 0, e: -1 }` 空窗口，一根 K 线也不画。`sectorScores` 副图序列 `extra.score`/`extra.rank` 与 `dates` 等长且按日期字符串匹配填装。
- **SQL 与字段口径**：baostock 个股用 `adjustflag = 3`（不复权）并带 `INDEXED BY sqlite_autoindex_stock_kline_d_1`；主板过滤为去市场前缀后 `60` 或 `00` 开头（baostock `substr(code,4,2) IN ('60','00')`）；涨跌家数用 `close` 对 `preclose`（DuckDB `prev_close`）比较且要求前收 `> 0`。THS 板块先查 `标的维表` 得 `标的ID`，再查 `"日K线"`（`"复权方式"='不复权'`、`"是否已收盘"=1`、`"时间"` 字符串日期截断）。DuckDB 使用 `access_mode: 'READ_ONLY'`、列名 `prev_close`、只用于 `stocks` 角色、统一处理 `BigInt` 转 `Number`。所有 SQL 参数绑定。
- **市场成交额单位**：驱动原始读出的 `amount` 单位为元；对前端输出的 `MarketPayload.totalAmt` 与 `mainAmt` 统一除以 `1e8` 转为**亿元**。`MarketPayload` 各数组与对应方案的 `daily` 日期轴严格等长。
- **进程隔离与退出**：后台 daemon 必须 `spawn(..., { detached: true, stdio: ['ignore', logFd, logFd] })` + `child.unref()`（绝不把管道 fd 交给子进程继承）；CLI `open` 完成后立即退出。测试与 E2E 必须设置环境变量 `BACK_RENDER_HOME=<临时目录>`（此时 `runsDir=<home>/runs`、`cacheDir=<home>/cache`、`configFile=<home>/config.json`；未设 `BACK_RENDER_HOME` 时才用 spec 默认 `~/.back-render/runs`、`~/.cache/back-render`、`~/.config/back-render/config.json`），禁止触碰主人真实运行目录或弹真实浏览器窗口（测试设 `BACK_RENDER_BROWSER_CMD` 指向记录 URL 的脚本，E2E 设为系统命令 `true`）。**测试与脚本不得假设全局 PATH 中存在 `back-render` 命令**：直接调 CLI 一律用 `process.execPath` + `path.resolve('bin/back-render.mjs')`（先确保 `dist/cli.js` 已构建），Python helper 调用一律显式传环境变量 `BACK_RENDER_BIN = "<node路径> <bin/back-render.mjs绝对路径>"`。
- **目录覆盖安全红线**：`--out` 与 `--run-id` 同传直接报错。只允许写入「目标路径当前不存在」或「已有 `manifest.json` 含 `"generator":"back-render"` 且 `"schemaVersion":1`」的 run 目录（离线目录则为含 `<meta name="back-render-site" content="1">` 的目录）；**其余一切已存在目录（包括空目录）一律拒绝写入**（与 spec §5.3 严格一致）。覆盖采用同级 `<target>.tmp-<rand>` 写全后原子交换。
- **离线导出（zip 分享定稿）**：离线只产出**离线目录**（主人自行压 zip），**禁止实现 `--single-file`**。离线 K 线文件默认全量包含持仓/成交/候选个股（受 `--max-offline-stocks` 默认 `1500` 保护，`--positions-only` 可精简）、`sectorScores` 与持仓涉及板块、沪深300（`sh.000300`）与上证（`sh.000001`）指数；统一日期范围 `[runStartDate - 320 日历日, dataEndDate]`；每标的存 `rows: ([number,number,number,number,number,number,number]|null)[]`，固定 7 元组顺序 `[open, high, low, close, volume, amount, preclose]` 与全局 `__BR_KLINE_DATES__` 对齐；先查 `meta.klineIndex` 再决定是否插 `<script>`，绝不产生 404 script 请求。
- **主题色与指标色板**：背景 `#0b1220`、卡片 `#131c2e`、浮层 `#1a2540`、边框 `#263350`、主文本 `#e5ecf6`、次文本 `#8fa1bd`、强调 `#38bdf8`；涨红 `#f04b5f`、跌绿 `#16b876`；指标线依次 `#338ced`、`#e76624`、`#00a888`、`#d28e05`（均已验证色盲可辨，按固定顺序不循环复用）。
- **K 线布局与手势常量**：主图高固定 `290px`；副图舞台 `compact=200`、`normal=290`（默认）、`roomy=420`；副图显隐用唯一状态 `viewSubs: string[]`（长度 1~3，全部删光时才可为空）；主图叠加白名单 `ma`/`ema`/`boll`（直选 chip）；副图库严格按 spec §7.5 经典指标白名单（板块卡额外 `bscore`/`brank`）。滚轮规则：未聚焦直接 `return` 不 `preventDefault`；聚焦后 `ctrlKey||metaKey` 以鼠标位置为锚缩放 `span`（`[15,600]`，初值 `110`），否则横向分量为主或 `Shift` 横向平移 `shift`，其余垂直滚只改主图 `yPan`（夹紧 `[-3,3]`）。

## Review Focus

以下 5 类输入/故障是设计文档未完全展开、最容易在实际使用中咬人的场景。每一项都已在所属任务中用具体测试钉死：

1. **Python 用户把 pandas `DataFrame`/`Series` 对象直接塞进 payload 传给 helper**（而非 `.to_dict('records')`）：朴素 `json.dumps` 会抛 `TypeError: Object of type DataFrame is not JSON serializable`。期望 `_clean` 用鸭式探测自动转为 records 列表或 Python 原生列表（测试在 **Task 12 Step 1**）。
2. **多字节中文 UTF-8 字符横跨 stdin 读取 chunk 边界**：Node 端若用字符串 `+= chunk` 拼接 stdin，汉字 3 字节被切开会变成 U+FFFD 乱码甚至导致 JSON 解析失败。期望按 `Buffer` 收集后 `Buffer.concat(chunks).toString('utf8')` 一次性解码（测试在 **Task 6 Step 1**）。
3. **回放当日个股停牌/未上市（K 线无该日 bar）或早于上市日**：查指标或画游标线若像旧代码那样回退到 `n - 1` 会显示最后一天甚至未来数据。期望回退到最后一个 `date <= curDate` 的有效 bar（`indexAtOrBefore`），早于首日返回 `-1` 时不画游标线、指标显示 `--`（测试在 **Task 1 Step 1** 与 **Task 8 Step 1**）。
4. **`sectorScores.dates` 与 K 线日期或方案 `daily` 日期不完全重合**：按下标硬对齐会让「板块打分/排名」副图整体错位到别的日期，或左侧 Top5 显示错日分数。期望打分/排名副图按日期匹配对齐到 K 线 `dates`（缺失日为 `null`），左侧 TopN 按 `indexAtOrBefore` 取最近打分日（测试在 **Task 5 Step 1**）。
5. **同一代码同日有多笔成交（分批建仓/同日回转）且只给了 `trades`**：朴素逐笔反推持仓会出现同一日期同一 `code` 多行或负股数，污染持仓表和成本线。期望规范化器对同一日期按 `type:code` 聚合合并持仓项，合并 `shares` 为非负总数或空值（有明确可求和股数时求和，出现区间重叠冲突时去重合并并写 warning），保证每日 `items` 内 `(type, code)` 唯一且 `shares` 不为负（测试在 **Task 3 Step 1**）。

---

## 文件结构总览（锁定各文件职责）

```
back_render/
  package.json  tsconfig.json  tsup.config.ts  vite.config.ts  playwright.config.ts
  index.html                              # Vite 根入口（<script type="module" src="/src/web/main.tsx">，仅源码入口；产物会被 build-web 转成内联 IIFE）
  bin/back-render.mjs                     # 抑制 ExperimentalWarning 后 import ../dist/cli.js
  scripts/build-web.mjs                   # 构建前端 IIFE 并把 JS/CSS 内联成无 module 的 dist/web/index.html
  scripts/verify-indicators.py            # 只读调 tech_indicators.py 生成对拍基准 JSON（开发脚本，不进运行时）
  python/replay_helper.py                 # 可选 Python 便利封装（仅标准库：_clean + open_backtest_replay）
  src/shared/
    types.ts                              # Manifest/PlanMeta/DailyRow/PositionItem/CandidateItem/ReplayEvent/Trade/KBar/KlinePayload/MarketPayload 等共享类型
    paths.ts                              # resolvePaths(env) -> { home, runsDir, cacheDir, configFile, runsIndexFile, serverJson, serverLog }
    dateCode.ts                           # normalizeDate, normalizeCode6, isBoardCode, indexAtOrBefore, alignSeriesByDate
    qfq.ts                                # computeQfqSeries(bars): { factorNorm, qfqBars }（纯函数，前后端共用，含 preclose 换算）
    snapshots.ts                          # positionsAtDate, candidatesAtDate（纯函数，Task 3 创建，Node 与 Web 共用）
  src/indicators/
    types.ts                              # IndicatorId, IndicatorParams, IndicatorRenderSpec, IndicatorDef
    math.ts                               # sma, ema, wilder, rollingMax, rollingMin, bollCalc, atrArr, rsiArr, kdjCalc 等纯函数
    registry.ts                           # INDICATOR_DEFS, computeIndicator, defaultIndicatorParams, PARAM_TITLES
  src/normalize/
    fields.ts                             # FIELD_ALIASES, mapRowFields, inferAssetKind, makeFileKey
    positions.ts                          # compressPositions, compressCandidates, derivePositionsFromTrades, positionsAtDate
    normalize.ts                          # normalizePayload(raw, opts): NormalizedBundle（纯内存）, writeNormalizedRun(payload, opts)（原子目录）
    csv.ts                                # loadCsvRows(file, colMap), payloadFromCsvFiles(opts)
  src/datasources/
    types.ts                              # StocksDriver, IndicesDriver, BoardsDriver 接口, ResolvedDrivers
    config.ts                             # resolveDataSources(manifestDs, cliDs)（优先级：CLI > manifest > configFile > 内置默认）
    baostock.ts                           # createBaostockStocksDriver, createBaostockIndicesDriver
    ths.ts                                # createThsBoardsDriver
    duckdb.ts                             # createDuckDbStocksDriver（动态加载 @duckdb/node-api）
    factory.ts                            # openDrivers(manifest, paths, cliDs?): Promise<ResolvedDrivers>, createStocksDriverBySpec(spec): Promise<StocksDriver>
    kline.ts                              # loadKlinePayload(kind, code, ctx): Promise<KlinePayload>（覆盖 klines/、预热范围、extra 对齐）
  src/market/
    cache.ts                              # openMarketCache(dbPath)（market_daily 表读写、已缓存日期集合、sourceKey 计算）
    prewarm.ts                            # 后台预热调度（worker_threads 分块计算、主线程统一写缓存）
    service.ts                            # getMarketPayload(drivers, manifest, dailyDates): Promise<MarketPayload>
  src/server/
    runStore.ts                           # findRunDir(runId, paths), readRunFile(runId, relPath), listRuns(), registerRun(), refreshRunCache()
    httpServer.ts                         # createBackRenderServer(opts) -> http.Server（API + dist/web 静态 + token 校验 + 防路径穿越）
    daemon.ts                             # ensureDaemon(paths), stopDaemon(paths), getHealth(paths)
    offlineBuild.ts                       # buildOfflineSite(runDir, opts)（紧凑 7 元组 K 线导出、klineIndex、meta 标记、原子目录保护）
  src/cli/
    args.ts                               # 构建 commander program（open/build/serve/stop/runs/open-run）
    io.ts                                 # readStdinUtf8(stream)（Buffer.concat）、writeJsonOutput、makeDeps（可注入 openBrowser）
    index.ts                              # runCli(argv) 主入口：分发各命令
  src/web/
    main.tsx  App.tsx  index.css
    context/AppContexts.ts                # OverlayContext（弹窗挂起计数 overlayCount / registerOverlay）+ useOverlayCounter（Task 8 创建）
    data/DataProvider.ts                  # DataProvider 接口 + RemoteDataProvider（含 partial 轮询）
    data/StaticDataProvider.ts            # 离线目录 DataProvider（klineIndex 校验 + 7 元组还原 KBar）
    indicatorsClient.ts                   # 前端对 computeIndicator 的缓存包装（按 bars 引用+params key 缓存）
    components/ParamModal.tsx             # antd Modal + InputNumber 参数弹窗
    components/IndicatorLibraryModal.tsx  # antd Modal + Input 搜索 + 分类按钮 + 指标白名单卡片
    components/MarketStrip.tsx            # 市场环境横条 + 账户 KPI 带
    components/SelectionPanel.tsx         # 自适应左侧板块/个股选择、候选榜、参考行业开关
    components/FactorCard.tsx             # 当时选股参考因子卡
    components/OverviewModal.tsx          # 收益总览 antd Modal + Table
    components/TradesDrawer.tsx           # 成交明细/调仓记录 antd Drawer + Table + 看买点/卖点跳转
    kline/viewState.ts                    # KlineViewState、viewSubs 操作、pan/zoom/窗口边界纯函数、可见买卖点过滤
    kline/KlineChart.tsx                  # K 线卡片组件（工具条、chip、Tab、手势绑定、SVG 渲染调用）
    kline/renderKline.ts                  # 主图 + 副图舞台 SVG 字符串渲染器（纯函数：输入数据与 viewState 输出 SVG 字符串）
    timeAxis/timelineMath.ts              # 主时间轴几何与 brush 窗口纯函数、按 x 求 dayIdx
    timeAxis/TimelinePanel.tsx            # 可展开/收起主时间轴与吸顶控制细条
  tests/
    setup.ts                              # jsdom 环境 polyfill（matchMedia/ResizeObserver/PointerCapture，Task 1 创建并在 vite.config.ts 注册）
  # Vitest 默认 node 环境，组件测试文件首行 `// @vitest-environment jsdom`
  e2e/                                    # Playwright E2E 测试
  examples/                               # 三种策略形态样例生成脚本与真实 mb 回测只读适配示例
```

---

### Task 1: 工程脚手架、共享类型、路径/日期代码/前复权纯函数

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsup.config.ts`, `vite.config.ts`, `bin/back-render.mjs`, `index.html`, `src/web/main.tsx`（本任务先建最小占位，Task 10 替换）, `src/web/index.css`（本任务建空文件，Task 10 填样式）, `src/shared/types.ts`, `src/shared/paths.ts`, `src/shared/dateCode.ts`, `src/shared/qfq.ts`, `tests/setup.ts`, `tests/shared.test.ts`, `src/cli/index.ts`（本任务建导出 `runCli` 的最小占位以便 `tsup` 可打包，Task 6 替换完整实现）

**Interfaces:**
- Consumes: 无（首任务）。
- Produces（后续所有任务依赖这些确切签名）:
  - `resolvePaths(env?: NodeJS.ProcessEnv): ResolvedPaths`（`ResolvedPaths = { home: string; runsDir: string; cacheDir: string; configDir: string; configFile: string; runsIndexFile: string; marketCacheFile: string; serverJson: string; serverLog: string }`）。
    - 未设 `BACK_RENDER_HOME`：`runsDir = ~/.back-render/runs`、`cacheDir = ~/.cache/back-render`、`configDir = ~/.config/back-render`、`configFile = configDir/config.json`。
    - 设了 `BACK_RENDER_HOME = H`：`home = H`、`runsDir = H/runs`、`cacheDir = H/cache`、`configDir = H`、`configFile = H/config.json`。
    - `runsIndexFile = cacheDir/runs-index.json`、`marketCacheFile = cacheDir/market_cache.sqlite`、`serverJson = cacheDir/server.json`、`serverLog = cacheDir/server.log`。
  - `resolveDistFile(rel: string): string`（同定义于 `src/shared/paths.ts`，供 daemon 找 `cli.js`、worker 找 `prewarm-worker.js`、server 找 `web/index.html` 统一使用）：① 取当前模块目录 `here = path.dirname(fileURLToPath(import.meta.url))`，若 `path.basename(here) === 'dist'` 且 `fs.existsSync(path.join(here, rel))` 返回该绝对路径（打包后 `dist/cli.js` 内 `here` 即 `dist`）；② 否则从 `process.cwd()` 与 `here` 各自向上逐级查找同时含 `package.json` 与 `dist/<rel>` 的目录，返回 `<root>/dist/<rel>`；③ 找不到抛中文错 `未找到构建产物 dist/${rel}，请先运行 pnpm build`。
  - `normalizeDate(v: unknown): string | null`（统一 `'YYYY-MM-DD'`；无法解析返回 `null`）。
  - `normalizeCode6(v: unknown): string`（按 spec §4.2.3 提取数字补零到 6 位；`isBoardCode(code: string): boolean` 判 `/^(881|885)\d{3}$/`）。
  - `indexAtOrBefore(dates: string[], date: string): number`（升序数组二分找最后一个 `dates[i] <= date` 的下标，全大于则 `-1`）。
  - `alignSeriesByDate(targetDates: string[], sourceDates: string[], values: (number | null)[]): (number | null)[]`（按日期字符串 Map 对齐，缺失位置填 `null`）。
  - `computeQfqSeries(bars: KBar[]): { factorNorm: (number | null)[]; qfqBars: KBar[] }`（按 spec §6.4 正确方向 `factorNorm[i] = ratioLast / ratio[i]` 计算，输入数组元素 `date/open/high/low/close/volume/amount/preclose` 原样映射到 `bars` 等长；`volume` 在 qfqBars 中除以 `factorNorm`；`preclose` 在 `qfqBars` 中乘 `factorNorm`（`qfqPreclose[i] = preclose[i] * factorNorm[i]`，使 qfq 振幅 `(H-L)/preclose` 与 raw 完全相等））。
  - `src/shared/types.ts` 完整定义：`AssetKind, KlineKind, Role, SourceSpec, DataSourcesMap, MetricItem, PlanMeta, Manifest, DailyRow, FactorMap, PositionItem, PositionSnapshot, CandidateItem, CandidateSnapshot, EventSide, ReplayEvent, Trade, KBar, KlinePayload, MarketDailyRow, MarketPayload`（字段与 spec §5.1–5.2、§6.3 一致；`Manifest` 含 `generator: 'back-render'`、`schemaVersion: 1`、`normalized: true`、`startDate: string`、`endDate: string`（截断后全部方案 daily 的最早/最晚日期，`endDate === dataEndDate`）、`badges?: string[]`、`klineIndex?: Record<string, { name: string; startDate: string; endDate: string; file: string }>`（key 固定 `` `${kind}:${code}` ``，`file` 为 `"data/kline/<kind>_<code>.js"`）；`Trade` 字段严格按 spec §5.2 白名单 `{ id?: string; type?: 'stock'|'board'; code: string; name?: string; buyDate: string; sellDate?: string|null; buyPrice?: number|null; sellPrice?: number|null; shares?: number|null; pnlNet?: number|null; retNet?: number|null; divCash?: number|null; holdDays?: number|null; exitReason?: string|null; sectorCode?: string; sectorName?: string }`（`exitReason` 清洗跨期时置 `null` 故类型含 `null`）；`KlinePayload` 形如 `{ kind: KlineKind; code: string; name: string; dates: string[]; bars: KBar[]; extra?: { score?: (number | null)[]; rank?: (number | null)[] } }`，其中 `bars` 与 `dates` 等长对齐且 `bars[i]` 非 null、`bars[i].date === dates[i]`（即 `bars` 只含有行情的交易日，停牌日不在 `dates` 中，通过 `indexAtOrBefore` 查最近 bar），`extra.score/rank` 若存在则与 `dates` 等长；`MarketPayload` 形如 `{ dates: string[]; hs300Close: (number|null)[]; hs300Pct: (number|null)[]; shIndexClose: (number|null)[]; shIndexPct: (number|null)[]; totalAmt: (number|null)[]; mainAmt: (number|null)[]; upCnt: (number|null)[]; downCnt: (number|null)[]; partial: boolean }`）。

- [ ] **Step 1: 初始化工程配置并写失败测试 `tests/shared.test.ts`**

  初始化依赖（在 `back_render` 执行，`export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 防任何浏览器下载）：`package.json` 写入 `scripts`：`"build": "tsup"`（本任务阶段值，Task 11 扩展为 `"tsup && node scripts/build-web.mjs"`）、`"typecheck": "tsc --noEmit"`、`"test": "vitest run"`、`"test:e2e": "playwright test"`；先安装核心开发依赖 `typescript tsup vite @vitejs/plugin-react vitest jsdom @testing-library/react @testing-library/jest-dom @types/react @types/react-dom @types/node commander csv-parse react react-dom antd @ant-design/icons dayjs`，DuckDB 驱动 `@duckdb/node-api` 先放 `optionalDependencies`（版本 `1.5.4-r.1` 或与 spec §3.4 兼容的 `1.5.x`），Playwright 放 `devDependencies`（`"@playwright/test": "^1.50.0"`，确保支持 `page.clock`；运行时用 `executablePath` 指向本机 Chrome 不下载浏览器）。安装命令用 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install`（若 `@duckdb/node-api` 下载失败但网络受限，后续 DuckDB 测试按文件存在/包可加载动态 skip）。

  写 `tests/shared.test.ts`（关键断言如下，其余常规用例补齐）：
  ```ts
  import { describe, it, expect } from 'vitest';
  import { resolvePaths } from '../src/shared/paths';
  import { normalizeDate, normalizeCode6, indexAtOrBefore, alignSeriesByDate } from '../src/shared/dateCode';
  import { computeQfqSeries } from '../src/shared/qfq';

  it('resolvePaths respects BACK_RENDER_HOME and defaults', () => {
    const p = resolvePaths({ BACK_RENDER_HOME: '/tmp/brh' } as any);
    expect(p.runsDir).toBe('/tmp/brh/runs');
    expect(p.cacheDir).toBe('/tmp/brh/cache');
    expect(p.configFile).toBe('/tmp/brh/config.json');
  });
  it('normalizeCode6 preserves leading zeros and normalizeDate handles timestamps', () => {
    expect(normalizeCode6(1)).toBe('000001');
    expect(normalizeCode6('sz.000001')).toBe('000001');
    expect(normalizeCode6('600000.SH')).toBe('600000');
    expect(normalizeDate('2023-01-05 00:00:00')).toBe('2023-01-05');
    expect(normalizeDate('20230105')).toBe('2023-01-05');
  });
  it('indexAtOrBefore never falls back to last bar on suspension or pre-listing', () => {
    const ds = ['2023-01-03', '2023-01-04', '2023-01-06'];
    expect(indexAtOrBefore(ds, '2023-01-04')).toBe(1);
    expect(indexAtOrBefore(ds, '2023-01-05')).toBe(1); // 停牌日回退 01-04，绝不返回 2
    expect(indexAtOrBefore(ds, '2023-01-01')).toBe(-1);  // 上市前返回 -1
    expect(alignSeriesByDate(['2023-01-04', '2023-01-05'], ['2023-01-05'], [9])).toEqual([null, 9]);
  });
  it('computeQfqSeries gives true ex-dividend return (+5.56%) not inverted crash', () => {
    const bars = [
      { date: '2023-07-20', open: 9.8, high: 10.2, low: 9.7, close: 10, volume: 1000, amount: 1e7, preclose: 9.9 },
      { date: '2023-07-21', open: 9.1, high: 9.6, low: 9.0, close: 9.5, volume: 2000, amount: 1.9e7, preclose: 9 },
    ];
    const { factorNorm, qfqBars } = computeQfqSeries(bars);
    expect(factorNorm[0]).toBeCloseTo(0.9, 8);
    expect(factorNorm[1]).toBeCloseTo(1, 8);
    expect(qfqBars[0].close!).toBeCloseTo(9.0, 8);
    expect(qfqBars[1].close!).toBeCloseTo(9.5, 8);
    expect(qfqBars[1].close! / qfqBars[0].close! - 1).toBeCloseTo(9.5 / 9 - 1, 8);
    expect(qfqBars[0].volume).toBeCloseTo(1000 / 0.9, 4);
    expect(qfqBars[0].preclose!).toBeCloseTo(9.9 * 0.9, 10);
    expect(qfqBars[1].preclose!).toBeCloseTo(qfqBars[0].close!, 10); // 恒等：除息日 qfqPreclose == 前一日 qfqClose
    const rawAmp0 = (bars[0].high - bars[0].low) / bars[0].preclose;
    const qfqAmp0 = (qfqBars[0].high! - qfqBars[0].low!) / qfqBars[0].preclose!;
    expect(qfqAmp0).toBeCloseTo(rawAmp0, 10); // 前复权下振幅不失真
  });
  ```

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/shared.test.ts`
  Expected: FAIL（`src/shared/*` 模块不存在）。

- [ ] **Step 3: 实现 `types.ts` / `paths.ts` / `dateCode.ts` / `qfq.ts` 与 `bin/back-render.mjs`、`tsup.config.ts`、`tsconfig.json`、`vite.config.ts`**

  - 严格按上方 `Interfaces` 中的签名实现。
  - `computeQfqSeries` 实现 spec §6.4 算法：`ratio[i] = ratio[i-1] * factorStep(i)`（`factorStep(i) = preclose[i]/prevValidClose` 当两者 `>0` 且 `bars[i].close != null` 时更新 `prevValidClose`；`close==null` 行 `ratio` 沿用前值、`qfqBars[i]` 各 OHLC 与 `preclose` 保持 `null`、`volume` 保持原值或 `null`），`ratioLast` 取最后一个有效 close 位置的 `ratio`（空序列或全 null close 时 `ratioLast=1`），`factorNorm[i] = ratioLast / ratio[i]`，`qfq = raw * factorNorm`，`qfqBars[i].preclose = rawPreclose * factorNorm`（`volume = rawVolume / factorNorm`，`amount/turn/date` 不变）。
  - `tsconfig.json`：`compilerOptions` 含 `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, `strict: true`, `resolveJsonModule: true`, `esModuleInterop: true`, `skipLibCheck: true`, `noEmit: true`, `types: ["node"]`；`"include": ["src", "tests", "e2e", "*.config.ts"]`，`"exclude": ["node_modules", "dist"]`。
  - `vite.config.ts` 一次写全（后续任务不再改 `test` 配置）：使用 `import { defineConfig } from 'vitest/config'` 与 `import react from '@vitejs/plugin-react'`，配置 `plugins: [react()]`, `base: './'`，`build: { outDir: 'dist/web', cssCodeSplit: false, rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'assets/app.js' } } }`，`test: { environment: 'node', setupFiles: ['./tests/setup.ts'], exclude: ['e2e/**', 'node_modules/**', 'dist/**'] }`。
  - `index.html`：`<div id="root"></div><script type="module" src="/src/web/main.tsx"></script>`（源码开发入口，最终产物由 Task 11 转为内联 IIFE）。占位 `src/web/main.tsx` 只 `import { createRoot } from 'react-dom/client'` 渲染 `<div />`（本任务不 import 尚不存在的 `App`）。`src/web/index.css` 建空文件。
  - `tests/setup.ts`（本任务创建，Task 8/9/10 的 jsdom 组件测试直接可用）：若 `!window.matchMedia` 或统一覆盖为返回 `{ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }` 的函数（TS 用 `as any`）；设置 `(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }`；在 `Element.prototype` 上补 `setPointerCapture`/`releasePointerCapture`/`hasPointerCapture`（若不存在则赋值空函数/`() => false`）；`window.scrollTo = (() => {}) as any`。
  - `bin/back-render.mjs`：首行 `#!/usr/bin/env node`；`process.removeAllListeners('warning')`（已实测 stderr 为 0 字节不污染 JSON）后 `const { runCli } = await import('../dist/cli.js'); await runCli(process.argv.slice(2)).catch(e => { console.error(e?.message || e); process.exitCode = 1; });`，并 `chmod +x bin/back-render.mjs`。`tsup.config.ts` 本任务先写基础 `defineConfig({ entry: { cli: 'src/cli/index.ts' }, format: ['esm'], platform: 'node', target: 'node22', outExtension: () => ({ js: '.js' }), external: ['node:sqlite', '@duckdb/node-api'] })``src/cli/index.ts` 本任务写最小占位 `export async function runCli(_argv: string[]): Promise<void> { throw new Error('cli not implemented yet (Task 6)'); }`（Task 6 替换），因此本任务执行 `pnpm exec tsup` 也能成功产出 `dist/cli.js`。

- [ ] **Step 4: 运行测试与类型检查确认通过**

  Run: `pnpm vitest run tests/shared.test.ts && pnpm typecheck`
  Expected: PASS，typecheck 0 error。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test && pnpm typecheck`
  Expected: 全量 Vitest PASS（当前只有 `tests/shared.test.ts`）且 typecheck 0 error；未执行任何 git 命令。

---

### Task 2: 技术指标纯函数库（`src/indicators/`）

**Files:**
- Create: `src/indicators/types.ts`, `src/indicators/math.ts`, `src/indicators/registry.ts`, `tests/indicators.test.ts`, `scripts/verify-indicators.py`

**Interfaces:**
- Consumes: Task 1 的 `KBar` 类型（`src/shared/types.ts`）。
- Produces（Task 8/10 前端指标展示依赖）:
  - `src/indicators/types.ts`：
    ```ts
    export type IndicatorId = 'ma' | 'ema' | 'boll' | 'vol' | 'amt' | 'turn' | 'macd' | 'kdj' | 'rsi' | 'wr' | 'cci' | 'bias' | 'atr' | 'atrp' | 'amp' | 'bscore' | 'brank';
    export interface ParamDef { k: string; label: string; def: number; min?: number; step?: number }
    export interface IndicatorLine { label: string; values: (number | null)[]; color: string; width?: number }
    export type DomainKind = 'auto' | 'zero' | 'zeroSym' | 'fixed' | 'kdj' | 'rank';
    export interface IndicatorRenderSpec {
      id: IndicatorId; kind: 'main' | 'sub'; nd: number; unit?: string;
      domain: DomainKind; dMin?: number; dMax?: number; invertY?: boolean;
      title: string; lines: IndicatorLine[];
      bars?: { values: (number | null)[]; byCandle?: boolean; fixedColor?: string };
      band?: { up: (number | null)[]; dn: (number | null)[]; fill: string };
      refs?: { v: number; label?: string }[];
    }
    export interface IndicatorDef {
      id: IndicatorId; kind: 'main' | 'sub'; name: string; short: string;
      cat: 'overlay' | 'vol' | 'osc' | 'risk' | 'board'; sectorOnly?: boolean;
      desc: string; params: ParamDef[];
      compute(bars: (import('../shared/types').KBar | null)[], params: Record<string, number>, extra?: { score?: (number | null)[]; rank?: (number | null)[] }): Omit<IndicatorRenderSpec, 'id' | 'kind' | 'title'>;
    }
    ```
  - `INDICATOR_DEFS: IndicatorDef[]`（严格只含 spec §7.5 白名单 id：`ma, ema, boll, vol, amt, turn, macd, kdj, rsi, wr, cci, bias, atr, atrp, amp` 共 15 个通用 + `bscore, brank` 2 个 `sectorOnly`）。
  - `MAIN_OVERLAY_IDS: IndicatorId[] = ['ma', 'ema', 'boll']`
  - `defaultIndicatorParams(id: IndicatorId): Record<string, number>`
  - `computeIndicator(id: IndicatorId, bars: (KBar | null)[], params?: Record<string, number>, extra?: { score?: (number | null)[]; rank?: (number | null)[] }): IndicatorRenderSpec`（内部找到 `def` 后调用 `def.compute(bars, params ?? defaultIndicatorParams(id), extra)` 并补上 `id/kind/title`；若 `extra` 未传则补默认全 `null` 数组传给 `bscore/brank`）（`title` 按参数生成，如 `MACD(12,26,9)`、`RSI14`、`KDJ(9)` 或 `KDJ(9,3,3)`——默认 KDJ params 只需 `n` 默认 9 或带 `m1,m2` 保持标题一致，统一 KDJ params `[n=9, m1=3, m2=3]` 使标题为 `KDJ(9,3,3)`；`ma`/`ema` 标题用短名 `MA`/`EMA`；返回所有 `values` 数组长度严格等于 `bars.length`）。
  - 所有 `IndicatorDef` 的 `name`/`short`/`desc` 文案**不得包含「因子」二字**（spec §9.2 #7 要求指标库弹层文本不含「因子」）。
  - 颜色固定：`MA`/`EMA` 线色依次 `['#338ced','#e76624','#00a888','#d28e05']`；`MACD` DIF `#338ced`、DEA `#e76624`，正柱 `#f04b5f` 负柱 `#16b876`（在 `bars` 里 `byCandle: false`，由渲染器按值正负着色）；`VOL` 柱 `byCandle: true` + 均量线 `#d28e05`；`KDJ` K/D/J 用 `#338ced/#e76624/#00a888`。

- [ ] **Step 1: 写指标对拍生成脚本与失败单测 `tests/indicators.test.ts`**

  写 `scripts/verify-indicators.py`（只读 `sys.path.insert(0, '/Users/admin/WorkSpace/quant-trading')` 后 `from sector_rotation_research import tech_indicators as ti`，用本机 `python3` 运行——已实测 `python3` 为 3.13.13 且带 `pandas 3.0.3` 可直接 import 成功）。**本计划已用该脚本跑出精确黄金数值，测试直接硬编码下列黄金值，单测运行时不依赖 Python**：

  写 `tests/indicators.test.ts`（`// @vitest-environment node` 或不写默认即 node）关键断言：
  - `sma([1,2,3,4,5], 3)` 得 `[null, null, 2, 3, 4]`。
  - **`wilder` null 语义（对齐 Python `_wilder_series`，种子后 null 延续前值而非输出 null）**：构造长度 35 序列 `arr = Array.from({length: 35}, (_, i) => (i === 0 || i === 15 || i === 22) ? null : 10 + i * 0.3)`，调用 `wilder(arr, 5)`（从 `math.ts` 导出）断言：
    - `w.slice(0, 5)` 全为 `null`（第 5 个非 null 值在下标 5，种子在此处才出现）；
    - `w[5]`、`w[14]`、`w[15]`、`w[16]`、`w[22]`、`w[23]`、`w[34]` 分别 `toBeCloseTo`（容差小数位 5）`10.9, 13.080531, 13.080531, 13.424425, 15.042467, 15.413974, 18.975431`（注意 `w[15]` 与 `w[22]` 对应输入为 `null`，**输出必须等于前值 `13.080531`/`15.042467`**，这是抓出「错误输出 null」实现的关键断言）。
  - `boll`（参数 `n=20, k=2`）中轨等于 20 日均线、上下轨间距为 `4 * std(ddof=1)`（用等差序列 `[1..30]` 手算标准差断言容差 `1e-8`）。
  - `computeIndicator('macd', bars, { fast: 6, slow: 13, sig: 5 })` 标题为 `'MACD(6,13,5)'`；默认参数标题为 `'MACD(12,26,9)'`；输出含 `lines`（DIF/DEA）与 `bars` 且柱值等于 `2*(DIF-DEA)`。
  - **RSI14 / ATR14 / CCI14 真实 Python 对拍黄金值**：构造 40 根 bars：`close[i] = 10 + 0.18*i + Math.sin(i*0.7)*0.6`，`open = close`，`high = close + 0.3`，`low = close - 0.3`，`preclose = i === 0 ? close : prevClose`，`volume = 1000 + i*10`。
    - `rsi`（`computeIndicator('rsi', bars)`）`lines[0].values` 在下标 `[14, 15, 25, 39]` 依次 `toBeCloseTo`（3 位小数）`78.4165, 75.8349, 76.3815, 85.6071`；下标 `0..13` 为 `null`；`domain === 'fixed'`, `dMin === 0`, `dMax === 100`。
    - `atr`（`computeIndicator('atr', bars)`）`lines[0].values`（或首条输出线，统一 `lines[0]` 为主输出线）在下标 `[13, 14, 25, 39]` 依次 `toBeCloseTo`（3 位小数）`0.6753, 0.6699, 0.6618, 0.6844`；下标 `0..12` 为 `null`。
    - `cci`（`computeIndicator('cci', bars)`）`lines[0].values` 在下标 `[13, 14, 25]` 为 `null`（首值在下标 26），在下标 `[26, 27, 39]` 依次 `toBeCloseTo`（3 位小数）`57.9421, 83.0998, 83.0598`。
    - `brank` 的 `invertY === true`、`domain === 'rank'`。
  - **全序列因果 warmup 不变性（原写法 bars 与 slice(0,200) 相同属恒真，已修正）**：构造长度 **300** 的固定 bars，`full = computeIndicator('macd', bars)`、`part = computeIndicator('macd', bars.slice(0, 200))`，断言 `full.lines` 中每条线 `values[i]` 在 `i ∈ [120, 200)` 与 `part.lines` 对应线 `values[i]` 全部 `toBeCloseTo(v, 8)`（左侧 200 根完全相同则历史指标不受右侧 100 根「未来」bar 影响）；同样对 `'ma'` 断言 `toBeCloseTo(v, 12)`。组件只许传完整 `payload.bars` 算指标再按窗口画，此测试与 Task 8 图例数值断言共同锁死。
  - **严格白名单与文案**：`expect(INDICATOR_DEFS.map(d => d.id)).toEqual(['ma','ema','boll','vol','amt','turn','macd','kdj','rsi','wr','cci','bias','atr','atrp','amp','bscore','brank'])`（严格相等、顺序一致共 17 项）；前 15 项 `sectorOnly` 不为 true，后 2 项 `sectorOnly === true`；所有 `d.name + d.short + d.desc` 不含 `'因子'`；`bars` 元素含 `null` 时各指标不抛错且返回数组长度等于 `bars.length`。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/indicators.test.ts`
  Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `math.ts` 与 `registry.ts`**

  - 按 spec §8 逐条实现公式。处理 `KBar | null` 序列：提取 `close/high/low` 时 `null` bar 映射为 `null`；`KDJ` 的 `HHV/LLV` 只在非 null 值上取滚动极值（窗口内非 null 值数 >0 即可，前 8 日窗口不足 9 日时用可得窗口最高最低，与 spec §8 一致）；`RSV` 当 `HHV == LLV` 时取 `50`；`K` 初值 `50`、`D` 初值 `50`，之后 `K = (2*prevK + RSV)/3`、`D = (2*prevD + K)/3`、`J = 3*K - 2*D`（RSV 为 null 位置 K/D 延续前值）。
  - `wilder(arr, n)` 严格按上方测试锁定的语义实现（种子前 `null`，种子均值在种子下标输出，之后非 null 更新 `prev`、null 不更新 `prev`，该位置一律输出 `prev`）。`EMA` 以首个非 null 值为种子，遇 `null` 输入时该位置输出前一个有效 EMA 值（首个有效值前输出 `null`）；`SMA` 当窗口内非 null 数 `< n` 输出 `null`；`RSI`/`ATR`/`CCI` 按 spec §8（已同步修正）逐条对齐上述黄金值。每条指标的 `lines` 第一条固定放主输出线（如 RSI/ATR/CCI 的单线），保证测试 `lines[0]` 索引稳定。
  - `VOL`/`AMOUNT`/`换手率` 使用原始 `bars[i].volume`/`amount`（不随 qfq 变）；价格类指标（`ma`/`ema`/`boll`/`macd`/`kdj`/`rsi`/`wr`/`cci`/`bias`/`atr`/`atrp`/`amp`）由调用方传入什么 bars（raw 或 qfq）就算什么，`computeIndicator` 内部不做复权（保持纯函数无副作用）。
  - `bscore`/`brank` 从 `extra.score`/`extra.rank` 读取（与 `bars` 等长，若未传则全 `null` 数组）。

- [ ] **Step 4: 运行测试与类型检查**

  Run: `pnpm vitest run tests/indicators.test.ts tests/shared.test.ts && pnpm typecheck`
  Expected: 全部 PASS。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm vitest run`
  Expected: 当前全部测试通过（无 git 操作）。

---

### Task 3: 规范化流水线与 CSV 导入（`src/normalize/`）

**Files:**
- Create: `src/normalize/fields.ts`, `src/normalize/positions.ts`, `src/normalize/normalize.ts`, `src/normalize/csv.ts`, `src/shared/snapshots.ts`, `tests/normalize.test.ts`

**Interfaces:**
- Consumes: Task 1 `types.ts`、`dateCode.ts`、`paths.ts`（`resolvePaths`）。
- Produces（Task 6 CLI 依赖）:
  - `normalizePayload(raw: Record<string, any>, opts?: NormalizeOptions): NormalizedBundle`（**纯内存函数，不写磁盘、不查数据库**）。
    - `NormalizeOptions = { runId?: string; planId?: string; planLabel?: string; title?: string; initCash?: number; dataEndDate?: string; dataSources?: DataSourcesMap; colMap?: Record<string, string>; runDir?: string }`
    - `NormalizedBundle = { manifest: Manifest; files: Record<string, unknown>; warnings: string[]; startDate: string; endDate: string }`（`files` 的 key 为相对 run 目录路径：每个方案**固定写出全部 5 个文件** `daily/<fileKey>.json`、`positions/<fileKey>.json`、`candidates/<fileKey>.json`、`events/<fileKey>.json`、`trades/<fileKey>.json`（无对应数据写 `[]` 保证路径可预测），外加可选 `klines/<kind>_<code>.json`；`manifest.plans` 每项含 `fileKey`；`manifest.startDate`/`manifest.endDate` 写入截断后全部方案 `daily` 的最早/最晚日期，`manifest.endDate === manifest.dataEndDate`）。
  - `compressPositions(dailyDates: string[], inputPositions: any[] | undefined): PositionSnapshot[]`（先展开为每日完整列表，再按 spec §4.2.2 无损业务字段签名压成稀疏快照；落盘项**不含 `close`/`pnlPct`**）。
  - `src/shared/snapshots.ts`（纯 TS 零 Node 依赖，Node 与浏览器共用，本任务创建，Task 10 前端直接从本文件 import）：导出 `positionsAtDate(snapshots: PositionSnapshot[], date: string): PositionItem[]` 与 `candidatesAtDate(snapshots: CandidateSnapshot[], date: string): CandidateItem[]`（均二分找最后一个 `snapshot.date <= date` 的快照并返回其 `items` 数组（无则 `[]`），早于首日或空数组返回 `[]`）。`src/normalize/positions.ts` 从 `../shared/snapshots` 导入并 re-export `positionsAtDate` 以保持本任务测试导入路径简洁。
  - `compressCandidates(dailyDates: string[], inputCandidates: any[] | undefined): CandidateSnapshot[]`（签名含 `type, code, name, score, rank, factors`）。
  - `derivePositionsFromTrades(dailyDates: string[], trades: Trade[]): PositionItem[][]`（返回与 `dailyDates` 等长的每日持仓数组，供 `compressPositions` 复用；**按 `type:code` 合并同日同标的**落实 Review Focus #5：`shares` 可求和时求和、非数字时置 `null`，`costPrice` 取最新买入成交价或成交量加权均价——简单明确规则：同日同标的净持股变动按笔处理，按时间顺序遍历 trades 区间起点加 `shares`、终点（`sellDate`）减 `shares` 合并同一 `(date, type, code)` 的所有增减量后应用到前一日股数上，负股数夹紧为 0 并写 warning（由调用方收集））。为简单可靠，签名定义为 `deriveDailyPositions(dailyDates: string[], trades: Trade[]): { dailyItems: PositionItem[][]; warnings: string[] }`，用「事件差分法」（在每个日期汇总 `sharesDelta` 与买卖价格后更新当前持仓 Map）保证同一日 `(type, code)` 绝不重复、股数 `>= 0`。
  - `writeNormalizedRun(bundle: NormalizedBundle, targetDir: string): Promise<string>`：执行 spec §5.3 目录安全红线与同级临时目录原子交换（**只要 `targetDir` 已存在但无合法 `manifest.json`（含空目录）即拒绝**，抛中文错误 `拒绝覆盖非 back-render 目录: ...`），返回绝对 `runDir`。
  - `loadCsvRows(file: string, colMap?: Record<string, string>): Record<string, any>[]`（用 `csv-parse/sync`，`columns: true`, `skip_empty_lines: true`, `trim: true`）。
  - `payloadFromCsvFiles(args: { nav: string; trades?: string; positions?: string; events?: string; candidates?: string; colMap?: Record<string,string>; planId?: string; navIsUnit?: boolean }): Record<string, any>`（CSV → 标准 `RawInputPayload`）。

- [ ] **Step 1: 写失败测试 `tests/normalize.test.ts`**

  覆盖 spec §9.1.1 全部断言与 Review Focus #5。关键测试直接写成以下两个独立 `it`（互不含糊断言）：

  ```ts
  it('factors changing every day produces one snapshot per distinct day and restores losslessly', () => {
    const pos: any[] = [];
    for (let i = 0; i < 10; i++) {
      pos.push({ date: `2023-01-${String(i + 2).padStart(2, '0')}`, code: 1, shares: 100,
        statusNote: i >= 4 ? '明日拟卖' : '持有', factors: { 得分: i }, close: 10 + i, pnlPct: i / 100 });
    }
    const dates = pos.map(p => p.date);
    const snaps = compressPositions(dates, pos);
    expect(snaps.length).toBe(10); // factors 每天变 -> 每天都是新签名
    for (const d of dates) {
      const got = positionsAtDate(snaps, d);
      const rawRow = pos.find(p => p.date === d)!;
      expect(got).toHaveLength(1);
      expect(got[0].statusNote).toBe(rawRow.statusNote);
      expect(got[0].factors).toEqual(rawRow.factors);
      expect((got[0] as any).close).toBeUndefined();
      expect((got[0] as any).pnlPct).toBeUndefined();
    }
  });

  it('constant factors with statusNote change on day 5 compresses to 2 snapshots', () => {
    const dates = Array.from({ length: 10 }, (_, i) => `2023-02-${String(i + 1).padStart(2, '0')}`);
    const pos = dates.map((date, i) => ({ date, code: 600000, shares: 100,
      statusNote: i >= 4 ? '明日拟卖' : '持有', factors: { 得分: 7 } }));
    const snaps = compressPositions(dates, pos);
    expect(snaps.length).toBe(2);
    expect(positionsAtDate(snaps, dates[3])[0].statusNote).toBe('持有');
    expect(positionsAtDate(snaps, dates[4])[0].statusNote).toBe('明日拟卖');
    expect(positionsAtDate(snaps, '2023-01-31')).toEqual([]); // 早于首个快照日
  });
  ```

  必须包含的测试清单：
  1. `deriveDailyPositions` 对**同日同代码两笔买入各 100 股**（或先卖 100 再买 200）返回当日 `items` 中 `600000` 只出现 **1 次** 且 `shares` 为非负（Review Focus #5）。
  2. `type` 推断：`code: '881140'` 无 `type` 时推断为 `'board'` 且 `manifest.layers.sector === true`、`stock` 视数据有无判定；`000001` 推断为 `'stock'`。
  3. 多方案输入：`byPlan: { P1: { daily: [...] }, P3: { daily: [...] } }` 与内嵌 `daily` 行带 `positions/events/top_ind`（模拟 `daily_snapshots` 风格）都生成两个方案的 `files`，`manifest.plans` 长度为 2 且各有 `fileKey`；`top_ind` 被拆成 `candidates` 中 `type: 'board'` 的条目。
  4. `dataEndDate` 显式 `'2022-06-30'` 而 `daily` 到 `'2022-07-15'`：所有文件（`daily/positions/events/candidates` 及 `manifest.sectorScores.dates`）日期均 `<= '2022-06-30'`，且 `manifest.startDate` 等于截断后首日、`manifest.endDate === '2022-06-30'`；对三笔 trade 分别断言：① `buyDate <= '2022-06-30'` 但带完整未来卖出字段（`sellDate: '2022-07-05', sellPrice: 12.3, pnlNet: 500, retNet: 0.05, exitReason: '未来止损', divCash: 88, holdDays: 99`）→ 这 7 个字段全部 `toBeNull()`（`toBeNull()` 数组逐个或 `for (const k of [...]) expect(t[k]).toBeNull()`）；② `sellDate: null` 但脏输入带 `sellPrice: 9.9, exitReason: '脏值'` → 同样全部清空为 `null`；③ 正常在 `2022-06-30` 前平仓的交易保留原 `sellPrice/pnlNet/exitReason/divCash/holdDays` 不动；④ 若输入 trade 对象带额外原始键 `sell_amount: 12345`、`stamp_tax: 12`，落盘 trade 对象中这两个键 `undefined`（只保留白名单字段）。
  5. 单位净值：`payloadFromCsvFiles` 或 `normalizePayload` 接收 `{ nav: [...] }`（CSV 列名 `nav`）未给 `initCash` 时 `manifest.initCash === 1_000_000` 且 `daily[0].equity` 为 `nav[0]*1_000_000`；金额列 `equity` 未给 `initCash` 时 `initCash === daily[0].equity`。
  6. `writeNormalizedRun` 用 `fs.mkdtempSync(path.join(os.tmpdir(), 'br-test-'))`：对已存在的普通非空目录**以及已存在的空目录**均抛错拒绝，且目录内原文件内容不变（空目录仍为空、未被删改）；对已写入过一次的本工具目录再次写同路径成功原子替换（读取新文件内容已更新）。
  7. 停牌日/字段别名 snake_case `buy_date`、`buy_fill_price`、`ind_code` 正确映射。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/normalize.test.ts`
  Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `fields.ts` / `positions.ts` / `normalize.ts` / `csv.ts`**

  实现要点：
  - `normalizePayload` 流程固定顺序：输入结构归并（`byPlan` / 平铺 `plan` 分组 / 单方案 / 内嵌 `positions, events, top_ind` 拆分）→ 每行字段别名映射 → 日期/代码/`type` 归一（NaN/Infinity 转 null）→ `daily` 按 `date` 排序去重（同日重复保留最后一条并 warning）→ 计算全局 `maxDailyDate` 与最终 `dataEndDate` → **按 `dataEndDate` 全量截断各数组与 `sectorScores`（按索引掩码裁剪 `values`）与 `benchmarks`；`trades` 过滤 `buyDate <= dataEndDate` 并对 `sellDate == null || sellDate > dataEndDate` 的记录将 `sellDate/sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 全部置 `null`；trades 落盘对象仅映射 spec §5.2 白名单字段（`FIELD_ALIASES` 中 trades 的目标键白名单），原始多余列如 `sell_amount/stamp_tax` 不进入输出对象** → 生成稀疏 `positions`/`candidates`（显式 `positions` 优先，否则从 `trades` 推导）→ 组装 `layers`（`raw.layers.sector ??` 推断）与 `plans`/`fileKey` → `manifest.initCash` 按单位净值/金额规则单向确定 → 计算 `sectorUniverse`（输入有则保留，无且 `sectorScores` 有则 `{code, name: 输入名称或 code}`）与 `klines` 截断文件（key `klines/<kind>_<code>.json`）→ 计算截断后全部方案 `daily` 的 `minFirstDate` 与 `maxLastDate`（`endDate = dataEndDate`），写入 `manifest.startDate = minFirstDate`、`manifest.endDate = maxLastDate` → 输出 `{ manifest: { ...m, schemaVersion: 1, generator: 'back-render', normalized: true, startDate: minFirstDate, endDate: maxLastDate }, files, warnings, startDate: minFirstDate, endDate: maxLastDate }`。
  - `fileKey` 规则：`/^[A-Za-z0-9_-]+$/` 直接用 `planId`，否则映射 `plan1, plan2...`，保证互不重复。
  - `writeNormalizedRun` 按 spec §5.3 安全红线检查（任何已存在但无合法 `manifest.json` 的目录包括空目录一律拒绝）：写临时目录 `dirname(targetDir)/.tmp-<base>-<rand>`（写 `manifest.json` 与 `files` 全部子文件）→ 若 `targetDir` 已存在先 rename 到同级 `.bak-<rand>` → rename 临时目录为 `targetDir` → 删备份（出错回滚 rename）。校验目标非空非本工具目录在写临时目录之前做，避免半途污染。
  - `csv.ts` 使用 `csv-parse/sync`（已装依赖），`payloadFromCsvFiles` 把 CSV 行转成对应数组并把 `navIsUnit` 或列名 `nav` 标记进 payload（如传 `nav` 字段而非 `equity` 字段交给 normalizer 判定单位净值），`--col-map` 在 `mapRowFields` 之前先按 `colMap` 重命名原始列名。

- [ ] **Step 4: 运行测试与类型检查确认通过**

  Run: `pnpm vitest run tests/normalize.test.ts tests/shared.test.ts && pnpm typecheck`
  Expected: 全部 PASS。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全量测试 PASS（无 git 命令，测试临时目录用 `afterEach` 清理）。

---

### Task 4: 数据源驱动（baostock / THS / DuckDB）与配置解析

**Files:**
- Create: `src/datasources/types.ts`, `src/datasources/config.ts`, `src/datasources/baostock.ts`, `src/datasources/ths.ts`, `src/datasources/duckdb.ts`, `src/datasources/factory.ts`, `tests/datasources.test.ts`

**Interfaces:**
- Consumes: `src/shared/types.ts`（`KBar, MarketDailyRow, DataSourcesMap, SourceSpec, Role, Manifest`）与 `paths.ts`（`ResolvedPaths`）。
- Produces（Task 5 与 server 依赖）:
  - `src/datasources/types.ts`：
    ```ts
    export interface StocksDriver {
      type: string;
      sourceKey: string; // type + path + 文件 size/mtime 的哈希（用于缓存隔离）
      getStockKline(code6: string, start: string, end: string, dataEndDate: string): Promise<KBar[]>;
      getMarketDailyOne(date: string, dataEndDate: string): Promise<MarketDailyRow | null>;
      getMarketDailyRange(start: string, end: string, dataEndDate: string): Promise<MarketDailyRow[]>; // 返回 amount 原始元
      isFastFullRange(): boolean; // duckdb 为 true（一次全段窗口聚合 <0.5s），baostock-sqlite 为 false（需分块预热）
    }
    export interface IndicesDriver {
      type: string;
      getIndexKline(indexCode: string, start: string, end: string, dataEndDate: string): Promise<KBar[]>; // indexCode 如 'sh.000300'
    }
    export interface BoardsDriver {
      type: string;
      getBoardKline(boardCode: string, start: string, end: string, dataEndDate: string): Promise<{ name: string; bars: KBar[] } | null>;
      lookupBoardMeta(code: string): { code: string; name: string } | null; // 同步查维表即可
      listSectorUniverse?(): { code: string; name: string }[];
    }
    export interface ResolvedDrivers { stocks: StocksDriver; indices: IndicesDriver; boards: BoardsDriver; dataSources: DataSourcesMap; closeAll(): void }
    ```
    **三个 K 线/宽度查询接口统一返回 `Promise` 的原因**：官方 `@duckdb/node-api` 的 `DuckDBInstance.create`/`connect`/`conn.run`/`getRowObjects` 全部为 `async`（已在 `1.5.4-r.1` `.d.ts` 与真库实测确认）；baostock/THS 虽用同步 `node:sqlite` `DatabaseSync` 也包成 `async` 统一返回 `Promise`，调用方一律 `await`。所有 `getStockKline`/`getMarketDailyOne`/`getMarketDailyRange`/`getIndexKline`/`getBoardKline` 返回的 `KBar.date` 与 `MarketDailyRow.date` 均为 `'YYYY-MM-DD'` 字符串（非 `Date`/`DuckDBDateValue` 对象），数值字段全为 JS `number`（BigInt 已转 Number）。

  - `MarketDailyRow` 字段：`{ date: string; totalAmt: number | null; mainAmt: number | null; upCnt: number | null; downCnt: number | null; flatCnt: number | null }`（这里 `totalAmt/mainAmt` 为**原始元**，由 `market/service.ts` 统一除 `1e8` 转亿元；在类型注释里写清楚）。
  - `resolveDataSources(manifestDs?: DataSourcesMap, cliDs?: DataSourcesMap, paths?: ResolvedPaths): DataSourcesMap`（每个角色按 CLI `cliDs` > `manifestDs` > `configFile.dataSources` > spec §6.1 内置默认两 SQLite 路径解析；返回的三角色均非空）。
  - `openDrivers(manifest: Manifest, paths: ResolvedPaths, cliDs?: DataSourcesMap): Promise<ResolvedDrivers>`（**async 返回 Promise**；校验 `indices`/`boards` 若配 `duckdb` 抛中文配置错误；驱动实例在进程内按解析后的 `type:path` 键复用 Map 缓存，`closeAll(): void` 同步关闭 SQLite 与 DuckDB 连接并清空对应缓存条目，重复调用安全不抛错）。
  - `createStocksDriverBySpec(spec: SourceSpec): Promise<StocksDriver>`（在 `factory.ts` 导出，供 `openDrivers` 内部与 Task 5 worker 预热共同使用；按 `spec.type` 创建 `'baostock-sqlite'` 或 `'duckdb'` 个股驱动，`spec.type === 'duckdb'` 时动态加载 `@duckdb/node-api`）。

- [ ] **Step 1: 写失败测试 `tests/datasources.test.ts`**

  关键测试断言：
  - `resolveDataSources({ stocks: { type: 'duckdb', path: '/tmp/x.duckdb' } })` 时 `stocks` 被覆盖而 `indices`/`boards` 保持默认 baostock/ths 路径；`resolveDataSources` 读临时 `configFile`（构造 `BACK_RENDER_HOME` 临时目录写入 `config.json`）验证优先级 `cli > manifest > configFile > 默认`。
  - **所有驱动查询测试用例写成 `async` 并在每次调用 `getStockKline`/`getMarketDailyOne`/`getMarketDailyRange`/`getIndexKline`/`getBoardKline` 前加 `await`**（忘记 await 会把 Promise 当数组断言导致必挂）。测试结束 `afterAll` 调 `drivers.closeAll()` 确保 vitest 正常退出。
  - Baostock 真实库冒烟（`fs.existsSync` 默认路径才跑，否则 `it.skip`）：
    - `await stocks.getStockKline('600000', '2015-01-01', '2016-12-31', '2016-06-30')` 返回 bar 非空、所有 `date <= '2016-06-30'` 且 `bars[i].date === dates` 升序、`close > 0` 且 `preclose > 0`。
    - `await stocks.getMarketDailyOne('2023-06-01', '2023-12-31')` 返回 `totalAmt > mainAmt && mainAmt > 0`、`upCnt + downCnt + flatCnt > 4000`、`upCnt > 1000`。
    - `await stocks.getMarketDailyOne('2024-05-10', '2023-12-31')` 返回 `null`（超 `dataEndDate` 拒绝返回）。
    - `await indices.getIndexKline('sh.000300', '2023-12-01', '2023-12-31', '2023-12-31')` 非空且最后一天 `date === '2023-12-29'`（`bars` 按 date 升序）。
    - 全部测试用一个临时复制的库或目录快照断言：打开只读连接查询前后库目录**无新增 `-wal`/`-shm` 文件**。
  - THS 真实库冒烟：`lookupBoardMeta('881101')` 返回 `{ code: '881101', name: '种植业与林业' }`；`await boards.getBoardKline('881101', '2023-01-01', '2023-12-31', '2023-06-30')` 非空且 `bars` 所有 `date <= '2023-06-30'`；`lookupBoardMeta('885999')` 正向返回 `{ code: '885999', name: '汽车热管理' }`（已实测 `885999` 真实存在于 THS 库，绝不能把它当不存在用例！）；**不存在用例用 `lookupBoardMeta('999999')` 断言返回 `null`**（已用 sqlite3 核实 `999999` 无记录）且不抛异常。
  - DuckDB 测试（默认路径存在且 `@duckdb/node-api` 可 import 才跑；本机实测两者均具备）：
    - `await duckStocks.getStockKline('000001', '2023-12-01', '2023-12-31', '2023-12-31')`（平安银行 `000001.SZ`）返回非空，`bars` 中每个 `date` 匹配 `/^\d{4}-\d{2}-\d{2}$/`，每个数值字段（`close`/`volume`/`amount`/`preclose`）`typeof === 'number'` 且无 `BigInt`；`await duckStocks.getStockKline('600000', '2023-12-20', '2023-12-29', '2023-12-31')` 的**每个 bar `preclose` 非 null 且大于 0**，且从第 2 根起 `bars[i].preclose` 与 `bars[i-1].close` 近似相等（容差 `1e-4`）——这一条专门防 `v_daily.prev_close` 整列全 NULL 导致 preclose 全空的 bug！
    - `const rangeRows = await duckStocks.getMarketDailyRange('2015-01-01', '2023-12-31', '2023-12-31')` 在 2 秒内返回超过 1500 天且 `totalAmt` 为有限数；`const oneRow = await duckStocks.getMarketDailyOne('2023-06-01', '2023-12-31')` 与 `rangeRows` 中 `'2023-06-01'` 那行的 `totalAmt/mainAmt/upCnt/downCnt/flatCnt` **全部数值一致**（金额容差 `1e-2`，家数严格相等）；且 `oneRow.upCnt > 1000 && oneRow.downCnt > 1000`（实测约 2563/2284，严防 `prev_close` 全空导致涨跌家数全 0 假通过！）。
    - `await duckStocks.getMarketDailyOne('2024-05-10', '2023-12-31')` 返回 `null`。
    - `closeAll()` 后再次 `await createStocksDriverBySpec({ type: 'duckdb', path: 默认duckdb路径 })` 查询同一股票仍能正常返回（验证连接缓存 Map 未残留已关闭连接），用毕再次 `closeAll()`。
  - 角色错误校验：`indices` 配 `{ type: 'duckdb', path: ... }` 时 `await openDrivers(...)` rejects（`await expect(openDrivers(...)).rejects.toThrow(/indices/)`）错误信息含 `'indices'` 与中文提示。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/datasources.test.ts`
  Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现驱动与配置解析**

  - 用 `node:sqlite` 的 `new DatabaseSync(path, { readOnly: true })` 打开 SQLite（本机 Node v22.22.2 已实测该选项生效、不创建 `-wal`/`-shm` 文件）；`src/shared/paths.ts` 或驱动模块在首次 import `node:sqlite` 前确保 `process.removeAllListeners('warning')` 屏蔽 `ExperimentalWarning`（注意 `bin/back-render.mjs` 已在动态 import 前屏蔽，直接 `import { DatabaseSync } from 'node:sqlite'` 的模块若担心 vitest stderr 噪音也无需特殊处理，stdout 输出绝不经过 `console.log`，只走 `process.stdout.write` 在 CLI 出口统一输出）。
  - Baostock SQL 严格按 spec §6.2 写（`INDEXED BY sqlite_autoindex_stock_kline_d_1`、`adjustflag = 3`、参数绑定 `code` 为 `'sh.'+code6` 或 `'sz.'+code6`；单日宽度 SQL 的 `upCnt/downCnt/flatCnt` 分支带 `preclose IS NOT NULL AND preclose > 0`）。`getMarketDailyRange` 按调用方给的小段 `start..end` 执行 `GROUP BY date`（一次调用不超过 20 个交易日范围，分块循环放在 Task 5 worker 里做）。
  - THS 驱动内缓存 `Map<code, { tid: string, name: string } | null>`；`日K线` SQL 用双引号中文列名与 `"复权方式"='不复权'`、`"是否已收盘"=1`。
  - DuckDB 驱动（严格按以下已实测 API 与 spec §6.2 已更新的 DuckDB SQL 原文实现）：
    - 动态 `const mod = await import('@duckdb/node-api')`（TS 静态解析不到可选依赖时用变量路径 `const pkg = '@duckdb/node-api'; await import(pkg)` 加 `/* @vite-ignore */` 不需要在 Node 用，或声明 `.d.ts` 模块兜底，保证未安装时 `pnpm typecheck` 也能通过；若运行未安装抛中文错「未安装可选依赖 @duckdb/node-api，请 pnpm add @duckdb/node-api 或把数据源改回 baostock-sqlite」）。
    - 连接管理：模块级 `const pool = new Map<string, { inst: any; conn: any }>()` 按 `path` 复用；创建 `const inst = await mod.DuckDBInstance.create(path, { access_mode: 'READ_ONLY' })`、`const conn = await inst.connect()`（写锁错误重试 3 次，间隔 200/500/1000ms，仍失败抛中文提示「DuckDB 正在被 hithink-finance 同步写入占用，请稍后重试，或在配置中切回 baostock-sqlite」）。每条查询用 Promise 链互斥串行执行：`queue = queue.then(() => runQuery(...))`。
    - 查询与转换（**API 已在本机真库实测可用，禁止改用字符串拼接 SQL 的退路**）：`const res = await conn.run(sql, paramsArray); const rawRows = await res.getRowObjects();`（`paramsArray` 如 `['600000.SH', '2023-12-31']`，日期参数在 SQL 中写 `CAST(? AS DATE)`）。`toPlainValue(v)` 递归转换：数组→逐项；`bigint`→`Number(v)`；若对象 `constructor?.name` 含 `'DuckDBDate'` 或有数值 `days` 属性（`DuckDBDateValue`）→ `new Date(Number(v.days) * 86400000).toISOString().slice(0, 10)`（主防线仍是 SQL 里 `CAST(date AS VARCHAR)` 直接拿字符串）；普通对象→逐键递归；其余原样返回。所有 SQL 取回后再过滤一次 `row.date <= endCap && row.date <= dataEndDate` 防意外行。
    - **DuckDB `getStockKline` SQL（照抄，参数 `[thscode, endCap, start, endCap]`，`endCap = min(end, dataEndDate)`；`code6` 先 `normalizeCode6` 再按 `'6' 开头 ? thscode=code6+'.SH' : code6+'.SZ'` 转换）**：
      ```sql
      SELECT CAST(date AS VARCHAR) AS date, open, high, low, close,
             COALESCE(prev_close, lag_c) AS preclose, volume, amount
      FROM (
        SELECT thscode, date, open, high, low, close, prev_close, volume, amount,
               LAG(close) OVER (PARTITION BY thscode ORDER BY date) AS lag_c
        FROM v_daily
        WHERE thscode = ? AND date <= CAST(? AS DATE)
      )
      WHERE date >= CAST(? AS DATE) AND date <= CAST(? AS DATE)
      ORDER BY date ASC
      ```
    - **DuckDB `getMarketDailyOne` SQL（`date > dataEndDate` 提前返回 `null`；参数 `[date, date]`；单日窗口必须扫 `<= date` 全历史，不能取 LIMIT 2，否则长期停牌复牌股漏算）**：
      ```sql
      WITH px AS (
        SELECT v.thscode, v.date, v.close, v.amount,
               COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
        FROM v_daily v WHERE v.date <= CAST(? AS DATE)
      )
      SELECT CAST(date AS VARCHAR) AS date, SUM(amount) AS totalAmt,
        SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
        SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
        SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
        SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
      FROM px WHERE date = CAST(? AS DATE) GROUP BY date
      ```
    - **DuckDB `getMarketDailyRange` SQL（参数 `[start, endCap, start, endCap]`，`endCap = min(end, dataEndDate)`）**：
      ```sql
      WITH prev_day AS (SELECT MAX(date) AS d FROM v_daily WHERE date < CAST(? AS DATE)),
      px AS (
        SELECT v.thscode, v.date, v.close, v.amount,
               COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
        FROM v_daily v
        WHERE v.date >= COALESCE((SELECT d FROM prev_day), DATE '1900-01-01') AND v.date <= CAST(? AS DATE)
      )
      SELECT CAST(date AS VARCHAR) AS date, SUM(amount) AS totalAmt,
        SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
        SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
        SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
        SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
      FROM px WHERE date >= CAST(? AS DATE) AND date <= CAST(? AS DATE)
      GROUP BY date ORDER BY date ASC
      ```
    - 关闭与缓存清理：驱动 `closeAll()` 从 `pool` 取出 `{ inst, conn }`，`try { conn.closeSync(); } catch {}`、`try { inst.closeSync(); } catch {}`，然后 `pool.delete(path)`（幂等，第二次调用直接无操作）。
  - `sourceKey`：`crypto.createHash('sha1').update(`${type}|${path}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 16)`。

- [ ] **Step 4: 运行测试与类型检查确认通过**

  Run: `pnpm vitest run tests/datasources.test.ts && pnpm typecheck`
  Expected: PASS（若网络未装上 `@duckdb/node-api`，DuckDB 用例明确 skip 且 `typecheck` 通过——在 `duckdb.ts` 对动态 import 用变量路径或模块声明避免 TS 静态解析报错）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全部 PASS；测试结束后所有打开的 DB 句柄已关闭（无进程挂起不退出）。

---

### Task 5: 市场宽度缓存与后台预热、`loadKlinePayload` 组装（含 `extra` 对齐）

**Files:**
- Create: `src/market/cache.ts`, `src/market/prewarm.ts`, `src/market/service.ts`, `src/datasources/kline.ts`, `src/market/prewarm-worker.ts`, `src/shared/sectorScores.ts`, `tests/market.test.ts`, `tests/klinePayload.test.ts`

**Interfaces:**
- Consumes: Task 4 `ResolvedDrivers` / `StocksDriver`（查询方法均返回 `Promise`，必须 `await`）与 `SourceSpec`、`createStocksDriverBySpec(spec): Promise<StocksDriver>`（Task 4 `factory.ts` 已声明导出）；Task 1 `Manifest, KlinePayload, KBar, MarketPayload, MarketDailyRow, SourceSpec` 及 `indexAtOrBefore, alignSeriesByDate, normalizeCode6`、`resolvePaths, resolveDistFile`（`paths.ts`）；Task 3 `writeNormalizedRun`（测试用）。
- Produces（Task 6 server API 依赖）:
  - 类型与缓存接口（`cache.ts` / `prewarm.ts` / `service.ts`）：
    ```ts
    export interface MarketCache {
      getMany(sourceKey: string, dates: string[]): Map<string, MarketDailyRow>;
      putMany(sourceKey: string, rows: MarketDailyRow[]): void;
      missingDates(sourceKey: string, dates: string[]): string[]; // 返回在 market_daily 表中**无记录行**的日期（与行内某字段是否为 null 无关！）
      close(): void;
    }
    export function openMarketCache(dbPath: string): MarketCache; // dbPath 统一传 paths.marketCacheFile
    export type PrewarmScheduler = (args: {
      stocksSpec: SourceSpec; sourceKey: string; dates: string[]; dataEndDate: string; cacheDbPath: string;
    }) => Promise<void>; // Promise resolve 表示 dates 已全部计算并写入 cacheDbPath 缓存；scheduler 自己开写句柄并在 finally 关闭
    export const defaultPrewarmScheduler: PrewarmScheduler; // prewarm.ts 导出，生产默认实现
    ```
  - `getMarketPayload(drivers: ResolvedDrivers, runDir: string, planId: string, dataEndDate: string, dailyDates: string[], opts?: { prewarm?: boolean; priorityDate?: string; paths?: ResolvedPaths; scheduler?: PrewarmScheduler }): Promise<MarketPayload>`（签名一次定型，Task 6 server 与本任务测试共用同一签名；`runDir`/`planId` 供调用方语义标识保留）：
    - `paths = opts?.paths ?? resolvePaths()`；返回的 `dates` 严格等于传入的 `dailyDates` 且各输出数组与其等长。若 `dailyDates.length === 0` 立即返回空数组字段且 `partial: false`。
    - **指数序列**（`hs300Close/hs300Pct/shIndexClose/shIndexPct`）：`await Promise.all([drivers.indices.getIndexKline('sh.000300', addDays(dailyDates[0], -320), dataEndDate, dataEndDate), drivers.indices.getIndexKline('sh.000001', addDays(dailyDates[0], -320), dataEndDate, dataEndDate)])`；对每个目标日 `d` 用 `indexAtOrBefore(idxDates, d)` 取最近前一有效指数 bar（找不到则该位置 `null`），`pct` 用该 bar 的 `close/preclose - 1`（`preclose > 0` 时），否则与前一根有效 close 比，均无则 `null`。
    - **市场宽度与成交额（单位：输出亿元，驱动返回元，统一 `/ 1e8` 转换）**：用短生命周期句柄 `const c = openMarketCache(paths.marketCacheFile)` 在 `try { ... } finally { c.close(); }` 内读写（保证 HTTP 请求返回后读句柄已关闭、vitest 不悬挂，也绝不把读句柄交给后台任务写！）：
      1. `c.missingDates(sourceKey, dailyDates)` 得缺失日期；先 `getMany` 读已缓存行。
      2. 若 `drivers.stocks.isFastFullRange()` 为 `true`（DuckDB）：若仍有 `missingDates`，`await drivers.stocks.getMarketDailyRange(dailyDates[0], dataEndDate, dataEndDate)` 一次全段查出并 `putMany` 写入缓存，重新读出全部目标日；返回 **`partial: false`**（不走异步预热）。
      3. 否则（baostock 慢路径）：若 `opts.priorityDate` 提供且 `<= dataEndDate` 且属于未缓存日期，则 `await drivers.stocks.getMarketDailyOne(opts.priorityDate, dataEndDate)` 同步补**这 1 天**（非 null 则 `putMany`），**每次请求同步 `getMarketDailyOne` 调用次数 ≤ 1**；其余历史缺失日期**不在本请求线程逐日同步查**。
      4. 最终返回前检查 `c.missingDates(sourceKey, dailyDates).length === 0`（**按缓存行是否存在判断，绝不能按 `totalAmt != null` 判断**，否则某天 `totalAmt` 为 null 会永远 `partial: true` 导致前端无限轮询）：无缺失 → `partial: false`；有缺失 → `partial: true`。
      5. 当 `partial === true` 且 `opts.prewarm !== false`：在模块级 `pendingByKey = new Map<string, Promise<void>>()` 按 `sourceKey` 去重——若该 key 无进行中 Promise，则启动 `const promise = (opts.scheduler ?? defaultPrewarmScheduler)({ stocksSpec: drivers.dataSources.stocks, sourceKey, dates: missing, dataEndDate, cacheDbPath: paths.marketCacheFile })` 存入 `pendingByKey`（**不 await 它**，立即返回当前 `partial: true`），并挂 `promise.catch(err => console.error('[back-render] 市场预热失败:', err)).finally(() => pendingByKey.delete(sourceKey))`（注意把链式返回的 Promise 一并 `.catch(() => {})` 或直接用 `promise.then(() => pendingByKey.delete(sourceKey), () => pendingByKey.delete(sourceKey))` 清理最干净，绝不产生未处理 rejection）；若已有进行中 Promise 则复用不重复触发。
  - `defaultPrewarmScheduler`（`prewarm.ts`）：先开自己的写句柄 `const wcache = openMarketCache(args.cacheDbPath)` 并在 `try ... finally { wcache.close(); }` 中执行：若 `args.stocksSpec.type === 'duckdb'` 则主进程 `createStocksDriverBySpec` 一次查完写缓存后关闭驱动；否则取 `workerPath = resolveDistFile('prewarm-worker.js')`，把缺失日期按每 20 个交易日切一块为 `datesChunks: string[][]`，用 `new Worker(workerPath, { workerData: { stocksSpec: args.stocksSpec, datesChunks, dataEndDate: args.dataEndDate } })` 启动 `dist/prewarm-worker.js`；监听 `message`：`{ type: 'chunk', rows }` 时立即 `wcache.putMany(args.sourceKey, rows)`（让前端 1.5s 轮询能看到渐进补齐），`{ type: 'done' }` 时 `worker.terminate()` 后 resolve，`error` 或非 0 `exit` 时 `terminate` 并 reject（错误中文化）。
  - `loadKlinePayload(kind: KlineKind, code: string, ctx: KlineContext): Promise<KlinePayload | { missing: true; reason: string }>`：
    - `KlineContext = { manifest: Manifest; runDir: string; drivers: ResolvedDrivers }`；函数内第一行显式取 `const dataEndDate = ctx.manifest.dataEndDate;`（禁止出现未定义的裸 `dataEndDate` 变量）。
    - 优先级：① run 目录 `klines/<kind>_<code>.json` 覆盖文件存在（`{ kind, code, name?, bars: KBar[] }`）→ 读取并剔除 `date > dataEndDate` 的 bar（写 warning 到 stderr 不抛错）、按 `date` 升序；② 否则**加 `await` 调用对应驱动**：`stock` → `await drivers.stocks.getStockKline(normalizeCode6(code), start, dataEndDate, dataEndDate)`，`index` → `await drivers.indices.getIndexKline(code, start, dataEndDate, dataEndDate)`，`board` → `await drivers.boards.getBoardKline(normalizeCode6(code), start, dataEndDate, dataEndDate)`（返回 `{ name, bars }` 取 `.bars`，`null` 视为未找到），其中 `start = addDays(ctx.manifest.startDate, -320)`。`addDays(dateStr, delta)` 在 `src/shared/dateCode.ts` 补充导出（用 `new Date(dateStr + 'T00:00:00Z')` + `setUTCDate` + `toISOString().slice(0,10)` 纯 UTC 计算，本任务在 `dateCode.ts` 补上该导出）。
    - 查询结果为空数组 → 返回 `{ missing: true, reason: '未找到 ' + code + ' 在数据源 ' + 对应角色数据源类型 + ' 的行情数据' }`；否则返回 `KlinePayload`：`dates` 为升序去重后的 bar 日期，`bars` 为紧凑非 null `KBar[]`，`bars[i].date === dates[i]`；`name`：覆盖文件 `name` → 板块 `getBoardKline` 的 `name` → `manifest.sectorUniverse` 中匹配项的 `name` → 回退 `code`。
    - 若 `kind === 'board'` 且 `manifest.sectorScores?.codes` 包含该板块代码：找到 `codeIdx = scores.codes.indexOf(boardCode)`，`extra.score = alignSeriesByDate(dates, scores.dates, scores.values[codeIdx])`，`extra.rank = boardRankAlignedSeries(scores, boardCode, dates)`。
  - `src/shared/sectorScores.ts`（前后端共用纯函数，保证左侧 TopN 与 K 线排名副图同口径）：
    - `scoreDateIndexAt(scores: NonNullable<Manifest['sectorScores']>, date: string): number`（内部调 `indexAtOrBefore(scores.dates, date)`，找不到返回 `-1`）。
    - `topBoardsAt(scores, date: string, n: number, nameOf?: (code: string) => string): { code: string; name: string; score: number; rank: number }[]`（先取 `di = scoreDateIndexAt(scores, date)`，`di < 0` 返回 `[]`；按 `values[c][di]` 非 null 值降序、同分按 `codes` 原顺序排（`method='first'`）取前 `n` 名，`rank` 为真实名次或数组名次一致即可——固定 `rank = 在该日全部非 null 板块中的名次`）。
    - `boardRanksForDate(scores, date: string): Map<string, number>`（当日全部板块名次 Map）与 `boardRankAlignedSeries(scores, code: string, targetDates: string[]): (number | null)[]`（预计算各日期名次数组后按日期对齐到 `targetDates`）。

- [ ] **Step 1: 写失败测试 `tests/market.test.ts` 与 `tests/klinePayload.test.ts`**

  关键断言：
  - `getMarketPayload` 用 mock `StocksDriver`（**全部测试传入临时隔离 `paths`（指向临时目录下的 `market_cache.sqlite`）与不启动 Worker 的注入 `scheduler`**）：
    - **可控慢预热测试（deferred 精确控制，禁止出现「或预热极快完成」摇摆断言）**：mock `stocks` 设 `type: 'baostock-sqlite'`、`sourceKey: 'mock-slow-1'`、`isFastFullRange: () => false`、`getMarketDailyRange` spy、`getMarketDailyOne` spy 对传入日期返回 `{ date, totalAmt: 9.8e11, mainAmt: 6.1e11, upCnt: 2500, downCnt: 2100, flatCnt: 200 }`（单位元）。注入 `scheduler` mock：内部 `await gatePromise`（测试外部控制的 deferred Promise）后，自己 `const c = openMarketCache(args.cacheDbPath)` 把 `args.dates` 全部日期对应的假 `MarketDailyRow`（`totalAmt: 9.8e11` 等）`putMany` 写库并 `c.close()`，然后 resolve。
    - 第一次调 `await getMarketPayload(drivers, runDir, 'main', '2023-12-31', dailyDates, { prewarm: true, priorityDate: dailyDates[10], paths, scheduler: mockScheduler })`（`dailyDates` 构造 30 个连续交易日，mock 驱动宽度行只在 `getMarketDailyOne` 被调时提供）：立即断言 **`partial === true`**（严格相等）、`dailyDates[10]` 对应 `totalAmt` 等于 **`9800`**（亿元，验证 `/1e8` 转换）、`getMarketDailyOne` spy **`toHaveBeenCalledTimes(1)`**、`mockScheduler` 被调用 1 次。紧接着不 `release` 再调第二次：返回 `partial === true` 且 **`mockScheduler` 仍只被调用 1 次**（验证 `pendingByKey` 去重生效）。
    - 调 `release()` 后用 `await vi.waitFor(async () => { const r = await getMarketPayload(drivers, runDir, 'main', '2023-12-31', dailyDates, { prewarm: false, paths, scheduler: mockScheduler }); expect(r.partial).toBe(false); expect(r.totalAmt.every(v => v === 9800)).toBe(true); }, { timeout: 3000 })` 断言预热落库后最终 `partial === false` 且全部交易日 `totalAmt` 非 null。
    - **按行存在判断 partial 而非字段非 null**：另一个 `sourceKey` 的 mock scheduler 写入全部日期行但其中 1 天 `totalAmt: null`，完成后调 `getMarketPayload` 断言返回 **`partial === false`**（即使该天 `totalAmt` 为 null）且其余行数值已读回。
  - 缓存隔离：不同 `sourceKey`（如 `'src-A'` 与 `'src-B'`）写同一 `paths.marketCacheFile` 的数据互不串用（`sourceKey='src-B'` 读不到 `'src-A'` 的行，`missingDates` 返回全部日期）。
  - DuckDB 快路径：`isFastFullRange() => true` 的 mock（`getMarketDailyRange` async 返回全部日期的 `MarketDailyRow`），调 `getMarketPayload` 一次后 `partial === false` 且结果已写入缓存，之后换 `getMarketDailyRange` 抛错的 driver 但 `sourceKey` 相同再调仍能从缓存返回 `partial === false`（证明先读缓存）。
  - `loadKlinePayload`（Review Focus #4）：构造 `sectorScores` 的 `dates` 比 K 线 `dates` 少两天且顺序略早，断言返回的 `extra.score[i]` 出现在与 `sectorScores` 相同日期对应的 K 线下标上（`dates[i]` 匹配处值相等，其余位置为 `null`），`extra.score.length === dates.length === extra.rank.length`，`extra.rank` 排名最高分为 1。
  - 自带 K 线覆盖优先于驱动：在临时 `runDir/klines/stock_600000.json` 写入特殊收盘价数组（混有一条 `date > dataEndDate`），断言返回使用覆盖文件、超期记录已被剔除且 `bars.length === dates.length` 且 `bars.every((b, i) => b.date === dates[i])`。
  - **从磁盘重读 manifest 决定预热起点（防内存 `startDate` 依赖）**：用 Task 3 `writeNormalizedRun` 写出一个真实 run 后，重新从磁盘读 `manifest.json`（`manifest.startDate` 存在），mock `stocks.getStockKline` spy 记录参数并 async 返回两条 bar，构造 `ctx = { manifest: 磁盘重读manifest, runDir, drivers: mockDrivers }` 调 `await loadKlinePayload('stock', '600000', ctx)`，断言 spy 收到 `start === addDays(磁盘重读manifest.startDate, -320)` 且 `end === manifest.dataEndDate`，同时断言 `addDays('2023-01-10', -320) === '2022-02-24'`。
  - `topBoardsAt` 错位日期断言：`scores.dates = ['2023-01-03', '2023-01-06']` 而查询 `topBoardsAt(scores, '2023-01-05', 2)` 时返回 `'2023-01-03'` 那天的 Top 2 分数，不串到 `'2023-01-06'`。
  - 停牌日对齐：`loadKlinePayload` 返回后使用 Task 1 `indexAtOrBefore(kd.dates, 停牌日)` 返回前一个交易日下标而非最后一天。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/market.test.ts tests/klinePayload.test.ts`
  Expected: FAIL（`src/market/*`、`src/datasources/kline.ts`、`src/shared/sectorScores.ts` 模块不存在；`bars` 类型在 Task 1 已统一为非空 `KBar[]`，无需改类型）。

- [ ] **Step 3: 实现缓存、预热、`service.ts`、`sectorScores.ts` 与 `kline.ts`**

  - `market_cache.sqlite` 用 `node:sqlite` 打开（非只读，文件位于 `paths.cacheDir`），建表 `market_daily(source_key TEXT, date TEXT, total_amt REAL, main_amt REAL, up_cnt INTEGER, down_cnt INTEGER, flat_cnt INTEGER, PRIMARY KEY(source_key, date)) WITHOUT ROWID`；写入用事务批量 `INSERT OR REPLACE`。
  - `prewarm-worker.ts`：在 `workerData` 中接收 `{ stocksSpec: SourceSpec; datesChunks: string[][]; dataEndDate: string }`，内部用 `await createStocksDriverBySpec(stocksSpec)`（Task 4 `factory.ts` 已导出）创建独立只读 `StocksDriver`，`try { for (const chunk of datesChunks) { const rows = await stocks.getMarketDailyRange(chunk[0], chunk[chunk.length - 1], dataEndDate); parentPort!.postMessage({ type: 'chunk', rows }); } } finally { stocks.closeAll(); }` 完成后 `parentPort!.postMessage({ type: 'done' })`（异常时 `postMessage({ type: 'error', message })` 并退出非 0 码）。`tsup.config.ts` 在 Task 1 的 `entry` 基础上配置为 `entry: { cli: 'src/cli/index.ts', 'prewarm-worker': 'src/market/prewarm-worker.ts' }` 产出 `dist/cli.js` 与 `dist/prewarm-worker.js`（保持 `outExtension: () => ({ js: '.js' })`）。预热缓存落盘单测只注入 `scheduler` 或测缓存/分块纯函数，**不启动 Worker**；端到端预热在 Task 6 构建后验证。
  - `service.ts` 进程内维护 `pendingByKey = new Map<string, Promise<void>>()` 按 `sourceKey` 去重后台预热 Promise，任务 settle 后在回调中删除对应键（只关闭短生命周期的读缓存句柄，后台写句柄由 `scheduler` 自己管理关闭）。
  - `src/shared/sectorScores.ts` 按上方 Interfaces 实现（`boardRanksForDate` 内部用排序给非 null 板块赋 1..N 名次）；`kline.ts` 的 `extra.rank` 调 `boardRankAlignedSeries` 生成，`extra.score` 调 `alignSeriesByDate`。

- [ ] **Step 4: 运行测试与类型检查确认通过**

  Run: `pnpm typecheck && pnpm vitest run tests/market.test.ts tests/klinePayload.test.ts tests/shared.test.ts`
  Expected: 全部 PASS。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm exec tsup && pnpm test`
  Expected: `tsup` 成功产出 `dist/cli.js` 与 `dist/prewarm-worker.js`，全部测试 PASS 且进程及时退出（无残留 worker/SQLite 句柄导致 vitest 不退出）。

---

### Task 6: CLI 参数与 stdin、本地 HTTP 服务、daemon 生命周期（`open` / `serve` / `stop` / `runs`）

**Files:**
- Modify: `src/cli/index.ts`（替换 Task 1 占位）
- Create: `src/cli/io.ts`, `src/cli/args.ts`, `src/server/runStore.ts`, `src/server/httpServer.ts`, `src/server/daemon.ts`, `src/server/offlineBuild.ts`（本任务即创建带最终签名的占位函数保证 tsup/typecheck 可打包，Task 11 替换为完整实现）, `tests/cliServer.test.ts`, `tests/helpers/fakeBrowser.mjs`

**Interfaces:**
- Consumes: Task 3 `normalizePayload, writeNormalizedRun, payloadFromCsvFiles, loadCsvRows`；Task 4 `openDrivers`（返回 `Promise<ResolvedDrivers>`，`ResolvedDrivers.dataSources` 为本次生效配置）与 `closeAll()`；Task 5 `getMarketPayload`（签名见 Task 5 已定型版本，opts 仅含 `prewarm/priorityDate/paths/scheduler`，**没有 `onPrewarmDone`**）与 `loadKlinePayload`；Task 1 `ResolvedPaths` 与 `resolveDistFile`。
- Produces（Task 11 `build`、Task 13 E2E 依赖）:
  - `readStdinUtf8(stream?: NodeJS.ReadableStream): Promise<string>`（按 `Buffer` 收集后 `Buffer.concat` 再 `toString('utf8')`）。
  - `runCli(argv: string[]): Promise<void>`（`src/cli/index.ts` 导出；`bin/back-render.mjs` 调用它；成功正常返回不调用 `process.exit(1)` 硬杀管道，错误时打印中文到 stderr 并设 `process.exitCode = 1`）。
  - CLI 命令（`commander`）：
    - `open [input]` 选项：`--stdin-json`、`--nav <path>`、`--trades <path>`、`--positions <path>`、`--events <path>`、`--candidates <path>`、`--col-map <json>`、`--nav-is-unit`、`--out <dir>`、`--run-id <id>`、`--title <str>`、`--init-cash <num>`、`--data-end-date <date>`（传给 `normalizePayload` 的 `opts.dataEndDate`）、`--default-plan <id>`、`--plan <id>`、`--plan-label <str>`、`--data-source <role=type:path>`（`commander` 收集成数组，格式 `role=type:path` 解析时用前两个 `=`/`:` 拆分 `role` 与 `type`，剩余全部作为 `path`，以支持含冒号路径——同时推荐 `--data-sources-file <json>`）、`--data-sources-file <json>`、`--no-open`、`--no-browser`、`--offline`、`--offline-out <dir>`、`--positions-only`、`--max-offline-stocks <n>`、`--include-codes <codes>`、`--json`。
    - `build <input>`（位置参数必填，与 spec §5.3 一致：可以是标准 run 目录，也可以是原始 `.json` payload 文件——后者先走与 `open` 共用的 `prepareRun` 规范化落盘得到 `runDir` 再导出）：选项支持 `--out <dir>`（离线站点精确目录，默认 `<runDir>-offline`）、`--open`（不传默认**不弹窗**，只生成文件并向 stdout 输出 `indexHtmlPath`，`--json` 时输出 JSON `{ siteDir, indexHtmlPath, exportedStocks }`）、`--positions-only`、`--max-offline-stocks <n>`、`--include-codes <codes>`、`--data-sources-file <json>`。实现通过 `const { buildOfflineSite } = await import('../server/offlineBuild.js')` 动态调用本任务创建的占位模块（Task 11 替换完整实现），Task 6 单测不断言导出结果只验证命令已注册。
    - `serve` 选项：`--port <n>`、`--host <h>`（默认且仅允许 `127.0.0.1`）、`--daemon-child`（内部隐藏选项）、`--br-home <path>`（内部隐藏选项，供 daemon 进程显式携带隔离 home 路径——让 `ps -o command=` 命令行中可见该路径且 `resolvePaths` 能直接读取）。
    - `stop`、`runs`、`open-run <runId>`。
    - 默认命令省略：用户执行 `back-render some.json` 时（首个 argv 非已知子命令且不是 `-h/--help/-V`）自动在 argv 前插入 `'open'` 再走 commander 解析。
  - `runStore.ts`：
    - `readRunsIndex(paths: ResolvedPaths): Record<string, { runDir: string; title: string; lastOpenedAt: string }>` 与 `writeRunsIndex(paths, data): void`（原子写）。
    - `registerRun(paths: ResolvedPaths, manifest: Manifest, runDir: string, runId: string): void`（更新 `runs-index.json`）。
    - `resolveRunDir(runId: string, paths: ResolvedPaths): string | null`（① `runsDir/runId` 含合法 manifest；② `runs-index.json[runId].runDir` 含合法 manifest；返回 `null` 表示找不到）。
    - `listRuns(paths: ResolvedPaths): Promise<RunSummary[]>`（合并 `runsDir` 下扫描与 `runs-index.json` 登记路径，去重，字段 `{ runId, runDir, title, dataEndDate, startDate, endDate, planCount, lastOpenedAt }`）。
    - `RunSummary = { runId: string; runDir: string; title: string; dataEndDate: string; startDate: string; endDate: string; planCount: number; lastOpenedAt?: string }`（`startDate/endDate` 直接读 `manifest.startDate/manifest.endDate`）。
    - `readPlanDataFile(runDir: string, manifest: Manifest, kind: 'daily'|'positions'|'candidates'|'events'|'trades', planId: string): Promise<unknown[] | null>`（先按 `manifest.plans.find(p => p.id === planId)` 取 `fileKey`——**绝不直接用传入的 `planId` 拼文件路径**；找不到 `planId` 返回 `null`；找到则读 `path.join(runDir, kind, fileKey + '.json')`，文件不存在返回 `[]`）。
  - `httpServer.ts`：`createBackRenderServer(opts: { paths: ResolvedPaths; token: string; webRoot?: string }): Promise<{ server: http.Server; closeDrivers: () => Promise<void> }>`（`webRoot` 未传时默认 `path.dirname(resolveDistFile('web/index.html'))` 即 `<root>/dist/web`）。URL 解析统一 `const u = new URL(req.url || '/', 'http://127.0.0.1')`，`pathname.split('/').filter(Boolean)` 后对每段用 `safeDecode`（`decodeURIComponent` 包 try/catch，失败返回 400 JSON）解码。路由（所有 JSON 响应 `Content-Type: application/json; charset=utf-8`）：
    - `GET /api/health` → `{ ok: true, app: 'back-render' }`（无需 token）。
    - `GET /api/runs` → `{ runs }`；`GET /api/runs/:runId/manifest` → `Manifest`（找不到 404 JSON `{ error }`）。
    - `GET /api/runs/:runId/data/:kind/:planId`（`runId` 与 `planId` 均为已 decode 字符串；先校验 `runId` 不含 `/`、`\`、`..` 且 `resolveRunDir` 找得到，再校验 `kind` 在白名单 `daily|positions|candidates|events|trades` 内否则 400）→ 调 `readPlanDataFile`：返回 `null` 时 HTTP 404 JSON `{ error: '未找到该方案数据' }`，否则 200 数组 JSON（支持中文 `planId` 如 `方案一`）。
    - `GET /api/runs/:runId/market?planId=&date=` → `MarketPayload`（按 query 的 `planId` 读对应方案 `daily` 数组取 `date` 列表，调 `getMarketPayload(drivers, runDir, planId, manifest.dataEndDate, dailyDates, { prewarm: true, priorityDate: dateQuery || dailyDates[0], paths })`；服务端进程内缓存各 run 的 `openDrivers` Promise，`closeDrivers()` 统一遍历关闭并清空缓存）。
    - `GET /api/runs/:runId/kline?kind=stock|index|board&code=` → `loadKlinePayload` 结果（若为 `{ missing: true }` 返回 HTTP 404 且 body 为 `{ missing: true, reason }`；正常返回 200 `KlinePayload`）。
    - `POST /api/runs/refresh` 与 `POST /api/shutdown`（必须校验 Header `x-br-token === token`，不匹配返回 403）：前者使服务端 run 查找缓存失效并重读 `runs-index.json`，返回 `{ ok: true }`；后者先返回 `{ ok: true }` 再在 `setImmediate` 中 `closeDrivers()` 后 `server.close(() => process.exit(0))`（设 2 秒兜底 `process.exit(0)` timer 并 `.unref()`）。
    - 静态资源：`GET /` 或 `/index.html` 返回 `<webRoot>/index.html`（读文件 Content-Type `text/html`）；`GET /assets/<file>` 从 `<webRoot>/assets/` 读（校验 `path.resolve` 前缀防 `..`，Content-Type 按扩展名 `.js` / `.css` / `.svg` / `.png`）；非 `/api/` 的其它前端路径回退 `index.html`（SPA fallback）。校验请求 `Host` 头以 `127.0.0.1:` 或 `localhost:` 开头防 DNS rebinding。
  - `daemon.ts`：
    - `ensureDaemon(paths: ResolvedPaths): Promise<{ port: number; token: string; urlBase: string }>`：
      1. 读 `paths.serverJson`（不存在视为无服务）：若含 `port/token` 且对应 `/api/health` 带 `x-br-token` 500ms 超时内返回 `200 { ok: true, app: 'back-render' }`，且 `server.json` 的 `home` 等于 `paths.home`，则直接复用返回 `{ port, token, urlBase: 'http://127.0.0.1:' + port }`。
      2. 否则进入**冷启动排他锁**防并发重复拉起：锁文件 `lockFile = path.join(paths.cacheDir, 'server.lock')`（先 `fs.mkdirSync(paths.cacheDir, { recursive: true })`）。用 `fs.openSync(lockFile, 'wx')` 尝试创建（创建成功即写入 `String(process.pid)`）：若抛 `EEXIST`（别的并发进程正在拉起），检查锁文件 mtime 距今是否 > 30 秒（陈旧死锁则 `fs.unlinkSync(lockFile)` 后重试抢锁一次），否则进入「等待者」分支：循环每 100ms 读 `server.json` 并探测 `/api/health`，一旦健康且 `home === paths.home` 立即返回复用结果，最多等 8 秒（超时抛中文错附 `paths.serverLog` 末尾 20 行文本）。
      3. 抢到锁的进程负责启动 daemon：`cliJsPath = resolveDistFile('cli.js')`（Task 1 统一解析；测试 `beforeAll` 已跑 tsup 确保存在），打开日志 fd `logFd = fs.openSync(paths.serverLog, 'a')`，执行 `const child = spawn(process.execPath, [cliJsPath, 'serve', '--daemon-child', '--br-home', paths.home, '--port', String(startPort)], { detached: true, stdio: ['ignore', logFd, logFd], env: { ...process.env, BACK_RENDER_HOME: paths.home } }); fs.closeSync(logFd); child.unref();`。`startPort` 取 `configFile` 里可选 `serverPort` 或默认 `18765`（若被占，`serve` 启动时自行在 `startPort..startPort+20` 找空闲端口 listen）。
      4. 启动后轮询（每 100ms，最多 8 秒）读 `paths.serverJson` 且其 `home === paths.home` 再探测 `/api/health` 通过即返回；`finally` 中关闭锁 fd，且仅当锁文件内容仍等于自己的 pid 时才 `fs.unlinkSync(lockFile)`（try/catch 忽略）。失败时抛中文错并附 `server.log` 尾部内容。
    - `serve --daemon-child` 启动逻辑（在 `src/cli/index.ts`）：解析 `options.brHome` 得 `paths = resolvePaths(options.brHome ? { ...process.env, BACK_RENDER_HOME: options.brHome } : process.env)`；`host` 强制 `'127.0.0.1'`；生成随机 `token = crypto.randomBytes(24).toString('hex')`；`createBackRenderServer` listen 在 `port..port+20` 内首个可用端口后，**原子写** `paths.serverJson` 为 `{ pid: process.pid, port: actualPort, token, home: paths.home, startedAt: new Date().toISOString() }`（先写临时文件再 rename）。收到 `SIGTERM`/`SIGINT` 也走与 `/api/shutdown` 相同的清理关闭流程（关驱动、`server.close`、删 `serverJson` 若其中 `pid === process.pid`、退出）。
    - `stopDaemon(paths: ResolvedPaths): Promise<boolean>`：读 `server.json`（无则返回 `false`）；若有 `pid` 先校验**该 PID 是不是本工具的 daemon**（执行 `execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })` 包 try/catch 得命令行 `cmdline`：必须 `pid > 0 && pid !== process.pid` 且 `cmdline` **同时包含** `'dist/cli.js'`、`'--daemon-child'`、`'--br-home'` 与 `paths.home` 子串——因为 home 现在通过 `--br-home` 显式传在 argv 里，`ps` 一定能看到，且绝不误杀无关进程或测试进程自身）；确认身份后优先 `POST http://127.0.0.1:${port}/api/shutdown`（Header `x-br-token`）等待最多 5 秒，若超时仍存活则 `process.kill(pid, 'SIGTERM')` 再等最多 2 秒；若 `cmdline` 身份校验不通过则**绝不发送 HTTP shutdown 也不 kill 该 PID**（视为陈旧 `server.json`），仅清理本地 `server.json` 并返回 `false`；结束时若 `server.json` 仍存在则删除，返回是否停掉了进程。
    - 浏览器打开函数 `openBrowser(url: string): void`（放在 `src/cli/io.ts` 导出）：若 `process.env.BACK_RENDER_BROWSER_CMD` 非空，按 `const parts = process.env.BACK_RENDER_BROWSER_CMD.trim().split(/\s+/)` 拆成命令与前置参数，`spawn(parts[0], [...parts.slice(1), url], { detached: true, stdio: 'ignore' }).unref()`；否则 macOS `spawn('open', [url], ...)`（Linux `xdg-open`）。所有子进程 `.unref()` 且 `stdio: 'ignore'`，绝不继承父进程管道 fd。

- [ ] **Step 1: 写 `fakeBrowser.mjs` 与失败测试 `tests/cliServer.test.ts`**

  - `tests/helpers/fakeBrowser.mjs`：读取环境变量 `FAKE_BROWSER_LOG`，把 `process.argv.slice(2).join(' ')` 追加写入该文件（一行一条 URL）后立即退出。
  - `tests/cliServer.test.ts`（**全部测试设置临时 `BACK_RENDER_HOME` 与 `BACK_RENDER_BROWSER_CMD = 'node <绝对路径>/tests/helpers/fakeBrowser.mjs'` 并设 `FAKE_BROWSER_LOG` 到临时文件；`afterAll` 调用 `runCli(['stop'])` 或 `stopDaemon` 兜底并 `fs.rmSync` 清理临时目录**）：
    - 测试前 `execFileSync('pnpm', ['exec', 'tsup'], { stdio: 'ignore' })` 确保 `dist/cli.js` 与 `dist/prewarm-worker.js` 已构建（给足 `beforeAll` 超时 60s）。
    - 测试样本 payload 用内存构造（30 个交易日 `daily`，两笔 trades，一个 `positions` 带 `881101` 板块项使 `layers` 含板块）：
      1. **Review Focus #2 stdin 中文跨 chunk**：`spawn('node', ['dist/cli.js', 'open', '--stdin-json', '--no-open', '--json'], { env })`，把含中文标题 `'策略复盘测试'` 与中文事件 `'开盘买入平安银行'` 的 JSON 转成 UTF-8 Buffer，**按 1 字节步长循环分 1 字节块 `child.stdin.write(buf.subarray(i, i+1))` 写入**（强制多字节汉字跨 chunk）后 `end()`；断言退出码 `0`、stdout 经 `JSON.parse` 得到 `runDir`，读取其 `manifest.json` 的 `title` 严格等于 `'策略复盘测试'`、事件 `msg` 不包含替换字符 `\uFFFD`；且 `server.json` 不存在（`--no-open` 没拉服务）。
      2. `--out` 与 `--run-id` 同传退出码非 0 且 stderr 有中文提示。
      3. 省略子命令写法：`runCli` 或直接 spawn `node dist/cli.js <payload.json路径> --no-open --json` 能正常生成 run 目录。
      4. **默认 `open` 自动拉起 daemon 且不卡 stdin**（用 `spawnSync('node', ['dist/cli.js', 'open', payloadFile, '--json'], { encoding: 'utf8', timeout: 20000, env })` 模拟 Python `subprocess.run(capture_output=True)` 管道捕获方式！）：断言 20s 内正常退出码 0（若子进程继承了 stdout/stderr 管道 fd 这个 `spawnSync` 会一直卡到 timeout 被杀，正好能抓出管道泄漏！）、`JSON.parse(stdout).url` 包含 `http://127.0.0.1:`；轮询 `FAKE_BROWSER_LOG` 文件出现该 URL；读取 `server.json` 记录 `pid1`。
      5. 第二次 `open` 同一 run 走服务复用：`server.json` 的 `pid` 仍为 `pid1`，且 `GET /api/runs/:runId/manifest`（用 Node `fetch`）返回 200 与正确 `dataEndDate`；`GET /api/runs/:runId/data/daily/:planId` 返回正确数组；`GET /api/runs/:runId/kline?kind=stock&code=600000` 返回 200 `bars` 且日期 `<= dataEndDate`；`GET /api/runs/:runId/market?planId=main` 返回 `dates` 与 `daily` 等长、`hs300Close` 有值。
      6. `--out <外部临时目录>` 生成的 run 也能通过服务 `/api/runs/<runId>/manifest` 读取；路径穿越请求（如 `/api/runs/..%2F..%2Fetc/passwd/manifest` 或 `kind=../../manifest`）返回 400/404 不泄露内容。
      7. 中文 `planId` 与防路径穿越：单独生成一个 `byPlan: { '方案一': { daily: [...] } }` 的 run（`fileKey` 自动映射成 `plan1` 等非中文），请求 `/api/runs/<runId>/data/daily/${encodeURIComponent('方案一')}` 返回 200 且数组非空（证明 URL decode 后按 `plan.id` 映射 `fileKey` 正确，支持非 ASCII 方案名）；请求不存在的 `planId` 返回 404。
      8. 并发冷启动只起一个 daemon：在全新临时 `BACK_RENDER_HOME2` 下 `const [r1, r2] = await Promise.all([ensureDaemon(p2), ensureDaemon(p2)])`，断言 `r1.port === r2.port`、同一 `server.json` 只有一个 `pid` 且 `ps` 中匹配该 `--br-home` 的 daemon 进程只有 1 个；随后 `await stopDaemon(p2)` 清理干净。
      9. 防误杀红线测试：向临时隔离 `paths.serverJson` 手工写入 `{ pid: process.pid, port: 9, token: 'bad', home: paths.home }`（`process.pid` 是当前 vitest 测试进程，命令行绝不含 `--daemon-child --br-home`），调用 `await stopDaemon(paths)` 后断言代码继续正常执行（**本测试进程若被误 kill 测试直接挂掉，这就是硬防线**）且 `server.json` 被清理、未向该端口发 HTTP shutdown。
      10. 末尾执行 `stop`（`spawnSync(process.execPath, [path.resolve('bin/back-render.mjs'), 'stop'], ...)`）返回 0，`server.json` 被删除，原 `pid1` 进程已退出（`process.kill(pid1, 0)` 抛 ESRCH）。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm exec tsup && pnpm vitest run tests/cliServer.test.ts`
  Expected: FAIL（`dist/cli.js` 尚无实现或 `runCli` 未导出）。

- [ ] **Step 3: 实现 `io.ts` / `args.ts` / `index.ts` / `runStore.ts` / `httpServer.ts` / `daemon.ts`**

  - 本任务创建最小占位 `src/server/offlineBuild.ts`（已列入本任务 Files Create，保证 ESM tsup 动态 import 的模块在打包时真实存在），导出类型 `OfflineBuildOptions = { outDir?: string; positionsOnly?: boolean; maxOfflineStocks?: number; includeCodes?: string[]; dataSources?: import('../shared/types').DataSourcesMap; paths?: import('../shared/paths').ResolvedPaths }` 与占位函数 `export async function buildOfflineSite(_runDir: string, _opts: OfflineBuildOptions): Promise<{ siteDir: string; indexHtmlPath: string; exportedStocks: number }> { throw new Error('offlineBuild not implemented yet (Task 11)'); }`，Task 11 再替换为完整实现——这样 tsup 与 typecheck 从 Task 6 起就能通过。
  - 抽出私有辅助函数 `prepareRun(argv, opts, paths): Promise<{ runDir: string; manifest: Manifest; runId: string }>` 供 `open` 与 `build` 共用（负责解析 `--out/--run-id` 冲突、输入来源分流、调 `normalizePayload`/`writeNormalizedRun`/`registerRun`）。`open` 处理输入优先级：若 `input` 是位置参数，先判断它是否是已存在的文件/目录路径（`fs.existsSync`）：若是含 `manifest.json` 且 `generator === 'back-render'` 的标准目录 → 直接读 manifest（无需再 normalize；若用户传了 `--out` 则先复制/规范化写入目标，否则原地打开）；若是 `.json` 文件 → 读出 JSON 对象走 `normalizePayload`；若 `fs.existsSync` 为 false → 视为 `runId` 调 `resolveRunDir` 查找已注册 run（找不到报错）。若传了 `--nav` 则走 `payloadFromCsvFiles`（csv）或读 JSON 文件对应字段（`.json` 后缀）。`--data-sources-file` / `--data-source` 覆盖写入 payload 顶层 `dataSources`（合并覆盖对应角色）后传入 `normalizePayload`。
  - `runId` 生成规则：有 `--run-id` 用给定值；否则 `runId = YYYYMMDD-HHmmss-<6位base36随机>`。`runDir` 目标：有 `--out` 则 `path.resolve(out)`（与 `--run-id` 冲突在 commander action 开头检查报错）；否则 `path.join(paths.runsDir, runId)`。写出成功后 `registerRun` 写注册表，再按 `--no-open` / `--no-browser` / `--offline` 分支执行。
  - `open --offline` 分支：动态调 `buildOfflineSite(runDir, { outDir: offlineOut, ... })` 得到 `offlineHtml` 路径；无 `--no-open` 时用 `openBrowser('file://' + offlineHtml)` 打开该离线文件，不启动 daemon。
  - `tsup.config.ts` 确保 `entry` 包含 `cli`（产物 `dist/cli.js`），`format: ['esm']`, `platform: 'node'`, `target: 'node22'`, `external` 中保留 `'node:sqlite'` 与 `'@duckdb/node-api'`（原生/内置模块不打包进 bundle）。

- [ ] **Step 4: 运行测试确认通过（重点验证进程无残留）**

  Run: `pnpm typecheck && pnpm vitest run tests/cliServer.test.ts --testTimeout=60000`
  Expected: 全部 PASS（含 spawnSync 20s 不卡断言与 stop 后 PID 退出断言）；`ps aux | grep "back_render/dist/cli.js"` 无测试残留进程（确认测试自己的 daemon 已停）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全部测试 PASS（无 git 命令）。

---

### Task 7: K 线视图状态与主时间轴几何纯函数（TDD 纯 TS，不含 React）

**Files:**
- Create: `src/web/kline/viewState.ts`, `src/web/timeAxis/timelineMath.ts`, `tests/viewState.test.ts`

**Interfaces:**
- Consumes: `IndicatorId`（Task 2）、`Trade, PositionSnapshot, PositionItem`（Task 1）。
- Produces（Task 8 `KlineChart`、Task 9 `TimelinePanel` 直接消费）:
  - `src/web/kline/viewState.ts`：
    ```ts
    export type StageSize = 'compact' | 'normal' | 'roomy';
    export interface KlineViewState {
      span: number; shift: number; accX: number; yPan: number;
      mainIds: IndicatorId[]; lineOff: Record<string, boolean>;
      params: Record<string, Record<string, number>>;
      subIds: IndicatorId[]; viewSubs: IndicatorId[];
      stageSize: StageSize; priceMode: 'raw' | 'qfq';
    }
    export function initialKlineView(isBoard: boolean, hasBoardRank?: boolean): KlineViewState;
    export function toggleMainId(s: KlineViewState, id: IndicatorId): KlineViewState;
    export function addSubId(s: KlineViewState, id: IndicatorId): KlineViewState;
    export function removeSubId(s: KlineViewState, id: IndicatorId): KlineViewState;
    export function soloSub(s: KlineViewState, id: IndicatorId): KlineViewState;
    export function togglePinSub(s: KlineViewState, id: IndicatorId): KlineViewState;
    export function setSubParams(s: KlineViewState, id: string, params: Record<string, number>): KlineViewState;
    export function toggleLineOff(s: KlineViewState, label: string): KlineViewState;
    export function panKlineX(s: KlineViewState, dBars: number): KlineViewState;
    export function panKlineY(s: KlineViewState, deltaY: number): KlineViewState;
    export function zoomKline(s: KlineViewState, factor: number, anchorFrac: number, ctx: { dayBarIdx: number; totalBars: number; maskFuture: boolean }): KlineViewState;
    export function computeKlineWindow(s: KlineViewState, opts: { dayBarIdx: number; totalBars: number; maskFuture: boolean }): { s: number; e: number }; // 当 maskFuture===true 且 dayBarIdx<0 返回 { s: 0, e: -1 }（e<s 表示一根 bar 也不画）；其余情况内部统一用 baseIdx = dayBarIdx >= 0 ? dayBarIdx : totalBars-1 计算 defEnd，夹紧到 [0, totalBars-1]，maskFuture 时 e 恒 <= dayBarIdx
    export interface MarkPoint { date: string; price: number; info: string }
    export interface HoldingBand { startDate: string; endDate: string }
    export function computeTradeOverlays(args: {
      trades: Trade[]; code: string; assetType: 'stock' | 'board';
      positions: PositionSnapshot[]; posAtCursor: PositionItem | undefined;
      cursorDate: string; maskFuture: boolean; bars: { date: string; low: number | null; high: number | null }[];
      priceAt: (date: string, rawPrice: number) => number; // raw -> 当前显示模式价格换算
    }): { buys: MarkPoint[]; sells: MarkPoint[]; bands: HoldingBand[]; costLines: number[] };
    ```
  - `src/web/timeAxis/timelineMath.ts`：
    - `idxFromClientX(clientX: number, rectLeft: number, rectWidth: number, padL: number, padR: number, s: number, e: number): number`（把鼠标 x 映射为整数 bar 索引并夹紧到 `[s, e]`）。
    - `clampBrushWindow(viewS: number, viewE: number): { viewS: number; viewE: number }`（窗口比例 `0 <= viewS < viewE <= 1` 且最小跨度 `0.005`）。
    - `stepBrushView(viewS, viewE, action: { type: 'left'|'right'|'zoomIn'|'zoomOut'|'center'; value?: number }): { viewS: number; viewE: number }`。
    - `findTradeStepIndex(flags: boolean[], fromIdx: number, dir: 1 | -1): number`（不含 `fromIdx` 本身往 dir 方向找最近 `flags[i]===true` 的下标，找不到返回 `fromIdx` 原值不动）。
    - `ensureCursorInBrush(viewS: number, viewE: number, dayIdx: number, totalDays: number): { viewS: number; viewE: number }`（播放自动移窗纯函数：`u = dayIdx / Math.max(1, totalDays - 1)`，窗口宽 `w = viewE - viewS`；若 `u >= viewS && u <= viewE` 原样返回；若 `u > viewE` 令 `nS = u - 0.8*w` 平移窗口使游标落在新窗口约 80% 处；若 `u < viewS` 令 `nS = u - 0.2*w` 使游标落在约 20% 处；最后把 `nS` 夹紧到 `[0, 1 - w]` 返回 `{ viewS: nS, viewE: nS + w }`）。

- [ ] **Step 1: 写失败测试 `tests/viewState.test.ts`**

  关键断言（逐条写成独立 `it`）：
  1. `initialKlineView(false)` 默认 `mainIds=['ma']`、`subIds=['vol','macd']`、`viewSubs=['macd']`、`span=110`、`priceMode='raw'`；`initialKlineView(true, true)` 默认 `viewSubs` 含 `'brank'`（单显 `['brank']`）。
  2. `viewSubs` 规则：`viewSubs=['macd']` 时 `togglePinSub(s,'vol')` 得 `['macd','vol']`；再 `togglePinSub(...,'kdj')` 得 3 个；再钉第 4 个 `rsi` 得长度 3 且挤掉最早的 `macd`（保留最近三个）；当 `viewSubs` 只剩 `['macd']` 时 `togglePinSub(s,'macd')` 不变；`soloSub` 设 `['id']` 且不影响 `subIds`；`removeSubId` 把只剩一项的 `viewSubs` 移除后自动补 `subIds[0]`。
  3. `const ctx = { dayBarIdx: 100, totalBars: 200, maskFuture: false }` 下 `zoomKline(s, 0.8, 0.5, ctx)` 使 `span` 从 `110` 变为 `88`（`Math.round(110*0.8)`），且缩放前后锚点 bar（`s0 + 0.5*(e0-s0)`）在窗口中的屏幕相对位置变化 `< 0.02`；极端参数下 `span` 始终在 `[15,600]`。`panKlineY(s, -1000)` 后 `yPan >= -3`，`panKlineY(s, 100000)` 后 `yPan <= 3`。
  4. **遮罩未来窗口铁律**：`computeKlineWindow(s, { dayBarIdx: 100, totalBars: 500, maskFuture: true })` 在默认 `shift=0` 时 `e === 100`；手动向右平移 `panKlineX(s, 50)`（`shift=50`）后调用 `computeKlineWindow(..., maskFuture: true)` 仍然 **`e === 100`**（拉不出未来 K 线！）；而 `maskFuture: false` 时右端可以大于 `100` 但 `<= 499`；另外 `computeKlineWindow(s, { dayBarIdx: -1, totalBars: 500, maskFuture: true })` 返回 `e < s`（一根 bar 都不画），而 `maskFuture: false` 且 `dayBarIdx = -1` 时不抛错且 `0 <= s < e <= 499`。
  6.5 `ensureCursorInBrush(0, 0.1, 50, 101)`（游标比例 `u = 0.5` 超出 `viewE = 0.1`）返回新窗口宽仍为 `0.1`（容差 `1e-9`）且新 `viewS <= 0.5 <= viewE`；当 `dayIdx` 已在窗口内时原样返回 `{ viewS, viewE }`。
  5. **未来买卖点过滤**：trades 含一笔 `buyDate='2023-01-10', sellDate='2023-01-20'` 和一笔 `buyDate='2023-01-25', sellDate=null`；当 `cursorDate='2023-01-15'` 且 `maskFuture=true` 时：`buys` 只有 01-10 的买点、`sells` 为空（01-20 的卖点隐藏）、`bands` 第一区间右端截断在 `2023-01-15` 而不是 `2023-01-20`！当 `maskFuture=false` 时也断言所有日期 `<= '2023-12-31'` 的 `dataEndDate`（由传入 bars 范围自然限制）。
  6. `idxFromClientX` 在鼠标处于绘图区左/右边缘与中间时分别返回 `s`、`e` 与中间整数索引；`findTradeStepIndex` 前后跳转跳过非调仓日、到尽头停在原地。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/viewState.test.ts`
  Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `viewState.ts` 与 `timelineMath.ts`**

  - 所有函数返回**新对象/新数组（不可变更新）**不修改入参，方便 React `useState` 触发渲染。
  - `zoomKline` 锚点算法：先用 `ctx` 调 `computeKlineWindow(s, ctx)` 得旧窗口 `[s0, e0]`，`aIdx = s0 + anchorFrac*(e0-s0)`，新 `span = clamp(Math.round(s.span*factor), 15, 600)`；算出新右端 `e_new = Math.round(aIdx + (1-anchorFrac)*(span-1))`，再反推 `shift = e_new - defEnd`（`defEnd` 公式与 `computeKlineWindow` 内部完全一致），返回新 `shift` 与 `span`。
  - `computeTradeOverlays` 波段生成：遍历 `positions` 稀疏快照找包含 `code` 的连续持有区间（起始于某 `buyDate` 或快照起始，结束于不再持有前一日），若 `maskFuture` 为 true 则把所有区间 `endDate` 与买卖标记裁到 `<= cursorDate`；`costLines` 只在 `posAtCursor` 存在且 `costPrice` 非空时给出 `[priceAt(cursorDate 或 buyDate 对应 bar, posAtCursor.costPrice)]`（成本线用真实成交价乘 `factorNorm` 的 `priceAt` 由组件传入）。

- [ ] **Step 4: 运行测试与类型检查**

  Run: `pnpm vitest run tests/viewState.test.ts && pnpm typecheck`
  Expected: PASS。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全量 PASS（无 git 命令）。

---

### Task 8: 自绘 K 线渲染器与 `KlineChart` 组件、参数与指标库弹窗

**Files:**
- Create: `src/web/indicatorsClient.ts`, `src/web/kline/renderKline.ts`, `src/web/kline/KlineChart.tsx`, `src/web/components/ParamModal.tsx`, `src/web/components/IndicatorLibraryModal.tsx`, `src/web/context/AppContexts.ts`, `tests/klineChart.test.tsx`

**Interfaces:**
- Consumes: Task 2 `computeIndicator, INDICATOR_DEFS, defaultIndicatorParams, IndicatorRenderSpec`；Task 7 `viewState.ts` 全部纯函数；Task 1 `KlinePayload, Trade, PositionSnapshot, KlineKind`；antd `Modal, InputNumber, Input, Button`。
- Produces（Task 10 `App` 与 Task 13 E2E 依赖）:
  - `src/web/context/AppContexts.ts`（先在本任务创建，Task 10 在根上包 `<AppContext.Provider>`）：
    - `interface AppOverlayContextValue { overlayCount: number; registerOverlay: (delta: number) => void }`
    - `export const OverlayContext = React.createContext<AppOverlayContextValue>({ overlayCount: 0, registerOverlay: () => {} })`
    - `export function useOverlayCounter(open: boolean): void`：在 内部用精确配对的 effect：`useEffect(() => { if (!open) return; ctx.registerOverlay(1); return () => ctx.registerOverlay(-1); }, [open, ctx.registerOverlay])`（只有 `open === true` 时挂一个 +1，关闭或组件卸载自动执行 cleanup -1；`registerOverlay` 用 `useCallback((d) => setOverlayCount(c => Math.max(0, c + d)), [])` 保持稳定引用）。供所有 Modal/Drawer 调用保证打开弹窗时计数 >0。组件内部挂载子 Modal（参数弹窗、指标库弹窗）时直接调用该 hook 管理计数。
  - `src/web/indicatorsClient.ts`：`getIndicatorSpec(id: IndicatorId, bars: KBar[], params: Record<string, number>, extra?: { score?: (number | null)[]; rank?: (number | null)[] }): IndicatorRenderSpec`（内部 `Map` 缓存 key = `id + '|' + JSON.stringify(params)` 挂载在按 `bars` 引用索引的 `WeakMap` 上；`bscore`/`brank` 的 `extra` 变化时也纳入缓存版本或直接对 `bscore`/`brank` 不缓存小开销）。
  - `src/web/kline/renderKline.ts`（**纯函数输出 SVG 字符串，可在 Node/Vitest 直接断言，不依赖 DOM 尺寸**）：
    - `renderMainKlineSvg(args: { width: number; height?: number; payload: KlinePayload; s: number; e: number; inspectBarIdx: number; cursorBarIdx: number; view: KlineViewState; overlays: ReturnType<typeof computeTradeOverlays>; dispBars: KBar[] /* 已按 raw 或 qfq 换算好的与 payload.dates 对齐的 bars */; specLines: IndicatorRenderSpec[] /* 主图叠加指标 spec 数组 */ }): string`
      输出 `<svg class="kline-main-svg" viewBox="0 0 ${width} ${height}">...</svg>`（`height` 默认 `290`）；主图每条叠加指标线**统一** `<path class="overlay-line" data-line-label="MA5" ...>`（含 MA/EMA/BOLL 各条线，均带精确 `data-line-label` 与 `class="overlay-line"`；BOLL 填充带 `<polygon class="boll-band">` 不带 `overlay-line`），图例可点击元素 `<g data-line-off="MA5" style="cursor:pointer">` 包裹文字，BOLL 填充 `<polygon class="boll-band" ...>`，蜡烛 `<rect class="candle-up"|class="candle-down">`，买卖点 `<g class="mark-buy" data-date="...">` / `<g class="mark-sell" ...>`，十字线 `<line class="crosshair-v">` **仅当 `inspectBarIdx >= 0` 时**画在 `inspectBarIdx` 对应 x 位置，`inspectBarIdx < 0` 时不画十字线且所有图例/读数标签显示 `'--'`（`cursorBarIdx` 参数仅作为游标参考信息保留，不再另画一条与读数不一致的竖线）。
    - `renderSubStageSvg(args: { width: number; payload: KlinePayload; s: number; e: number; inspectBarIdx: number; view: KlineViewState; subSpecs: IndicatorRenderSpec[] /* 顺序与 view.viewSubs 一致 */ }): { svg: string; height: number }`
      返回 `height = STAGE_H[view.stageSize]`（`{ compact: 200, normal: 290, roomy: 420 }`）的 `<svg class="kline-sub-svg" viewBox="0 0 ${width} ${height}">...</svg>`；每个窗格有 `<g class="sub-pane" data-sub-id="macd">`、22px 标题带背景 `<rect class="sub-header-bg">`、窗格内操作文字 `<text data-sub-action="solo|cfg|remove" data-sub-id="...">`、折线 `<path class="sub-line">`、柱 `<rect class="sub-bar">`、左侧 Y 轴上下刻度文本 `<text class="y-tick-max">`（上标大值）与 `<text class="y-tick-min">`（下标小值）。各数值数组在画 `<path d="M...">` 时使用 `payload.bars` 对应的下标（因为指标基于完整 `payload.bars` 序列计算，值数组下标与 `payload.bars` 下标一致——**所以绘图循环 `for (i = s; i <= e; i++)` 里 `values[i]` 与 `bars[i]` 是同一根 K 线**，接口非常干净）。
  - `src/web/kline/KlineChart.tsx`：`export function KlineChart(props: KlineChartProps)`（`KlineChartProps` 定义如下并 export）：
    ```ts
    export interface KlineChartProps {
      instanceKey: string; kind: KlineKind; code: string;
      payload: KlinePayload | null; loading: boolean; missingReason?: string | null; maskFuture: boolean;
      isBoard: boolean; hasBoardScore?: boolean;
      trades: Trade[]; positions: PositionSnapshot[]; curDate: string;
      focused: boolean; onFocus: () => void; onBlur: () => void;
      shortcutsSuspended: boolean; extraHeader?: React.ReactNode; testId?: string;
    }
    ```
    - 根 DOM：`<div className={...} data-testid={props.testId ?? (props.isBoard ? 'board-kline-card' : 'stock-kline-card')} data-instance-key={props.instanceKey} data-focused={String(props.focused)} ...>`（供 E2E 判断聚焦态）。
  - `ParamModal.tsx`：`export function ParamModal(props: { open: boolean; title: string; paramsDef: ParamDef[]; values: Record<string, number>; onOk: (vals: Record<string, number>) => void; onCancel: () => void }): JSX.Element`（内部使用 antd `Modal` + `InputNumber`，打开期间调 `useOverlayCounter(open)`）。
  - `IndicatorLibraryModal.tsx`：`export function IndicatorLibraryModal(props: { open: boolean; isBoard: boolean; hasBoardScore: boolean; subIds: IndicatorId[]; onToggle: (id: IndicatorId) => void; onClose: () => void }): JSX.Element`（antd `Modal` + `Input` 搜索 + 分类按钮组 + 3 列网格卡片，每项带 `data-testid="lib-item-<id>"`，弹窗 body 容器带 `data-testid="indicator-lib-modal"`，只显示白名单指标，`bscore`/`brank` 仅在 `isBoard && hasBoardScore` 时出现；**弹窗内标题/分类名/搜索 placeholder/指标描述一律不出现「因子」二字**；打开期间调 `useOverlayCounter(open)`）。

- [ ] **Step 1: 写失败测试 `tests/klineChart.test.tsx`（文件首行 `// @vitest-environment jsdom`）**

  关键测试（用 `@testing-library/react` 的 `render`, `fireEvent`, `screen`；jsdom 下 `clientWidth` 为 0 时组件 fallback 宽度 1000，因此测试宽高正常）：
  1. 渲染默认 `KlineChart`（构造长度 200 的 `payload`，`curDate` 取中段日期，`trades` 含一条早于 `curDate` 和一条晚于 `curDate`）：默认主图含 MA 线 `<path class="overlay-line">`，副图显示 `MACD(12,26,9)` 标题文本；开启 `BOLL` chip（点击 `[data-testid="chip-boll"]`）后出现 `<polygon class="boll-band">`。
  2. MA60 单线开关：初始断言 `screen`/容器内 `querySelectorAll('path.overlay-line[data-line-label="MA60"]').length === 1`，点击图内 `[data-line-off="MA60"]` 后该选择器计数变为 **0** 且图例文字含 `(隐)`，再次点击恢复为 **1**（用精确标签选择器，不靠模糊的 innerHTML 子串）。
  3. **未聚焦滚轮不拦截、聚焦滚轮才生效（Review Focus 规则）**：
     - 未聚焦（`focused=false`）时，在 `.kline-main-svg` DOM 元素上 dispatch `new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })` → 断言 `ev.defaultPrevented === false` 且 `span` 文本不变。
     - 用按钮回调模拟聚焦（`render` 时传 `focused` state 包裹组件，点 SVG 触发 `onFocus`）或直接重渲染传 `focused=true`：dispatch `deltaY` wheel → `ev.defaultPrevented === true` 且根组件暴露的调试属性 `data-ypan`（根 div 上固定写 `data-span={view.span}`、`data-ypan={view.yPan.toFixed(3)}`、`data-shift={view.shift}`、`data-cursor-idx={cursorBarIdx}` 四个属性，方便测试精确断言内部视图状态）变化而 `data-span` 不变；`deltaX=120` wheel → `data-shift` 改变而 `data-ypan` 不变；`ctrlKey: true` wheel → `data-span` 变小。
  4. 遮罩未来铁律组件级验证：传入 `maskFuture={true}`，设 `curDate` 在中间某天、`maskFuture={true}`，断言 SVG 中不存在 `data-date` 晚于 `curDate` 的 `.mark-buy` 或 `.mark-sell`；点击 `▶` 平移按钮多次后 `computeKlineWindow` 仍不画出游标右侧的未来蜡烛（断言渲染出的 `<rect class="candle-up|down">` 对应最大 bar 日期 `<= curDate`——给蜡烛 `<rect>` 加 `data-date` 属性便于断言！）。
  5. 副图 `viewSubs` 行为：点击副图 `VOL` Tab 的小圆点（`[data-testid="pin-sub-vol"]`）后副图同时出现 `MACD` 与 `VOL` 两个 `.sub-pane`，且根 div 上副图 SVG 的高度属性保持舞台默认 `290`；点击 `VOL` 窗格里的 `⚙参数`（`[data-sub-action="cfg"][data-sub-id="macd"]`）打开 antd Modal，把第一个 `InputNumber` 值改为 6、第二个改 13、第三个改 5 点确定后标题变为 `MACD(6,13,5)`。
  6. 指标库白名单：点击「+ 副图指标」按钮打开 `IndicatorLibraryModal`，搜索框输入 `振幅` 出现 `日振幅`，清空搜索后整个 `[data-testid="indicator-lib-modal"]` 的 `textContent` **既不含 `'ma20_bias'` 也不含 `'因子'`**；板块组件（`isBoard=true` 且有 `hasBoardScore`）能看到 `板块排名`。
  6.5 **停牌日与上市前游标回退（Review Focus #3）**：构造 `payload.dates` 不含某日 `D`（例如 `D` 是停牌日，位于中间）且 `maskFuture={false}` 时传 `curDate=D`，断言根 div 的 `data-cursor-idx` 等于 `dates` 中最后一个小于 `D` 的日期下标（不是最后一根 bar 下标）；再传早于首个 bar 日期的 `curDate` 且 `maskFuture={true}`（`data-cursor-idx` 为 `-1`），断言 SVG 中不渲染游标竖线（`.crosshair-v` 数量为 0）、指标数值区显示 `--`，且 SVG 中蜡烛 `<rect>`（`.candle-up`/`.candle-down`）数量为 **0**（上市前绝不画任何未来 K 线蜡烛）。
  6.6 **指标必须基于完整序列计算而非可视窗口切片（DOM 数值断言，无需 mock）**：构造长度 300 的 `payload`（`close[i]` 取确定性非线性序列如 `10 + i*0.1 + (i%7)`），`curDate = payload.dates[150]`，通过向主图容器派发多次 `ctrlKey: true, deltaY: 120` 的 `WheelEvent`（聚焦态）把 `data-span` 缩到最小值 **15**（此时窗口内只有 15 根 bar，若错误地对窗口切片算 MA60 将全为 null 显示 `--`），断言 MA60 图例标签文本中显示的数值等于手算 `mean(bars.slice(150 - 60 + 1, 151).map(b => b.close))` 保留 2 位小数的字符串（`toContain(expected.toFixed(2))`）。
  7. 纯函数 `renderMainKlineSvg` / `renderSubStageSvg` 快速断言：上标 `y-tick-max` 的数值大于下标 `y-tick-min`；`width=525` 传入时输出 `viewBox="0 0 525 290"` 且文字 `font-size` 保持 `10.5`/`11`（不随宽度缩小）。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/klineChart.test.tsx`
  Expected: FAIL（组件/函数不存在）。

- [ ] **Step 3: 实现渲染器、组件与弹窗**

  实现关键要点（必须遵守）：
  - **原生非 passive wheel 监听**：在 `KlineChart` 的 `useEffect` 中对主图 SVG 容器 DOM 节点（用 ref 指向包裹 SVG 的 `div`，事件挂在容器 `div` 上并判断 `svg.contains(e.target)`）执行 `el.addEventListener('wheel', handler, { passive: false })`，cleanup 时 `removeEventListener('wheel', handler)`。**禁止用 React `onWheel` prop**（React 18/19 根节点 passive 监听会导致 `preventDefault()` 失效并在控制台报错）。
  - handler 逻辑：若 `!props.focused || props.shortcutsSuspended` → 直接 `return`（不 `preventDefault`）；否则 `e.preventDefault()`：`ctrlKey || metaKey` → 调 `zoomKline(view, Math.max(0.7, Math.min(1.4, Math.exp(e.deltaY * 0.0022))), anchorFrac, { dayBarIdx: cursorBarIdx, totalBars: dispBars.length, maskFuture: props.maskFuture })`（直接传 `cursorBarIdx` 含 `-1`，由 `computeKlineWindow` 统一处理边界；`anchorFrac` 由鼠标相对绘图区左/宽算并夹紧在 `[0,1]`）；否则 `dx = e.deltaX, dy = e.deltaY`（`e.shiftKey` 且 `|dx|<|dy|` 时交换 `dx=dy, dy=0`）；`|dx| > |dy|` → `panKlineX`；其余 → `panKlineY`。
  - **十字线与读数索引（唯一规则，无第二分支）**：先用 `indexAtOrBefore(payload.dates, curDate)` 计算 `cursorBarIdx`（绝不回退 `n-1`）。令 `hoverIdx: number | null` 为鼠标当前在可视窗口 `[s, e]` 内悬停的下标（不在窗口内或未悬停为 `null`）。定义读数索引 `readIdx = (hoverIdx !== null && hoverIdx >= s && hoverIdx <= e) ? hoverIdx : (cursorBarIdx >= s && cursorBarIdx <= e ? cursorBarIdx : -1)`，把 `inspectBarIdx={readIdx}` 传给 `renderMainKlineSvg`/`renderSubStageSvg`：**当 `inspectBarIdx < 0` 时主图图例数值与副图读数一律渲染 `'--'`，渲染器绝不自行回退到 `e` 或 `bars.length-1`**。十字线只在 `readIdx >= 0` 时画在 `x(readIdx)` 位置（`renderMainKlineSvg` 画十字线使用 `inspectBarIdx`；`cursorBarIdx` 参数仅用于决定默认游标高亮位置，当 `cursorBarIdx >= s && cursorBarIdx <= e` 时画一条细游标线/或在 `inspectBarIdx` 画十字线——统一为：**十字线只画一条，x 位置 = `inspectBarIdx >= 0 ? inspectBarIdx : 不画`**，`cursorBarIdx` 用于传给窗口函数计算 `s/e`）。
  - **数据宽度与自适应像素**：用 `ResizeObserver` 监听卡片容器宽度更新 `width` state（初始 1000），传给 `renderMainKlineSvg`/`renderSubStageSvg` 生成 `viewBox="0 0 ${width} ..."` 与 CSS `width: 100%; height: 290px / ${subH}px`（1:1 像素不缩放字体）。
  - **UI 属性与按钮约定（供测试和 E2E 定位）**：主图叠加 chip 分别为 `data-testid="chip-ma"` / `chip-ema` / `chip-boll` 且带 `data-on={on ? 'true' : 'false'}`；副图每个 Tab 的小圆点元素带 `data-testid={'pin-sub-' + id}`；副图「+ 副图指标」按钮带 `data-testid="btn-add-sub"`；主图工具栏左右平移按钮 `◀`/`▶` 分别带 `data-testid="kline-pan-left"` 与 `data-testid="kline-pan-right"`（点击等价于 `panKlineX(view, ∓10)` 并受 `computeKlineWindow` 遮罩边界约束）。
  - **状态持久化**：维护模块级 `Map<string, KlineViewState>` 按 `instanceKey` 缓存视图状态（隐藏组件卸载后再挂载用 `instanceKey` 取出即恢复），同时把 `mainIds`、`stageSize`、`priceMode` 写入 `localStorage['backRender:prefs:v1:' + instanceKey]`（读写用 `try/catch` 防隐私模式抛错）；`subIds`/`viewSubs`/`span` 由模块级 Map 在会话内记忆即可（切显隐不丢）。
  - 价格模式与指标输入：价格模式 `isBoard` 为 true 时强制 `priceMode='raw'`；`stock` 可切 `raw`/`qfq`：从完整 `payload.bars` 一次性算 `computeQfqSeries`（`useMemo` 按 `payload` 引用缓存）得到 `qfqBars` 与 `factorNorm`，`dispBars = priceMode === 'qfq' ? qfqBars : payload.bars`。指标调用规则一句话：**仅 `id === 'vol' || id === 'amt' || id === 'turn'` 三个调用传原始 `payload.bars`，其余所有指标（`ma/ema/boll/macd/kdj/rsi/wr/cci/bias/atr/atrp/amp/bscore/brank`）一律传完整 `dispBars` 加 `extra: payload.extra`**（参数 `view.params[id] ?? defaultIndicatorParams(id)`）；`computeTradeOverlays` 的 `priceAt(date, rawPrice)` 在 `qfq` 模式乘该日期经 `indexAtOrBefore(payload.dates, date)` 找到的 `factorNorm[idx]`（找不到则 1），`raw` 模式乘 1。组件内通过模块级 `Map` 缓存视图状态同时用 React `useState` 持有当前 `view` 快照，每次 view 变更同步写回 `Map`（保证组件重渲染与卸载重挂均一致）。
  - `InputNumber` 在 antd v6 中测试修改值：可用 `fireEvent.change(input, { target: { value: '6' } })` + blur 或直接测试 `ParamModal` 的 `onOk` 回调参数（组件单测里重点断言弹窗能打开、点击确认按钮触发 `onOk` 后标题更新；若 antd InputNumber 在 jsdom 输入模拟繁琐，可用测试直接触发内部 confirm 或验证 `onOk` 已用新参数更新 state——E2E 在真实浏览器里再操作一遍真实输入框）。

- [ ] **Step 4: 运行测试与类型检查**

  Run: `pnpm vitest run tests/klineChart.test.tsx && pnpm typecheck`
  Expected: 全部 PASS（若 `@testing-library/jest-dom` matcher 未引入在测试文件顶部 `import '@testing-library/jest-dom/vitest'`）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全量 PASS（无 git 命令）。

---

### Task 9: 主时间轴组件 `TimelinePanel`（展开/收起、吸顶细条、brush、播放）

**Files:**
- Create: `src/web/timeAxis/renderTimeline.ts`, `src/web/timeAxis/TimelinePanel.tsx`, `tests/timelinePanel.test.tsx`

**Interfaces:**
- Consumes: Task 7 `timelineMath.ts`（`idxFromClientX, clampBrushWindow, stepBrushView, findTradeStepIndex`）与 `indexAtOrBefore`；Task 1 `MarketPayload`。
- Produces（Task 10 `App` 消费）:
  - `export interface TimelinePanelProps {`
    `dates: string[];              // 当前方案截断后的回放日期轴（<= dataEndDate）`
    `equityNavs: (number | null)[]; // 策略净值（equity/initCash，与 dates 等长）`
    `hs300Navs: (number | null)[]; // 沪深300 归一净值（等长）`
    `extraBenchmarks?: { label: string; nav: (number | null)[] }[];`
    `posRatios: (number | null)[]; drawdowns: (number | null)[];`
    `marketAmtYi: (number | null)[]; // 全市场成交额（亿元，来自 market.totalAmt）`
    `tradeMarkers: { dayIdx: number; side: 'buy' | 'sell' }[]; // 买卖标记列表（dayIdx 在 0..dates.length-1 内）；组件内派生 tradeFlags 供「上/下一调仓」跳转`
    `dayIdx: number; onJump: (idx: number) => void;`
    `expanded: boolean; onExpandedChange: (exp: boolean) => void;`
    `playing: boolean; onPlayingChange: (playing: boolean) => void;`
    `speedMs: number; onSpeedMsChange: (ms: number) => void;`
    `maskFuture: boolean; onMaskFutureChange: (v: boolean) => void;`
    `focused: boolean; onFocus: () => void; onBlur: () => void;`
    `shortcutsSuspended: boolean;`
  `}`
  - 组件根节点 `data-testid="timeline-root"` 且带 `data-day-idx={dayIdx}`、`data-playing={String(playing)}`（供 E2E 精确断言播放步数），展开面板 `data-testid="timeline-panel"`，展开态主图 SVG 固定 `data-testid="timeline-main-svg"`，收起态吸顶细条 `data-testid="sticky-timeline-bar"`，迷你曲线容器 `data-testid="mini-ribbon"`，大日期 `<span data-testid="timeline-date">`，收起/展开按钮 `<button data-testid="btn-toggle-timeline">`，前一天/后一天按钮分别为 `data-testid="btn-prev-day"` 与 `data-testid="btn-next-day"`；播放/暂停按钮带 `data-testid="btn-toggle-play"`；`timeline-root` 额外带 `data-speed-ms={speedMs}`（供 E2E 读取当前步进毫秒后用 `page.clock` 精确推进）。
  - 导出纯渲染辅助（签名一次写全，禁止 `...` 省略参数）：
    ```ts
    export const TIMELINE_PAD_L = 58;
    export const TIMELINE_PAD_R = 22;
    export function renderTimelineSvg(args: {
      width: number; height?: number;
      dates: string[]; equityNavs: (number | null)[]; hs300Navs: (number | null)[];
      subValues: (number | null)[]; subKind: 'pos' | 'dd' | 'amt';
      viewS: number; viewE: number; dayIdx: number; maskFuture: boolean;
      tradeMarkers: { dayIdx: number; side: 'buy' | 'sell' }[];
    }): string;
    ```
    返回单个 `<svg class="timeline-svg" viewBox="0 0 ${width} ${height ?? 240}">` 字符串：上部主图净值线（策略 `#38bdf8` 实线、沪深300 `#f59e0b` 虚线），下部副图条（按 `subKind` 绘制 `subValues`），底部 brush 拖拽区 `<rect data-brush-part="l|mid|r">`，游标竖线 `<line class="tl-cursor">`，遮罩 `<rect class="future-mask">`（`maskFuture` 时盖住游标之后区域），买卖三角 `<path class="tl-buy-mark" data-day-idx="...">` 与 `<path class="tl-sell-mark" data-day-idx="...">`（横向间隔 < 10px 时抽稀跳过；`maskFuture` 为 true 时只画 `dayIdx <= 当前 dayIdx` 的标记）。
  - `TimelinePanel` 内部管理局部 UI 状态：`viewS, viewE`（brush 窗口比例，初值 `{0, 1}`，用 `{ viewS: 0, viewE: 1 }` state 或两个 state 均可）、副图指标选择 `'pos' | 'dd' | 'amt'`（默认 `'pos'`）、`sticky`（吸顶开关，默认 `true`）、跳日期输入字符串（用 antd `Input` 宽 115px，固定 `data-testid="input-jump-date"`）。播放 timer 用 `useEffect` 在 `playing === true` 时按 `speedMs` `setTimeout` 步进：若 `dayIdx + 1 < dates.length` 调 `onJump(dayIdx + 1)`，否则调 `onPlayingChange(false)`（cleanup `clearTimeout`）；任何手动点主图、点前后按钮、拖 slider 都先 `onPlayingChange(false)`。组件内维护 `tradeFlags: boolean[]`（由 `tradeMarkers` 派生：`flags[m.dayIdx] = true`）供「上/下一调仓」使用。播放自动移窗：`useEffect(() => { setViewS/viewE 按 ensureCursorInBrush(viewS, viewE, dayIdx, dates.length) 更新 }, [dayIdx])`（用函数式 `setWin(w => ensureCursorInBrush(w.viewS, w.viewE, dayIdx, dates.length))` 返回新对象，仅当结果有变化才 set 防死循环）。
  - 主图点击/拖动跳转：用原生 `onPointerDown` / `onPointerMove`（React 合成 pointer 事件无 passive 问题）在 `data-testid="timeline-main-svg"` 的 SVG 上监听，`onPointerDown` 时 `e.stopPropagation()`、调 `onFocus()`、`e.currentTarget.setPointerCapture?.(e.pointerId)`（可选链调用，兼容 jsdom），按 `idxFromClientX` 计算索引并 `onJump(idx)`；拖动时连续 `onJump`；`onPointerUp` 结束拖动。主图 `wheel` 同样用原生 `addEventListener('wheel', ..., { passive: false })`：未 `focused` 直接 return，聚焦且 `ctrlKey||metaKey` 缩放 `viewS/viewE`，聚焦横向平移 `viewS/viewE`。
  - 快捷键 `T` 和方向键跳转**不在本组件绑定**（统一由 Task 10 `App` 的全局键盘 hook 处理，调 `onExpandedChange`/`onJump`，避免双重触发）。

- [ ] **Step 1: 写失败测试 `tests/timelinePanel.test.tsx`（`// @vitest-environment jsdom`）**

  断言（所有渲染测试均传固定 `tradeMarkers`，如 `[{ dayIdx: 2, side: 'buy' }, { dayIdx: 8, side: 'sell' }, { dayIdx: 15, side: 'buy' }]`，`dates` 长度 30）：
  - 默认展开：存在 `timeline-panel` 与 `timeline-date`；点击 `btn-toggle-timeline` 调 `onExpandedChange(false)`（用受控包裹组件更新 state）后 `timeline-panel` 消失、`sticky-timeline-bar` 和 `mini-ribbon` 出现，且 `sticky-timeline-bar` 内联 `style.position` 为 `'sticky'`；取消勾选「吸顶」复选框后 `sticky-timeline-bar` 的 `style.position` 变为 `'relative'`。
  - 点击 `timeline-main-svg`：mock 该 `svg.getBoundingClientRect()` 返回 `{ left: 0, top: 0, width: 1000, height: 240, right: 1000, bottom: 240, x: 0, y: 0, toJSON() {} }`，用 `fireEvent.pointerDown(svg, { clientX: 58 + (1000 - 58 - 22) * 0.5, pointerId: 1 })` → 断言 `onJump` 被调用且参数接近中点索引（容差 ±2）且 `onPlayingChange` 被以 `false` 调用。
  - 点击「下一调仓」按钮跳到下一条 `tradeMarkers` 所在的索引（例如初始 `dayIdx=0` 时跳到 `2`）；「上一调仓」从 `dayIdx=8` 跳到 `2`。
  - 播放推进测试（**必须用受控 wrapper 把 `onPlayingChange` 接到 state**，否则 `playing` prop 永远 false 计时器不会启动）：wrapper 内 `const [playing, setPlaying] = useState(false)` 传给组件，`vi.useFakeTimers()` 后点击播放按钮断言 `data-playing === 'true'`，`vi.advanceTimersByTime(speedMs)` 断言 `onJump` 被以当前 `dayIdx + 1` 调用一次（`afterEach` `vi.useRealTimers()`）。
  - 纯函数 `renderTimelineSvg` 标记与遮罩断言：传入含 `dayIdx` 为 `2, 8, 15` 的 `tradeMarkers` 与 `dayIdx: 8, maskFuture: true`，输出 SVG 含 `class="tl-buy-mark"` 与 `class="tl-sell-mark"` 且含 `data-day-idx="2"`、`data-day-idx="8"`，**不含 `data-day-idx="15"`**（未来买卖标记在遮罩开启时不渲染）。
  - 遮罩勾选框切换调用 `onMaskFutureChange`。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/timelinePanel.test.tsx`
  Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `renderTimeline.ts` 与 `TimelinePanel.tsx`**

  - 视觉细节按 spec §7.2：策略净值线 `#38bdf8`、沪深300 线 `#f59e0b` 虚线，当前游标白竖线 + 蓝圆点 + 顶部日期标签；未来遮罩区画半透明深色 `<rect class="future-mask">` 盖住游标之后的曲线区域（遮罩开关开启时）；买卖点三角标记抽稀（最小水平间隔 ≥ 10px）画出，且在 `maskFuture` 开启时只画 `<= dayIdx` 的调仓标记。
  - 底部 brush 用 pointer 事件拖两端手柄 `l`/`r`（对应 `viewS`/`viewE`）与中间 `mid` 平移，步进按钮（全段、近1/3段、近1/9段、定位当前游标附近）调 `stepBrushView`。
  - 上/下一调仓按钮用 `tradeFlags` 调 `findTradeStepIndex(flags, dayIdx, dir)` 后 `onJump`（返回原索引说明没有更多调仓日，停留在原地）。跳日期输入框回车或点「跳转」按钮时：若匹配 `/^\d{4}-\d{2}-\d{2}$/` 用 `indexAtOrBefore(dates, inputVal)` 找最近交易日（若 `-1` 则跳 `0`）`onJump`。
  - 所有按钮使用 antd `Button`（`size="small"`），下拉用 antd `Select`（`size="small"`），避免原生控件样式与暗色主题突兀。

- [ ] **Step 4: 运行测试与类型检查**

  Run: `pnpm vitest run tests/timelinePanel.test.tsx && pnpm typecheck`
  Expected: 全部 PASS。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全量 PASS（无 git 命令）。

---

### Task 10: DataProvider、页面组装（antd + 自绘 K 线 + 主时间轴）与快捷键隔离

**Files:**
- Modify: `src/web/main.tsx`, `src/web/index.css`（替换/填充 Task 1 占位）, `index.html`（确认引用 `/src/web/main.tsx`）
- Create: `src/web/data/DataProvider.ts`, `src/web/App.tsx`, `src/web/components/MarketStrip.tsx`, `src/web/components/SelectionPanel.tsx`, `src/web/components/FactorCard.tsx`, `src/web/components/OverviewModal.tsx`, `src/web/components/TradesDrawer.tsx`, `src/web/state/selectors.ts`, `tests/app.test.tsx`

**Interfaces:**
- Consumes: Task 8 `KlineChart`（含 `testId`、`maskFuture` props）与 `OverlayContext, useOverlayCounter`；Task 9 `TimelinePanel`；Task 5 `topBoardsAt`（`src/shared/sectorScores.ts` 纯函数）；Task 3 已建的 `src/shared/snapshots.ts` 纯函数 `positionsAtDate` 与 `candidatesAtDate`（**直接从 `src/shared/snapshots.ts` import，严禁从 `src/normalize/positions.ts` 导入**，避免把 Node `fs` 打进浏览器 bundle）。（本任务文件总览表 `src/shared/snapshots.ts` 标注已由 Task 3 创建。）
- Produces（Task 13 E2E 使用这些 `data-testid` 与交互）:
  - `src/web/data/DataProvider.ts`：
    ```ts
    export type PlanDataKind = 'daily' | 'positions' | 'candidates' | 'events' | 'trades';
    export interface DataProvider {
      loadManifest(): Promise<Manifest>;
      loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T>; // 参数统一为方案 id（planId），绝不传 fileKey！
      loadMarket(planId: string, priorityDate?: string): Promise<MarketPayload>;
      loadKline(kind: KlineKind, code: string): Promise<KlinePayload | { missing: true; reason: string }>;
    }
    export class RemoteDataProvider implements DataProvider {
      constructor(baseUrl?: string, runId?: string) // 默认读 location.search 的 run（无则先 GET /api/runs 取第一个 run 或展示「未指定 run」选择列表）
      // loadManifest: 若 runId 未给则从 location.search 的 run 参数取，仍无则先 GET /api/runs 取第一个 run（无则抛中文错）；
      // loadPlanData(kind, planId): fetch(`${baseUrl}/api/runs/${encodeURIComponent(runId)}/data/${kind}/${encodeURIComponent(planId)}`);
      // loadMarket(planId, priorityDate): fetch(`.../market?planId=${encodeURIComponent(planId)}${priorityDate ? '&date=' + encodeURIComponent(priorityDate) : ''}`);
      // loadKline(kind, code): fetch(`.../kline?kind=${kind}&code=${encodeURIComponent(code)}`)，遇到 404 JSON {missing:true} 返回该对象而不 throw；其它非 2xx 或网络错误也返回 `{ missing: true, reason: '行情加载失败：...' }` 让卡片显示空态不白屏。
    }
    ```
  - 页面关键 `data-testid` 清单（固定给 E2E 用）：
    - `btn-overview`（收益总览按钮）、`overview-modal`、`btn-trades`（成交明细按钮）、`trades-drawer`、`btn-data-sources`、`data-sources-modal`。
    - `mkt-strip`（市场环境条容器）、`acct-kpis`（账户 KPI 容器）、`kpi-equity`、`kpi-cum-return`、`btn-index-hs300`（市场环境条中沪深300 chip/按钮，点击打开沪深300 指数 K 线弹窗 `activeModal='indexHs'`，弹窗内渲染沪深300 `KlineChart` 供 Task 11/13 测试）。
    - `board-selection-card`、`stock-selection-card`、`selection-panel`（左侧容器）。
    - `kline-view-bar`（仅在 `layers.sector && layers.stock` 显示），按钮 `kv-stock` / `kv-sector` / `kv-both`，排列按钮 `kv-arr-side` / `kv-arr-vertical`（仅 `kv-both` 激活时渲染）。
    - K 线卡片 `testId`：主个股传 `'stock-kline-card'`，主板块传 `'board-kline-card'`，无板块时的参考行业图传 `testId='ref-kline-card'`，纯净值模式沪深300 参考图传 `testId='ref-index-kline-card'`。
    - 左栏「展开行业参考」按钮 `btn-ref-sector`（仅 `!layers.sector && layers.stock` 且有 `sectorCode` 时可用）。
  - 页面状态模型（在 `App.tsx` 用 `useReducer` 或 `useState` 集中管理）：
    - `manifest, activePlanId, planData: { daily, positions, candidates, events, trades }`、`dayIdx`、`focusStockCode, focusSectorCode`、`focusKind: 'stock' | 'board'`（初始与保持规则严格按 spec §7.4：`focusStockCode` 初始取首日第一持仓 → 首日第一候选 → 第一 trade → null；`focusSectorCode` 取首日 `topBoardsAt` Top1 → 第一持仓板块 → null；`focusKind` 初始为 `layers.stock !== false ? 'stock' : 'board'`；**切日期/播放不改变这三个焦点状态**）、`kViewMode: 'stock'|'sector'|'both'`（默认：当 `layers.stock` 为 false 且 `layers.sector` 为 true 的纯板块模式为 `'sector'`，其余情况默认 `'stock'`；双 false 模式右栏固定走 `ref-index-kline-card` 分支）、`kArrange: 'side'|'vertical'`（默认 `'side'`）、`showRefSector`（默认 `false`）、`maskFuture`（默认 `true`）、`expanded`（时间轴展开默认 `true`）、`playing`、`focusedTarget`（`'tl' | 'stock' | 'board' | 'ref' | 'refIdx' | null`，全局只一个聚焦目标）、`activeModal: 'overview'|'trades'|'ds'|'indexHs'|null`。
  - 全局防白屏错误角标（spec §9.3）：`App` 内维护 `errors: string[]` state，`useEffect` 注册 `window.addEventListener('error', onErr)` 与 `window.addEventListener('unhandledrejection', onRej)`（`onErr` 调 `e.preventDefault()` 并把 `e.message || String(e.error)` 追加进 `errors`），同时在 `App` 与 `AppInner` 之间包一个 React class 组件 `ErrorBoundary`（捕获渲染异常时把错误写入 `errors` 并渲染一个带「重试」按钮的中文错误卡片而非白屏）。只要 `errors.length > 0` 就渲染非阻塞折叠角标 `<details data-testid="error-badge"><summary>运行异常 ({errors.length})</summary><ul>...</ul></details>`（固定右下角定位，`zIndex` 高但不遮挡正常操作）；无错误时 DOM 中**不存在** `error-badge`。
  - `src/web/state/selectors.ts`（纯函数，便于单测与 jsdom 断言）：`computeAccountMetrics(daily: DailyRow[], dayIdx: number, initCash: number): { equity, cumReturn, dayReturn, drawdown, posRatio, cashRatio }`（从 `daily` 前 `0..dayIdx` 峰值算 `drawdown`）；`computeFactorCardData(args: { item: PositionItem | undefined; candidate: CandidateItem | undefined; barsAligned: (KBar | null)[]; inspectIdx: number; kind: 'stock' | 'board' }): { title: string; pairs: { k: string; v: string }[]; isFallback: boolean }`（有 `factors` 用 `factors`；无则按 K 线算 20/60 日动量、RSI14（调 `computeIndicator('rsi', ...)`）、20日乖离、换手率、5日量比、ATR%，板块加排名——测试断言无 `factors` 时返回 `isFallback: true`）。

- [ ] **Step 1: 写失败测试 `tests/app.test.tsx`（`// @vitest-environment jsdom`）**

  用一个内存 `FakeDataProvider`（实现 `DataProvider` 接口返回构造好的两份方案 `P1`、`main` 数据；**故意让 `manifest.plans` 的 `id` 与 `fileKey` 不同**，如 `{ id: 'P1', label: '方案P1', fileKey: 'fkey_alpha' }` 和 `{ id: 'main', label: '主方案', fileKey: 'fkey_main' }`，`FakeDataProvider.loadPlanData` 内记录最后一次收到的 `planId` 参数并按 `planId` 查表返回数据——若组件错误地把 `fileKey` 传进来，Fake 查不到对应数据测试立即失败！）渲染 `<App provider={fakeProvider} initialRunId="r1" />`（`App` props 定义为 `{ provider: DataProvider; initialRunId?: string }`——方便测试注入 `FakeDataProvider`，线上 `main.tsx` 渲染 `<App provider={new RemoteDataProvider()} />`）：
  1. 两层数据：默认出现 `board-selection-card`、`stock-selection-card`、`factor-card`、`mkt-strip`；默认 K 线 `kViewMode` 为 `'stock'`（只存在 `stock-kline-card`，不存在 `board-kline-card`）。
  2. 点 `kv-sector` 后只剩 `board-kline-card`；点 `kv-both` 后两张卡都在，并出现 `kv-arr-side`/`kv-arr-vertical`；在个股卡开启 BOLL 后切 `kv-sector` 再切回 `kv-stock`，BOLL 仍开启。
  3. 无板块 `layers`（`sector:false, stock:true`）：不渲染 `board-selection-card`，渲染 `stock-selection-card` 与 `btn-ref-sector`；点 `btn-ref-sector` 后出现 `ref-kline-card` 且标题含「参考」。
  4. 纯板块 `layers`（`sector:true, stock:false`）：只有 `board-selection-card` 和 `board-kline-card`，无 `stock-selection-card`。
  5. 双 false `layers`：无 `board-selection-card` 与 `stock-selection-card`，显示 `ref-index-kline-card`（沪深300 参考）与数据说明文字。
  6. 焦点保持与未持仓提示：初始焦点股 A，通过点击 `btn-next-day`（给 `TimelinePanel` 的「后一天」按钮补 `data-testid="btn-next-day"`——Task 9 已有该 testid，直接用它）多次跳到 A 已卖出的日期（`App` 给日期输入跳转也支持）→ `stock-kline-card` 标题仍含 A 的代码并出现「当日未持仓」文本；左侧因子卡仍更新当日数值。
  7. 收益总览与成交明细：点 `btn-overview` 出现 `.ant-modal` 且含方案对比表文本；点 `btn-trades` 出现 `.ant-drawer`，点某行「看买点」按钮后抽屉关闭、`timeline-date` 变为该笔 `buyDate`、`stock-kline-card` 标题变成该股票代码（即便之前在「只看板块」模式也自动切到「只看个股」）。
  8. 弹窗快捷键隔离：打开 `btn-overview` 弹窗后，在 `document.body` 派发 `keydown`（`key: 'ArrowRight'`、`key: 't'`），断言 `timeline-date` 未变化、`timeline-panel` 未收起；按 `Escape` 弹窗关闭（`fireEvent.keyDown(document, { key: 'Escape' })` 或 antd Modal 关闭按钮，组件测试以点击关闭按钮/`onCancel` 触发的关闭断言为准，真实 Esc 由 Task 13 E2E 在浏览器验证）。
  10. **`planId` 参数与多方案切换**：初始 `FakeDataProvider` 收到的 `loadPlanData` 最后一个 `planId` 实参必须是 `'P1'`（或 `manifest.defaultPlan` 对应的 `planId`）而不是 `'fkey_alpha'`；用 antd Select（`data-testid="plan-select"`，给方案切换 Select 根加此 testid，测试用 `fireEvent.mouseDown` 打开下拉点选项或触发 change）切换到 `main` 方案后，`loadPlanData` 收到 `'main'`，左侧持仓列表与因子卡内容随之变为 `main` 方案的数据。
  11. **`focusKind` 与双图解耦**：点 `kv-both` 进入双图同屏后，点击左栏某板块行（使 `focusSectorCode` 变为该板块），断言 `factor-card` 显示该板块名称/代码（`focusKind` 变为 `'board'`），而 `stock-kline-card` 标题仍显示原 `focusStockCode`（未被篡改）；再点击左栏某个股，断言 `factor-card` 显示该个股（`focusKind` 回到 `'stock'`）。
  12. **因子卡当日性（spec §9.2 #11 单测层）**：构造某股在 `shares` 不变的连续日子里 `statusNote`/`factors` 于第 `k` 天变化，跳到第 `k-1` 天断言 `factor-card` 显示旧因子值，跳到第 `k` 天断言显示新因子值与状态标签。
  13. **错误角标防白屏**：初始 DOM 不含 `error-badge`；执行 `window.dispatchEvent(new ErrorEvent('error', { message: '测试运行异常', cancelable: true }))` 后用 `waitFor` 断言出现 `error-badge` 且文本含 `'测试运行异常'`，同时 `selection-panel` 或 K 线容器仍在 DOM 中（不白屏）。
  9. `computeFactorCardData` 与 `computeAccountMetrics` 纯函数断言（回撤取历史峰值后最大跌幅非正值、`factors` 优先于 fallback）。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/app.test.tsx`
  Expected: FAIL（`App` 等模块不存在）。

- [ ] **Step 3: 实现各组件、`App.tsx` 与全局快捷键**

  - **顶层 Provider 结构（避免在 Provider 外部消费自己的 context）**：外壳 `export function App(props: AppProps)` 只持有 `overlayCount` state 与稳定的 `registerOverlay = useCallback((d) => setOverlayCount(c => Math.max(0, c + d)), [])`，渲染 antd `<ConfigProvider theme={{ algorithm: theme.darkAlgorithm, token: { colorBgBase: '#0b1220', colorBgContainer: '#131c2e', colorBgElevated: '#1a2540', colorBorder: '#263350', colorText: '#e5ecf6', colorTextSecondary: '#8fa1bd', colorPrimary: '#38bdf8', borderRadius: 6 } }}>` 与 `<OverlayContext.Provider value={{ overlayCount, registerOverlay }}>` 包裹内部 `<AppInner {...props} />`；`AppInner` 和所有子组件都在 Provider **内部**消费 `OverlayContext`。所有 Modal/Drawer（顶层的收益总览/成交明细/数据源/指数弹窗，以及 `KlineChart` 内部的参数弹窗/指标库弹窗）统一调用 Task 8 的 `useOverlayCounter(open)` 挂到同一个计数上，保证任一层弹窗打开时 `overlayCount > 0`。
  - **全局键盘 hook（在 `App` 内 `useEffect` 绑定 `window` `keydown`）**：
    - 若 `overlayCount > 0` 或 `e.target` 是 `INPUT`/`TEXTAREA`/`SELECT` 或 `isContentEditable`：**直接 return**（`Esc` 由 antd Modal/Drawer 自身处理关闭）。
    - `key === 't' || key === 'T'` → `setExpanded(v => !v)`；`ArrowLeft` → 暂停播放并 `setDayIdx(i => Math.max(0, i - 1))`；`ArrowRight` → `setDayIdx(i => Math.min(daily.length - 1, i + 1))`。
    - 若 `focusedTarget` 是 K 线卡片（非 `'tl'` 且非 null）且未挂起：`+`/`=`、`-`/`_`、`0` 的视图缩放交由当前聚焦的 `KlineChart` 自己监听处理（`KlineChart` 在 `useEffect` 绑 `window` `keydown` 时同样先判断 `props.focused && !props.shortcutsSuspended` 再响应，`Esc` 在 `KlineChart` 里响应 `onBlur()`——`App` 层不重复处理 `+`/`-`/`0`/`Esc`）。
  - K 线数据加载（在 `App` 中 `useEffect`）：根据当前需要显示的标的集合（`focusStockCode`、`focusSectorCode`、参考行业 `refSectorCode`、参考指数 `'sh.000300'`）按需调 `provider.loadKline(kind, code)` 存入 `klineMap` state（key `${kind}:${code}`），已缓存不重复请求；正在请求中给 `loading=true`；返回 `{ missing: true, reason }` 时把 `missingReason` 传给对应 `KlineChart` 显示 antd `Empty`/`Alert` 空态而不是白屏。组件卸载后用 cancelled 标记避免过期响应覆盖新状态。
  - `MarketPayload` 加载与轮询：`useEffect` 依赖 `[activePlanId, dayIdx, market?.partial, market != null]`：仅当 `market == null` 或 `market.partial === true` 且当前无进行中请求时，调 `provider.loadMarket(activePlanId, curDate)`，返回后**按日期合并**到已有 `market`（以 `market.dates` 日期为键把非 null 的 `totalAmt/mainAmt/upCnt/downCnt` 合并更新，`hs300Close` 等非 null 也合并，`partial` 采用最新返回值的 `partial`）；若合并后 `partial === true`，启动一个 1.5 秒 `setTimeout` 再次触发拉取状态（组件卸载/方案切换时 `clearTimeout` 清理；一旦 `partial === false` 不再发起任何轮询）。
  - `TimelinePanel` 的 `curDate` 与 K 线游标一致性：传给 `KlineChart` 的 `curDate` 就是 `daily[dayIdx].date`（已保证 `<= dataEndDate`），K 线内部通过 `indexAtOrBefore` 定位当天或最近前一交易日 K 线。
  - `SelectionPanel` 细节（落实 `focusKind` 规则）：点板块行只更新 `focusSectorCode`（**不改 `focusStockCode`**），且当 `kViewMode !== 'stock'` 时把 `focusKind` 设为 `'board'`；点个股行更新 `focusStockCode` 并把 `focusSectorCode` 设为该股 `sectorCode`（若有），`focusKind` 设为 `'stock'`。切换 `kViewMode` 按钮时：切 `'stock'` 把 `focusKind` 设为 `'stock'`，切 `'sector'` 设为 `'board'`，切 `'both'` 保持当前 `focusKind`。「看买点/卖点」跳转时更新 `focusStockCode`、`focusKind='stock'` 并跳 `dayIdx`。两张 K 线卡绑定代码恒定解耦：个股卡 `code={focusStockCode}`、板块卡 `code={focusSectorCode}`。因子卡取数标的：`focusKind === 'board' && focusSectorCode`（或纯板块模式 `layers.sector && !layers.stock` 时的 `focusSectorCode`）取 `focusSectorCode` 对应标的，否则取 `focusStockCode`。给 `TimelinePanel` 传 `tradeMarkers`：由 `trades` 生成（`buyDate` 用 `dates.indexOf(buyDate)` 找到下标 `>=0` 时加 `{ dayIdx: idx, side: 'buy' }`，`sellDate` 非空同理加 `'sell'`）及 `dates/equityNavs/hs300Navs/posRatios/drawdowns/marketAmtYi`（与 `dates` 等长）。方案切换 Select 加 `data-testid="plan-select"`，因子卡根元素加 `data-testid="factor-card"`；`SelectionPanel` 所有板块行/个股行/候选行的可点击元素统一加 `data-code={code}` 属性（供 E2E 精确点击定位）；`kv-stock`/`kv-sector`/`kv-both` 按钮或段选项外层加 `data-on={kViewMode === 对应值 ? 'true' : 'false'}` 属性。无板块模式展示 `candidatesAtDate`（若有候选且非空）否则当日持仓列表。当日事件卡点击带 `code` 的事件链接时：若事件涉及个股则设 `focusStockCode = code`（不强制切显隐，除非当前 `kViewMode==='sector'` 且想查看个股？保持只更新焦点不改显隐即可）。
  - `Vite` 入口：项目根 `index.html` 写 `<div id="root"></div><script type="module" src="/src/web/main.tsx"></script>`；`src/web/main.tsx` 用 `createRoot(document.getElementById('root')!).render(<App provider={new RemoteDataProvider()} />)`（先不 StrictMode 双执行以免开发期测试计数副作用，正式构建也可用 `StrictMode` 只要 hook cleanup 正确——保持不套 StrictMode 简单稳妥）。

- [ ] **Step 4: 运行测试与类型检查**

  Run: `pnpm vitest run tests/app.test.tsx && pnpm typecheck`
  Expected: 全部 PASS（`window.matchMedia`、`ResizeObserver`、PointerCapture polyfill 已在 Task 1 的 `tests/setup.ts` 统一注册，组件测试文件首行 `// @vitest-environment jsdom` 即可直接使用 antd `Table`/`Modal`）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test && pnpm exec vite build`
  Expected: 单测全 PASS 且 Vite 能成功打包出前端产物（本步检查完跑一下 `pnpm exec vite build` 确保 React/antd 构建链没报错；`scripts/build-web.mjs` 内联脚本下一任务做）。

---

### Task 11: IIFE 内联构建脚本、离线 `buildOfflineSite` 完整实现与 `StaticDataProvider`（含 `file://` 立即实测）

**Files:**
- Create: `scripts/build-web.mjs`, `src/web/data/StaticDataProvider.ts`, `tests/offlineBuild.test.ts`, `tests/offlineFileUrl.test.ts`
- Modify: `src/server/offlineBuild.ts`（替换 Task 6 占位为完整实现）, `src/web/main.tsx`（支持 `static` 模式分支）, `package.json`（`build` 脚本改为 `"tsup && node scripts/build-web.mjs"`）, `src/market/service.ts`（导出 `ensureMarketComplete`）。**`vite.config.ts` 本任务无需修改**（`cssCodeSplit: false` 与 vitest `setupFiles`/`exclude` 已在 Task 1 一次配全）。

**Interfaces:**
- Consumes: Task 5 `loadKlinePayload` / `getMarketPayload` 与 `KlineContext`；Task 6 `readPlanDataFile`（来自 `src/server/runStore.ts`）；Task 4 `openDrivers`；Task 1 `paths.ts`；Task 10 `DataProvider` 接口与 `App`；`KlinePayload, KBar, Manifest` 类型。
- Produces:
  - `scripts/build-web.mjs`：执行 `vite.build()` 后生成 **`dist/web/index.html` 自包含前端壳**（内联 IIFE JS 与全部 CSS，**不含** `<script type="module">`、不含 `crossorigin` script、不含外链 `assets/*.js` 引用），在线服务与离线构建共用这一份 `dist/web/index.html`。
  - `buildOfflineSite(runDir: string, opts?: OfflineBuildOptions): Promise<{ siteDir: string; indexHtmlPath: string; exportedStocks: number }>`（`OfflineBuildOptions` 用 Task 6 定义的类型，含可选 `paths?: ResolvedPaths` 字段，测试必须传隔离 `paths` 防写默认缓存目录）。
  - `ensureMarketComplete(drivers: ResolvedDrivers, paths: ResolvedPaths, planId: string, dailyDates: string[], dataEndDate: string, onProgress?: (doneDays: number, totalDays: number) => void): Promise<MarketPayload>`（同步等待所有日期写进 `paths.marketCacheFile` 缓存后返回 `partial: false` 的 `MarketPayload`（内部最后调 `getMarketPayload(drivers, '', planId, dataEndDate, dailyDates, { prewarm: false, paths })` 读取组装，确保无遗漏）；DuckDB `isFastFullRange()` 为 true 时直接 `await getMarketDailyRange` 全段一次写缓存，baostock 慢路径把 `dailyDates` 按每 20 个交易日分块，每块 `await drivers.stocks.getMarketDailyRange(chunk[0], chunk[chunk.length-1], dataEndDate)` 后用短句柄 `openMarketCache` 写缓存关闭，块间 `await new Promise(r => setImmediate(r))` 让出事件循环并回调 `onProgress(doneDays, dailyDates.length)`）。
  - `StaticDataProvider`（`src/web/data/StaticDataProvider.ts`）：`export class StaticDataProvider implements DataProvider`（无参构造，读 `window.__BR_META__`（`Manifest` 含 `klineIndex`），同时实现内部 `scriptPromises = new Map<string, Promise<void>>()` 与 `ensureScript(relSrc: string): Promise<void>`）。
  - **离线数据文件命名、自初始化与变量约定（`offlineBuild.ts` 与 `StaticDataProvider.ts` 双方严格逐字一致）**：
    - 所有 JSON 序列化统一走 `safeJson(v) = JSON.stringify(v).replace(/</g, '\\u003c')`（`<` 替换为字面量 `\u003c` 六字符，JS 引擎执行时会解码回 `<`，同时杜绝 `</script>` 提前闭合）。
    - `window.__BACK_RENDER_MODE__ = 'static'` 与 `<meta name="back-render-site" content="1">` 内联在 `index.html` `<head>`。
    - `data/meta.js` 内容：`window.__BR_META__ = ${safeJson(manifestWithKlineIndex)};`（`klineIndex` 为 `Record<`${kind}:${code}`, { name, startDate, endDate, file }>`，`file` 固定为字符串 `` `data/kline/${kind}_${code}.js` ``）。
    - `data/kline_dates.js` 内容：`window.__BR_KLINE_DATES__ = ${safeJson(datesAxis)};`。
    - 各方案 5 种数据文件 `data/<kind>_<fileKey>.js`（`kind ∈ daily, positions, candidates, events, trades`，**每方案固定全部生成 5 个文件**，空数据写 `[]`）：
      ```js
      window.__BR_DATA__ = window.__BR_DATA__ || {};
      window.__BR_DATA__["daily:<fileKey>"] = <safeJson(数组)>; // key 前缀按文件 kind 分别为 daily/positions/candidates/events/trades
      ```
    - `data/market_<fileKey>.js` 内容（文件名用 `fileKey`，对象 key 用 `planId`）：
      ```js
      window.__BR_DATA__ = window.__BR_DATA__ || {};
      window.__BR_DATA__["market:<planId>"] = <safeJson(MarketPayload)>;
      ```
    - K 线文件 `data/kline/<kind>_<code>.js` 内容（`rows` 与 `__BR_KLINE_DATES__` 严格等长，`extra` 若存在也与 `__BR_KLINE_DATES__` 严格等长）：
      ```js
      window.__BR_KLINES__ = window.__BR_KLINES__ || {};
      window.__BR_KLINES__["<kind>_<code>"] = <safeJson({ kind, code, name, rows, extra? })>;
      ```
    - **所有数据 JS 文件都自带 `window.__BR_... = window.__BR_... || {};` 初始化**，因此即使单独执行任意一个文件（包括测试 `vm` 沙盒只给 `window = {}`）也不会抛 `TypeError`。

- [ ] **Step 1: 写失败测试 `tests/offlineBuild.test.ts` 与 `tests/offlineFileUrl.test.ts`**

  `tests/offlineBuild.test.ts`（Node 环境）：
  - `beforeAll`（超时 120s）执行 `pnpm exec tsup` 与 `node scripts/build-web.mjs` 确保 `dist/cli.js` 与 `dist/web/index.html` 已生成；用 `node:sqlite` 只读查 baostock `index_kline_d` 中 `sh.000300` 在 `'2023-05-01'..'2023-12-31'` 的真实交易日列表作 `daily` 日期，用 Task 3 `writeNormalizedRun` 写一个含 `dataEndDate='2023-12-31'` 的小 run（含 `600000, 000001` 两只持仓股、`881101` 板块、以及**只在 `candidates` 出现从未持仓**的 `600519`，全部指标/trades/positions 文件齐全），随后用**隔离临时 `paths`** 调 `buildOfflineSite(runDir, { paths: 隔离paths })` 生成默认完整包与另一个 `positionsOnly: true` 精简包。
  - 断言 `index.html` 存在、内容含 `<meta name="back-render-site" content="1">`、含 `window.__BACK_RENDER_MODE__`，且**不含** `type="module"` 与 `crossorigin`、不含 `http://` 或 `https://` 的 `<script src` 外链；**离线目录下不存在 `assets/` 外部脚本依赖**（`index.html` 自包含）。
  - 断言 `data/kline/stock_600519.js` **存在**（默认含候选股）；`meta.klineIndex` 的 key 集合与期望的 `` `${kind}:${code}` `` 集合**完全相等**，且 `Object.values(klineIndex).map(v => v.file).sort()` 与磁盘 `data/kline/` 下所有 `.js` 文件拼成 `data/kline/<文件名>` 后的排序数组**完全相等**（一一对应不多不少）。
  - **全量数据脚本 `vm` 自初始化与内容测试（沙盒只提供裸 `window = {}`，绝不预放 `__BR_DATA__`/`__BR_KLINES__`）**：用 `vm.runInNewContext(code, { window: {} })`（每次共用一个 sandbox `{ window: {} }`）把生成的**所有** `data/*.js`（含 `meta.js`、`kline_dates.js`、5 类方案文件、`market_*` 文件）与**所有** `data/kline/*.js` 逐个执行，断言**全部执行零异常**；执行完后断言 `sandbox.window.__BR_DATA__` 包含每个方案的 `'daily:'+fileKey` 等 5 个 key（且 `'daily:'+fileKey` 数组长度 `> 0`）以及每个方案的 `'market:'+planId` key（且对象 `dates.length > 0`、`partial === false`）；`Object.keys(sandbox.window.__BR_KLINES__).length` 等于 `Object.keys(klineIndex).length`。抽查 `stock_600000.js` 的每个非 null `rows[j]` 长度严格为 7，按 `__BR_KLINE_DATES__` 还原后与在线 `loadKlinePayload` 同参结果的 `date/close` 完全相等，且所有非 null 行对应日期 `<= '2023-12-31'`。
  - `--positions-only` 精简包断言：未持仓候选股 `600519` 不在 `klineIndex` 也不在 `data/kline/` 文件中，但 `stock_600000`（持仓股）仍在；且对每个已生成的 `data/market_<fileKey>.js` 用 `vm` 执行后对应 `__BR_DATA__['market:'+planId].totalAmt` 每个交易日位置均非 null（验证离线市场曲线完整非 partial）。

  `tests/offlineFileUrl.test.ts`（Node 环境，直接用 `import { chromium } from '@playwright/test'` 启动浏览器测真实 `file://`）：
  - 测试自包含准备 run（用上面同款小 run 构造 helper 函数或共享临时目录写入文件路径，注意 `vitest` 同一文件内测试共享 `beforeAll` 变量即可，两个测试文件之间不要依赖执行先后顺序），生成离线目录（默认完整版与 `--positions-only` 版）。**不需要也不启动本地 HTTP 服务**（本测试全程离线 `file://`）。
  - 用 `chromium.launch({ executablePath: process.env.BACK_RENDER_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })` 打开 `file://<indexHtmlPath>`：
    - 收集 `pageErrors`（`page.on('pageerror')`）、`consoleErrors`（`page.on('console', m => { if (m.type() === 'error') ... })`）、`failedRequests`（`page.on('requestfailed', ...)`）。
    - 等待 `[data-testid="stock-kline-card"]` 出现（超时 15s）且 `[data-testid="timeline-date"]` 文本匹配 `\d{4}-\d{2}-\d{2}`。
    - **验证 `loadPlanData` 与 `loadMarket` 真的按需加载了 script（专防 P0-3 空壳假通过）**：页面初始 HTML 只引了 `meta.js` 与 `kline_dates.js`，等首屏稳定后执行 `page.evaluate`：断言 `(window as any).__BR_DATA__` 中存在以 `'daily:'` 开头的键且其数组 `length > 0`，且存在以 `'market:'` 开头的键且其 `.dates.length > 0`（若 `StaticDataProvider` 偷懒只从空 `__BR_DATA__` 返回 `[]` 而不插 `<script>`，此断言立即失败）；同时断言账户 KPI `[data-testid="kpi-equity"]` 文本非空且不是 `'--'`。
    - 点击主时间轴 `btn-next-day` 两次，断言 `timeline-date` 文本确实发生变化；点击 `kv-both` 出现 `board-kline-card`；点击 `pin-sub-macd` 或切换副图 Tab 无报错；点击左栏候选股行 `[data-code="600519"]`（`data-code` 已在 Task 10 约定）成功渲染它的 K 线（卡片标题含 `600519`）。
    - 点击 `[data-testid="btn-index-hs300"]` 打开沪深300 指数 K 线弹窗（断言弹窗内出现 K 线 SVG），关闭弹窗。
    - 断言 `pageErrors`、`consoleErrors`、`failedRequests` 长度**全部为 0**。
    - 再新开 page 打开 `--positions-only` 版本页面，点击未打包候选股 `600519`：出现「本离线包未包含该标的行情」提示文本，且 `failedRequests` 仍为 **0**（无 404/失败 script 请求）。
    - `finally` 里 `await browser.close()` 确保 Chromium 不残留。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/offlineBuild.test.ts`
  Expected: FAIL（`build-web.mjs` 或完整 `buildOfflineSite` 尚未实现）。

- [ ] **Step 3: 实现 `build-web.mjs`、完整 `offlineBuild.ts`、`StaticDataProvider.ts` 与 `main.tsx` 静态分支**

  - `scripts/build-web.mjs`：用 `import { build } from 'vite'` 调用 `await build()`（确保读 `vite.config.ts` 中 `rollupOptions.output.format='iife'`、`inlineDynamicImports=true`、`entryFileNames='assets/app.js'`、`cssCodeSplit=false` 配置）；读取生成的 HTML、JS（`dist/web/assets/app.js`）与 CSS 文件（若存在 `dist/web/assets/*.css`）；把 `<script type="module" ...></script>` 标签整体替换为 `<script>/* IIFE */ ${js.replace(/<\/script/gi, '<\\/script')};</script>`（**转义 `</script` 防止字符串里的标签闭合 script**），把 `<link rel="stylesheet" ...>` 替换为 `<style>${css}</style>`；自检生成的 HTML **不包含** `type="module"` 与 `crossorigin=`，若包含则 throw 构建失败（防配置漂移破坏 `file://`）。写回 `dist/web/index.html`。
  - `offlineBuild.ts` 流程：
    1. 读 `runDir/manifest.json` 校验 `generator === 'back-render'` 与 `schemaVersion === 1`；`paths = opts?.paths ?? resolvePaths()`（支持 Task 6 `OfflineBuildOptions` 的 `paths` 字段）；`drivers = await openDrivers(manifest, paths, opts?.dataSources)`，`try ... finally { drivers.closeAll(); }` 保证关闭。`const dataEndDate = manifest.dataEndDate;`。
    2. 收集标的集合（按 spec §5.3）：用 `readPlanDataFile` 读取各方案 `positions`（经 `positionsAtDate` 或直接遍历快照 `items`）、`trades`、`candidates`、`events`；`stockCodes` 集合包含全部持仓/成交个股，再补候选个股（`positionsOnly` 为 true 时只保留持仓与成交个股；默认上限 `maxOfflineStocks` 默认 1500，超出时按候选出现频率降序保留并写 notes 说明截断数）排序去重；`boardCodes` = `manifest.sectorScores?.codes` ∪ 各方案数据中出现的 `board` 代码（`positionsOnly` 时只取持仓/成交板块），升序去重；`indexCodes = ['sh.000300', 'sh.000001']`（并入 `manifest.benchmarks` 或常用指数不额外扩张，保持这两个标准指数即可）。
    3. 交易日全局轴 `datesAxis`：用 `await drivers.indices.getIndexKline('sh.000300', addDays(manifest.startDate, -320), dataEndDate, dataEndDate)` 的日期列表作为基础交易日历（**使用磁盘读到的 `manifest.startDate`，不再有 `manifestDailyStartAll` 变量**）；把自带覆盖 `klines` 中 `date <= dataEndDate` 且不在列表中的日期一并并入，排序去重。`startDate` 字段记入 `klineIndex` 各项为该标的有效首 bar 日期（无则 `start`），`endDate` 为其最后 bar 日期或 `dataEndDate`。
    4. 逐个标的 `await loadKlinePayload(kind, code, { manifest, runDir, drivers })`：若返回 `{ missing: true }` 跳过该标的（**不写进 `klineIndex` 也不写文件**，`console.error` 打 warning 但不中断导出）；否则把 `kd.bars` 按 `date` 建 Map 对齐到 `datesAxis` 生成 7 元组 `rows`（`[open, high, low, close, volume, amount, preclose]`，数值 `Math.round(x * 10000) / 10000`，缺失日为 `null`），并把 `kd.extra` 按日期对齐到 `datesAxis`（用 `alignSeriesByDate(datesAxis, kd.dates, kd.extra.score)` 同理处理 `rank`）得到与 `datesAxis` 等长的 `extra.score/rank`；用带自初始化前缀 `window.__BR_KLINES__ = window.__BR_KLINES__ || {};` + 赋值语句写 `data/kline/<kind>_<code>.js`，并登记 `klineIndex[`${kind}:${code}`] = { name: kd.name, startDate, endDate, file: 'data/kline/' + kind + '_' + code + '.js' }`。
    5. 为每个方案 `p` 写 5 个 `data/<kind>_<p.fileKey>.js`（内容带 `window.__BR_DATA__ = window.__BR_DATA__ || {};` 与 `window.__BR_DATA__[<JSON.stringify(kind + ':' + p.fileKey)>] = ${safeJson(rows)};`，无数据写 `[]`）；调 `ensureMarketComplete(drivers, paths, p.id, dailyDatesOfPlan, dataEndDate, onProgress)` 为每个方案生成完整 `MarketPayload` 写 `data/market_<p.fileKey>.js`（key 为 `'market:' + p.id`）。
    6. 写 `data/meta.js`（`window.__BR_META__ = ${safeJson({ ...manifest, klineIndex })};`）与 `data/kline_dates.js`（`window.__BR_KLINE_DATES__ = ${safeJson(datesAxis)};`）。
    7. **目标目录覆盖保护**：默认 `outDir = runDir + '-offline'`；若 `outDir` 已存在，必须存在 `outDir/index.html` 且其内容包含 `<meta name="back-render-site" content="1">`（或目录内原 meta 标记），**否则（包括空目录、普通目录）一律抛中文错拒绝覆盖**；通过后写同级临时目录 `<outDir>.tmp-<rand>` 完整内容（**只写入自包含 `dist/web/index.html` 修改版，不复制 `dist/web/assets/`**），再按 Task 3 原子 rename 交换并删备份。`dist/web/index.html` 注入方式：在 `<head>` 起始标签之后立即插入 `<meta name="back-render-site" content="1">`、`window.__BACK_RENDER_MODE__ = "static"` 的内联 `<script>`（不含 `type` 属性）以及 `<script src="./data/meta.js"></script><script src="./data/kline_dates.js"></script>`（均为普通 script、不带 `crossorigin`；因 bundle 在 body 末尾内联或 head 内联，确保 `./data/*.js` 这几个标签出现在内联 IIFE bundle `<script>` **之前**）。
  - `src/web/main.tsx` 修改：`const isStatic = (window as any).__BACK_RENDER_MODE__ === 'static'; const provider = isStatic ? new StaticDataProvider() : new RemoteDataProvider(); createRoot(...).render(<App provider={provider} />);`（同时 `App` 的 `initialRunId` 在离线模式下不使用——`StaticDataProvider.loadManifest()` 直接返回唯一 manifest，不读 URL `?run`）。
  - `StaticDataProvider`（完整方法规则，保证在线与离线 UI 行为一致）：
    - 私有 `scriptPromises = new Map<string, Promise<void>>()`；私有 `ensureScript(relPath: string): Promise<void>`（`relPath` 形如 `'./data/daily_plan1.js'`）：若 `scriptPromises` 已有该 key 直接返回缓存 Promise；否则创建 `new Promise<void>((resolve, reject) => { const s = document.createElement('script'); s.src = relPath; s.async = true; s.onload = () => resolve(); s.onerror = () => reject(new Error('加载失败')); document.head.appendChild(s); })` 存入 Map（失败时也保留 rejected Promise 或删除均可，但调用方一律 `.catch()` 兜底，**绝不把 rejection 抛给 React effect 造成 unhandledrejection**）。所有返回路径都用 try/catch 或 `.catch` 兜底 resolve 友好值。
    - `loadManifest()`：`Promise.resolve(meta)`。
    - `loadPlanData<T>(kind: PlanDataKind, planId: string): Promise<T>`：`const plan = meta.plans.find(p => p.id === planId); if (!plan) return Promise.resolve([] as unknown as T);` 计算 `key = kind + ':' + plan.fileKey`；若 `(window as any).__BR_DATA__?.[key] !== undefined` 直接 resolve 该值；否则 `await this.ensureScript('./data/' + kind + '_' + plan.fileKey + '.js').catch(() => {})`，再 resolve `(window as any).__BR_DATA__?.[key] ?? []`。
    - `loadMarket(planId: string)`：`const plan = meta.plans.find(p => p.id === planId); if (!plan) return Promise.resolve({ dates: [], hs300Close: [], hs300Pct: [], shIndexClose: [], shIndexPct: [], totalAmt: [], mainAmt: [], upCnt: [], downCnt: [], partial: false });`；key 为 `'market:' + planId`，同理若已存在直接 resolve，否则 `await this.ensureScript('./data/market_' + plan.fileKey + '.js').catch(() => {})` 后 resolve `(window as any).__BR_DATA__?.[key] ??` 空 `MarketPayload`（`priorityDate` 参数接收但忽略，因为离线已全量预打包 `partial: false`）。
    - `loadKline(kind, code)`：先查 `meta.klineIndex?.[`${kind}:${code}`]`，没有立即返回 `{ missing: true, reason: '本离线包未包含该标的行情（可用完整离线模式导出包含候选池的版本）' }`（**不插入任何 `<script>`**）；有则 `await this.ensureScript('./' + entry.file).catch(() => {})`，读 `const entryData = (window as any).__BR_KLINES__?.[`${kind}_${code}`]`，若不存在返回 `{ missing: true, reason: '离线行情文件加载失败' }`。还原：遍历 `__BR_KLINE_DATES__` 下标 `j`，当 `entryData.rows[j] != null` 时把 `[o,h,l,c,v,a,pc] = rows[j]` 还原为 `{ date: __BR_KLINE_DATES__[j], open: o, high: h, low: l, close: c, volume: v, amount: a, preclose: pc }` 放进 `bars`、`date` 放进 `dates`，**同时**若 `entryData.extra` 存在把 `entryData.extra.score?.[j] ?? null` 放入新 `score` 数组、`rank?.[j] ?? null` 放入新 `rank` 数组——保证最终 `KlinePayload.bars/dates/extra.score/extra.rank` 严格同长度且 `bars[i].date === dates[i]`（在 `tests/offlineBuild.test.ts` 或本模块纯函数还原单测中断言停牌 null 日过滤后下标仍对齐）。返回 `{ kind, code, name: entryData.name || entry.name, dates, bars, extra: 若有 }`。

- [ ] **Step 4: 运行测试（含真实无头 Chrome `file://` 直开）确认通过**

  Run: `pnpm typecheck && pnpm vitest run tests/offlineBuild.test.ts tests/offlineFileUrl.test.ts --testTimeout=120000`
  Expected: 全部 PASS（含 `file://` 下候选股 K 线正常显示、`consoleErrors=0`、`failedRequests=0`、`--positions-only` 未打包股 0 请求空态断言）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全量单测与集成测试 PASS（无 git 操作，无残留 Chromium 或 daemon 进程）。

---

### Task 12: Python 便利 helper（零依赖、支持 DataFrame）与三种策略真实接入示例

**Files:**
- Create: `python/replay_helper.py`, `examples/export_mb_replay.py`, `examples/generate_fixtures.py`, `tests/pythonExamples.test.ts`

**Interfaces:**
- Consumes: Task 6 CLI `open --stdin-json --json`（及 `open --nav ... --trades ...`）。
- Produces:
  - `python/replay_helper.py`（只用标准库 `json, math, os, shlex, subprocess`，导出 `clean_value`（即内部 `_clean`，两者指向同一函数或别名））：
    - `_clean(o)` / `clean_value(o)` 判别顺序**逐行与 spec §5.4 更新后的代码块一致**（直接照抄 spec §5.4 代码块中的 `_clean` 函数体）：`dict` → `(list,tuple)` → `(有 columns 且有 to_dict 的 DataFrame → to_dict('records'))` → `(有 tolist 且有 index 且无 columns 的 Series → tolist() 优先转原生 list，即使它也有 to_dict)` → `tolist`（numpy ndarray 与 numpy 标量 `tolist()` 均返回纯 Python 标量/列表）→ `item`（兜底）→ `strftime` → `isinstance(o, float)` 的 NaN/inf 转 `None` → `to_dict` 兜底 → 原样返回。
    - `open_backtest_replay(payload: dict, open_browser: bool = True, data_end_date: str | None = None, run_id: str | None = None, data_sources: dict | None = None, extra_args: list | None = None, timeout_s: float = 120) -> dict`（**带 `timeout_s` 参数并传给 `subprocess.run(timeout=timeout_s)`**，返回完整 `json.loads(p.stdout)` 字典）：深拷贝/清洗后写入对应键（`dataEndDate`、合并 `dataSources`），组命令 `shlex.split(os.environ.get("BACK_RENDER_BIN", "back-render")) + ["open", "--stdin-json", "--json"]`（`open_browser=False` 加 `"--no-open"`，`run_id` 加 `["--run-id", run_id]`，附加 `extra_args`），`subprocess.run(cmd, input=json.dumps(clean_value(p), ensure_ascii=False, allow_nan=False), text=True, capture_output=True, timeout=120)`；非零返回码抛 `RuntimeError(f"back-render 调用失败 (code={p.returncode}): {p.stderr}")`；成功返回 `json.loads(p.stdout)`。
  - `examples/export_mb_replay.py`：CLI 参数 `--out <dir>`（输出标准 run 根目录，用 `BACK_RENDER_HOME` 或显式 `--out` 精确 run 目录？统一约定 `--out <runDir>` 传精确 run 目录给 `back-render open ... --out <runDir> --no-open --json`），可选 `--open`（传了才自动打开浏览器，默认只生成文件不弹窗）；默认 `--data-end-date` 默认 `'2023-12-31'`。
  - `examples/generate_fixtures.py`：参数 `--out <dir>`（目录），在其中生成（日期轴从 baostock SQLite 只读查沪深300 `'2022-01-01'..'2023-12-31'` 真实交易日，取覆盖到 2023 年末的完整交易日 `dates`）：① `two_layer.json`（单文件含 `defaultPlan: 'P1'` 与 `byPlan: { P1: {...}, P3: {...} }` 两方案，顶层 `sectorScores` 覆盖 `881101, 881157, 881127`；**故意让 P1 与 P3 在首日第一只持仓股不同**：P1 为 `600000`、P3 为 `000001`；`candidates` 含从未持仓的 `600519`；选一只连续持仓多日的股票使其 `factors` 某数值与 `statusNote` 在**第 25 个交易日 `dates[24]`** 发生跳变而前后 `shares` 不变（如第 24 天 `factors: {'强度': 10}, statusNote: '持有'`，第 25 天起变为 `{'强度': 99}`、`'明日拟卖'`——供 spec §9.2 #11 因子卡当日性测试精确定位第 `24`/`25` 索引）；且每个方案 `trades` 中**包含一笔 `buyDate` 在 `'2022-12-15'` 附近（12 月真实交易日）而 `sellDate` 在 `'2023-01-10'` 附近的跨期平仓交易**，该原始 trade 带完整 `sellPrice/pnlNet/retNet/exitReason: '止损'/divCash: 66/holdDays: 30`，供 `dataEndDate='2022-12-30'` 截断时验证跨期清洗！）；② `stock_only_nav.csv` + `stock_only_trades.csv`（`code` 列混写裸数字 `1` 与 `000001`，含一笔 `sellDate` 为空的未平仓交易）；③ **`sector_only.json`（标准 JSON 格式：`{ title: '纯板块样例', dataEndDate: '2023-12-31', daily: [...], trades: [板块买卖记录，code 用 '881101','881157','881127'，故意不写 type 测自动推断], sectorScores: {...}, initCash: 1000000 }`）**，另附 `sector_only_nav.csv` + `sector_only_trades.csv` 供 CSV 方式 B 测纯板块推断；④ `nav_only.csv`（纯净值 `nav` 列，首值约 1.0）。（**不要只生成孤立的 `sector_scores.json` 文件，因为 CLI 没有读它的入口选项；直接内嵌进 `sector_only.json` 走标准 JSON 入口。**）另外在 `<out>/fixtures_meta.json` 写出便于测试精确定位的元数据 JSON：`{ "dates": <完整交易日数组>, "changeStockCode": "600000", "prevDate": dates[23], "changeDate": dates[24], "newStatusNote": "明日拟卖", "newFactorKey": "强度", "newFactorValue": 99 }`（要求 `two_layer.json` 中 `600000` 在 `dates[20]..dates[28]` 期间持仓 `shares` 保持不变，且 P1 方案里该持仓的 `factors['强度']` 与 `statusNote` 恰在 `dates[24]` 变成 `99` 和 `'明日拟卖'`，之前是 `10` 和 `'持有'`）。日期轴从 baostock SQLite 只读查询沪深300 `2022-01-01..2023-12-31` 的真实交易日（用标准库 `sqlite3`），保证所有日期在真实库里存在 K 线；标的代码固定用真实老股（`600000, 000001, 600519, 002371`）与真实板块（`881101, 881157, 881127`）。

- [ ] **Step 1: 写失败测试 `tests/pythonExamples.test.ts`（Review Focus #1 测试钉在这里）**

  测试前 `beforeAll`（超时 60s）先执行 `execFileSync('pnpm', ['exec', 'tsup'], { stdio: 'ignore' })` 确保 `dist/cli.js` 已存在。所有测试设置统一隔离环境变量对象 `env`：`{ ...process.env, BACK_RENDER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'br-py-')), BACK_RENDER_BROWSER_CMD: 'true', BACK_RENDER_BIN: process.execPath + ' ' + path.resolve('bin/back-render.mjs') }`（`afterAll` 清理临时目录）。**测试代码中禁止裸写 `'back-render'` 命令**，直接调 CLI 一律用 `execFileSync(process.execPath, [path.resolve('bin/back-render.mjs'), ...args], { env, encoding: 'utf8', timeout: 60_000 })`；调 Python 用 `execFileSync(py, ['-c', script], { env, encoding: 'utf8' })`（`py` 选 `process.env.PYTHON || 'python3'`，本机 `python3` 已实测 3.13.13 且含 `pandas 3.0.3`；找不到解释器再回退 `'python3.13'`）：
  1. **Review Focus #1 DataFrame / Series / ndarray / 标量 / Timestamp 鸭式自动转换**：构造一段 Python `-c` 脚本 import `python/replay_helper.py` 的 `clean_value` 并输出 `json.dumps(res, ensure_ascii=False, allow_nan=False)`：
     - 假 `FakeDF`（有 `columns=['a','b']` 与 `to_dict(self, orient=None)` 断言 `orient == 'records'`）→ 输出为 JSON 数组对象且其中 `NaN` 变 `null`。
     - 假 `FakeSeries`（**故意同时定义 `to_dict(self)` 返回 `{0: 1.5, 1: 2.5}` 与 `tolist(self)` 返回 `[1.5, 2.5]`，并设 `self.index = [0, 1]`、无 `columns`**）→ 断言 `clean_value(fs)` 是 `list` 且 JSON 结果为 `[1.5, 2.5]`（**不是 dict**——专门抓顺序写错把 Series 走成 `to_dict()` 的 bug）。
     - **真实 pandas/numpy 断言（本机必跑，不做 skip）**：import `pandas as pd, numpy as np`，输入 `{'df': pd.DataFrame({'code':[1], 'dt':[pd.Timestamp('2023-01-05')]}), 's': pd.Series([1.5, float('nan')], index=['a','b']), 'arr': np.array([[1,2],[3,4]]), 'n': np.int64(5), 'fn': np.float64('nan')}`，断言解析回的 JSON 严格等于 `{'df': [{'code': 1, 'dt': '2023-01-05'}], 's': [1.5, None], 'arr': [[1, 2], [3, 4]], 'n': 5, 'fn': None}`（JS 侧 `expect(JSON.parse(out)).toEqual({...})`）。
  2. 运行 `python3 examples/generate_fixtures.py --out <tmpDir>` 后逐个走 CLI `open --no-open --json`（用上述 `process.execPath` + `bin/back-render.mjs`）：
     - `open <tmpDir>/two_layer.json --no-open --json`：默认 `dataEndDate === '2023-12-31'`，`manifest.layers.sector && manifest.layers.stock` 均 true，`manifest.plans` 含 P1/P3，候选股含 `600519`；再运行一次 `open <tmpDir>/two_layer.json --data-end-date 2022-12-30 --no-open --json`（`--data-end-date` 已在 Task 6 `open` 选项清单中注册并传给 `NormalizeOptions.dataEndDate`），断言跨期交易的 7 个字段全为 `null`。
     - `open --nav <stock_only_nav.csv> --trades <stock_only_trades.csv> --no-open --json`：`positions` 还原后存在代码 `'000001'`（前导零保留），未平仓 trade 反推的持仓在最后一天包含该股。
     - `open <tmpDir>/sector_only.json --no-open --json`：`manifest.layers.sector === true`、`manifest.layers.stock !== true`（或无 stock 持仓项）、`manifest.sectorScores` 存在且 `dates.length > 0`；另用 CSV 纯板块 `--nav sector_only_nav.csv --trades sector_only_trades.csv` 也断言 `layers.sector === true`。
  3. 若真实回测文件 `/Users/admin/WorkSpace/quant-trading/sector_rotation_research/outputs/mb_2w_backtest/backtest_results.pkl` 存在（用 `fs.existsSync` 判断实际真实路径，若默认路径不同在 `sector_rotation_research` 下只读查找一次 `backtest_results.pkl`）：在隔离 `env` 下执行 `execFileSync('python3', ['examples/export_mb_replay.py', '--out', tmpRunDir], { env, timeout: 120_000 })`（默认不弹窗），断言退出码 0、`manifest.json` 的 `dataEndDate === '2023-12-31'` 且 `startDate` 非空、两个方案 `daily` 文件的最大 `date <= '2023-12-31'` 且行数 > 300、run 目录内所有 JSON 文件拼接文本不含 `'2024-'`；读取 `trades/*.json` 断言每条记录凡 `sellDate === null` 必有 `sellPrice === null && exitReason == null`，凡非 null `sellDate` 必 `<= '2023-12-31'`（盲测真实数据验证）。

- [ ] **Step 2: 运行测试确认失败**

  Run: `pnpm vitest run tests/pythonExamples.test.ts`
  Expected: FAIL（Python 脚本尚不存在）。

- [ ] **Step 3: 实现 `replay_helper.py`、`generate_fixtures.py`、`export_mb_replay.py`**

  - `replay_helper.py`：实现上方精确判别顺序的 `_clean`（导出别名 `clean_value = _clean`）与带 `timeout_s` 参数的 `open_backtest_replay`；处理 `BACK_RENDER_HOME` 环境变量原样传给子进程（`subprocess.run` 默认继承当前 `env` 即可）；`BACK_RENDER_BIN` 支持如 `"node /Users/admin/WorkSpace/back_render/bin/back-render.mjs"`（`shlex.split` 拆成多参数）。
  - `examples/export_mb_replay.py`（只读，绝不修改 `sector_rotation_research` 任何文件）：
    - 用 `pickle` 只读加载 `backtest_results.pkl`（约 18MB），取 `results` 中 `'P3'` 与 `'P1'` 两个方案；
    - 截取 `2022-01-01 <= date <= '2023-12-31'` 的 `daily_snapshots`（深拷贝每行所需字段 `{ date, equity, cash, mkt_value, pos_ratio, positions, events }`——**直接利用 Node normalizer 的内嵌 `positions`/`events` 自动拆分能力**，positions 里的 `name` 保留 `disp_name` 优先、`factors` 可构造策略自报示例 `{ '买入时板块排名': p.get('entry_ind_rank'), ... }` 不编造：直接用 `status_note` 映射为 `statusNote`，`factors` 给 `{ '持有天数': hold_days, '入场板块排名': ... }` 如果存在 `entry_ind_rank`——查过持仓项 keys 为 `['code','name','ind_code','ind_name','shares','buy_date','buy_price','close','mkt_value','cum_div_cash','cost_total','pnl_net','pnl_pct','peak_pnl_pct','hold_days','entry_atr_pct','status_note']` 没有 `entry_ind_rank` 在持仓里，持仓里有 `peak_pnl_pct`、`entry_atr_pct`！把 `factors` 设为 `{ '峰值浮盈%': round(p['peak_pnl_pct']*100, 2), '入场ATR%': round(p['entry_atr_pct']*100, 2) }`（真实字段，有则用，null 自动跳过））；
    - `trades` 从 `closed_trades` 原样传（snake_case 字段 `buy_fill_price` 等由 Node 别名表处理！同时 `buyDate` 别名列已含 `buy_date`、`buyPrice` 含 `buy_fill_price`）；
    - 顶层 `byPlan: { P3: { label, metrics: [...], daily: [...], trades: [...] }, P1: {...} }`（`metrics` 从 `bt['meta']['summary'][pid]['perf']['全段_2015_2023']` 拼 4 个键值项：全段年化/最大回撤/卡玛与期末资金字符串；`initCash: 20000`、`title: '板块轮动 2 万主板实盘复盘（导出示例）'`、`dataEndDate: '2023-12-31'`、`badges: ['本金 2 万元', '仅沪深主板', 'T+1 开盘成交', '零 2024+ 盲测数据']`）；
    - 调用 `replay_helper.open_backtest_replay(payload, open_browser=args.open, run_id=..., extra_args=['--out', args.out])`（`--out` 是精确 run 目录，传 `open` 的 `--out` 时不再传 `--run-id` 以免触发冲突规则——`open_backtest_replay` 里 `run_id` 为 None 时自然不传 `--run-id`）。
  - `examples/generate_fixtures.py`：标准库 `sqlite3` 只读连 baostock 查 `2022-01-01..2023-12-31` 的交易日列表 `dates`；按日期生成确定性伪随机净值与持仓（不用第三方库，`math.sin` + 固定 seed 简单 LCG 即可）；`sectorScores` 覆盖 3~6 个板块代码和 2022–2023 的日期，保证 `candidates` 里有一只 `600519` 只在候选出现从未持仓（供离线测试点候选股验证！）。

- [ ] **Step 4: 运行测试确认通过**

  Run: `pnpm vitest run tests/pythonExamples.test.ts --testTimeout=120000 && pnpm typecheck`
  Expected: 全部 PASS（`export_mb_replay.py` 生成真实 2022–2023 run 无任何 2024+ 日期）。

- [ ] **Step 5: 检查点确认**

  Run: `pnpm test`
  Expected: 全部测试 PASS（无 git 命令，临时目录已清理）。

---

### Task 13: Playwright 全量端到端验收（覆盖设计文档 §9.2 全部验收项）

**Files:**
- Create: `playwright.config.ts`, `e2e/globalSetup.ts`, `e2e/globalTeardown.ts`, `e2e/e2eEnv.ts`, `e2e/lifecycle.spec.ts`, `e2e/timelineAndBlind.spec.ts`, `e2e/klinesAndLayers.spec.ts`, `e2e/offlineAndModals.spec.ts`（`tests/setup.ts` 已在 Task 1 创建且 `vite.config.ts` 已排除 `e2e/**`，本任务不改 Vitest 配置）

**Interfaces:**
- Consumes: 前面所有任务产出的 CLI、HTTP 服务、React 页面与 `data-testid` 清单、离线 `build` 产物、Python `replay_helper` 与 `examples/generate_fixtures.py`。
- Produces: `pnpm test:e2e` 一键运行的完整浏览器验收套件（全部使用本机 Chrome `executablePath`，不下载浏览器，不弹主人桌面浏览器窗口，不触碰主人真实 `~/.back-render` 与默认端口 18765 上的服务）。

- [ ] **Step 1: 编写 `playwright.config.ts` 与 `e2e/e2eEnv.ts`（测试环境隔离）**

  - `playwright.config.ts`：
    - 顶层**先解析共享临时根目录**（防主进程与多个 worker 各自 mkdtemp 生成不同目录）：`const E2E_HOME = process.env.E2E_TMP_HOME ?? (process.env.E2E_TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'br-e2e-')));`（Playwright 先加载 config 再 fork worker，主进程写好的 `E2E_TMP_HOME` 会被 worker 与 teardown 继承，保证全局唯一目录）。
    - 顶层同步设置 `process.env.BACK_RENDER_HOME = E2E_HOME`、`process.env.BACK_RENDER_BROWSER_CMD = 'true'`（系统 `/usr/bin/true` 命令存在，调用它「打开浏览器」直接返回 0 不做任何事，绝不弹窗）、`process.env.BACK_RENDER_BIN = process.execPath + ' ' + path.resolve('bin/back-render.mjs')`、`process.env.BACK_RENDER_HOME` 同名。
    - 若 `E2E_HOME/config.json` 不存在则写入 `{ "serverPort": 18871 }`（`serve` 端口被占会自动在 `18871..18891` 找空闲端口写进 `server.json`）。
    - 导出 `defineConfig({ testDir: './e2e', globalSetup: './e2e/globalSetup.ts', globalTeardown: './e2e/globalTeardown.ts', workers: 1, fullyParallel: false, timeout: 90_000, expect: { timeout: 15_000 }, reporter: [['list']], use: { headless: true, actionTimeout: 20_000, launchOptions: { executablePath: process.env.BACK_RENDER_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-first-run', '--disable-gpu'] } } })`（**`globalSetup` 字段真实注册**，不再只在注释里提 `globalSetup`）。
  - `e2e/globalSetup.ts`（新建）：`export default async function globalSetup() { execFileSync('pnpm', ['build'], { stdio: 'inherit', timeout: 180_000 }); }`（确保单独运行 `pnpm test:e2e` 时 `dist/cli.js`、`dist/prewarm-worker.js`、`dist/web/index.html` 全部已构建）。
  - `e2e/globalTeardown.ts`：`export default async function globalTeardown() { const home = process.env.E2E_TMP_HOME; if (!home) return; try { execFileSync(process.execPath, [path.resolve('bin/back-render.mjs'), 'stop'], { env: { ...process.env, BACK_RENDER_HOME: home }, stdio: 'ignore', timeout: 15_000 }); } catch {} fs.rmSync(home, { recursive: true, force: true }); }`。
  - `e2e/e2eEnv.ts`：导出 helper 函数：
    - `binPath = path.resolve('bin/back-render.mjs')`；`runCliSync(args: string[], envOverride?: NodeJS.ProcessEnv): string`（`execFileSync(process.execPath, [binPath, ...args], { env: { ...process.env, ...envOverride }, encoding: 'utf8', timeout: 60_000 })`）。
    - `ensureFixtures(): { dir: string; runs: Record<'twoLayer'|'blindCut'|'stockOnly'|'sectorOnly'|'navOnly', { runDir: string; runId: string }>; meta: Record<string, any> }`：只生成一次（缓存标记文件到 `E2E_HOME/fixtures/.done`，存在且对应 `runDir` 目录均存在则直接读盘返回缓存）：运行 `python3 examples/generate_fixtures.py --out <E2E_HOME>/fixtures` 得到原始样例与 `fixtures_meta.json`（作为 `meta` 返回），然后调 CLI `open --no-open --json --run-id <固定id>` 生成各标准 run（**全部显式传固定 `--run-id`，不传 `--out`**，使 run 落在 `E2E_HOME/runs/<runId>` 且 `runId` 固定可预知）：`twoLayer`（`runId = 'e2e-two-layer'`，样例 1 默认 `dataEndDate='2023-12-31'`）、`blindCut`（`runId = 'e2e-blind-cut'`，由 `two_layer.json` 加 `--data-end-date 2022-12-30` 生成的截断 run）、`stockOnly`（`runId = 'e2e-stock-only'`，样例 2 CSV）、`sectorOnly`（`runId = 'e2e-sector-only'`，样例 3 `sector_only.json`）、`navOnly`（`runId = 'e2e-nav-only'`，样例 4 `nav_only.csv`）。每项 `runDir` 为返回的绝对目录，`runId` 即固定字符串 id。注意 `sectorOnly` 与 `stockOnly` 没有 `600000` 个股或持仓结构不同，`openReportPage` 的选择器已兼容三类卡片。
    - `serverBaseUrl(envOverride?): Promise<string>`：对 `ensureFixtures().runs.twoLayer.runDir` 执行 `open <runDir> --no-browser --json`（拉起或复用隔离 home 的 daemon、不弹浏览器），解析返回 JSON 的 `url`（如 `http://127.0.0.1:<port>/?run=...`）取 `origin` 或读 `E2E_HOME/cache/server.json` 的 `port` 得到 `http://127.0.0.1:<port>`。**规定每个在线 spec 文件的 `beforeAll` 都先 `await serverBaseUrl()`**——这样即便前一个测试（如离线测试或 stop 测试）停掉了 daemon，后续 spec 开始也会自动恢复服务，测试顺序不脆弱。
    - `openReportPage(page, runId: string): Promise<void>`（第二个参数收真实 `runId` 字符串如 `'e2e-two-layer'`，调用方传 `ensureFixtures().runs.twoLayer.runId`，**不要传 runs 字典的键名字面量 `'blindCut'`**）：`const base = await serverBaseUrl(); await page.goto(`${base}/?run=${encodeURIComponent(runId)}`);` 并 `await page.waitForSelector('[data-testid="stock-kline-card"], [data-testid="board-kline-card"], [data-testid="ref-index-kline-card"]', { timeout: 20_000 })`。
    - 把各 runDir 映射为 `runId`（`manifest` 里的标识或目录 basename，`resolveRunDir` 对 `runsDir/<runId>` 直接命中；`open` 默认在 `paths.runsDir` 生成目录，故 `runDir` 的 basename 即 `runId`）。

- [ ] **Step 2: 编写各 E2E 测试文件（每个断言对应 spec §9.2 编号）**

  把 spec §9.2 的 11 项全部落成 `test(...)`，每个 spec 文件顶部 `beforeAll` 按需调用 `await serverBaseUrl()`（除纯离线测试文件外）。用 `data-testid` 定位，核心断言如下（不得删减为只有标题映射）：

  1. `lifecycle.spec.ts`（覆盖 spec **#1、#2、#10 前半**；本文件所有 daemon 启停实验都在**独立子目录 `BACK_RENDER_HOME`（如 `path.join(E2E_HOME, 'lc-home-1')` 等）**下运行，测完用对应 env 调 `stop` 清理，**绝不 stop 共享 `E2E_HOME` 的 daemon**）：
     - **spec #1 入口 A Python stdin 自动打开与快速退出**：`execFileSync('python3', ['-c', pyScript], { env: { ...process.env, BACK_RENDER_HOME: lcHome1, BACK_RENDER_BROWSER_CMD: 'true', BACK_RENDER_BIN }, timeout: 12_000 })`，`pyScript` 把 `python/` 加进 `sys.path` 后 `from replay_helper import open_backtest_replay`，读取 fixture JSON 作 payload，调 `res = open_backtest_replay(payload, open_browser=True, timeout_s=5)`（**`timeout_s=5` 真实传给 helper 内部的 `subprocess.run(timeout=5)`**，卡死即抛 `TimeoutExpired` 失败；内层 5s 直接落实），打印 `json.dumps(res)`。断言：进程退出码 0、外层总耗时 `< 8s`、`JSON.parse(stdout).url` 含 `http://127.0.0.1:`；Playwright `page.goto(url)` 能渲染出 K 线卡片；紧接着用 Python 子进程调 `open_backtest_replay(payload, open_browser=False)`（`--no-open`）在另一个全新 `BACK_RENDER_HOME`（`lcHome2`）下运行，断言 `lcHome2/cache/server.json` **不存在**（未拉起 daemon 也未开浏览器）。
     - **spec #10 前半 服务复用与热启动 < 3s**：在 `lcHome1` 已有运行中 daemon 的情况下，用 Python `time.monotonic()` 包裹第二次 `open_backtest_replay(payload, open_browser=True, timeout_s=10)` 输出耗时秒数，断言耗时 `< 3` 秒且退出码 0；前后读 `lcHome1/cache/server.json` 的 `pid` 相等（复用同一 daemon）。测完 `runCliSync(['stop'], { BACK_RENDER_HOME: lcHome1 })` 停掉该独立 daemon。
     - **spec #2 入口 B CSV 调用**：用 `--nav ... --trades ... --no-open --json` 打开样例 2 CSV，断言 positions 中代码 `'000001'` 前导零保留完整、`sellDate` 为空的交易对应股票在最后一天持仓中（从生成的标准目录 JSON 文件或 API 读取断言）。

  2. `timelineAndBlind.spec.ts`（覆盖 spec **#3、#4**，`beforeAll` 调 `await serverBaseUrl()`）：
     - **spec #3 盲测硬防线（两组 `dataEndDate` 都测）**：分别遍历 `[{ runId: runs.blindCut.runId, endDate: '2022-12-30' }, { runId: runs.twoLayer.runId, endDate: '2023-12-31' }]` 两组（`runs` 为 `ensureFixtures().runs`）：监听 `page.on('response')` 收集 `/kline` 与 `/market` JSON；打开页面后取消勾选「遮罩未来走势」（定位文本 label 内的 `.ant-checkbox-input` 点击），点时间轴跳到最后一天（把跳日期输入框填 `'2099-12-31'` 回车触发 `indexAtOrBefore` 到最后交易日，或连续点 `btn-next-day` 直到 `timeline-date` 不变），断言 `timeline-date <= endDate` 且收集到的所有 K 线 `bars` 日期与 market `dates` 最大值均 `<= endDate`；用 `page.evaluate` fetch `/api/runs/<runId>/data/trades/<planId>` 与 `/positions/<planId>` 断言：`positions` 所有快照日期 `<= endDate`；所有 `trades` 满足：若 `sellDate` 非 null 则 `sellDate <= endDate`，若 `sellDate === null` 则 `sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` **全部为 `null`**。**防循环空跑假通过**：对 `'2022-12-30'` 那组断言 `trades.filter(t => t.sellDate === null).length > 0`（因为 fixture 故意放了跨 `'2022-12-30'` 平仓的交易，至少有一笔跨期被洗成持有中的记录！）。再重新勾选「遮罩未来走势」，用 `page.mouse` 或 locator 连点 `[data-testid="kline-pan-right"]` 10 次，断言个股 K 线 SVG 内所有 `rect.candle-up, rect.candle-down` 的 `data-date` 最大值 `<= timeline-date` 文本，且所有 `.mark-sell`/`.mark-buy` 的 `data-date` 均 `<= timeline-date`。
     - **spec #4 主时间轴交互与精确播放 3 步**：`openReportPage` 打开样例 1：读取 `timeline-date` 原文本，`const box = await page.getByTestId('timeline-main-svg').boundingBox()`，点击 `x = box.x + 58 + (box.width - 58 - 22) * 0.6, y = box.y + 40` → 断言 `timeline-date` 文本改变；点 `btn-toggle-timeline` → `timeline-panel` 隐藏、`sticky-timeline-bar` 可见，点击 `mini-ribbon` 不同位置 → 日期再次变化；`page.locator('body').click({ position: { x: 5, y: 5 } })` 确保焦点不在输入框后按键盘 `t` → `timeline-panel` 重新可见。播放测试：`await page.clock.install()`（在跳定一个非末尾日期后执行，如先点一次 `btn-prev-day` 确保不在末尾），读取 `timeline-root` 的 `data-day-idx`（`i0`）与 `data-speed-ms`（`speedMs`），点击 `btn-toggle-play` → `await page.clock.runFor(Number(speedMs) * 3)` → 断言 `data-day-idx` **严格等于 `String(Number(i0) + 3)`**（精确前进 3 个交易日，不是模糊的「前进了一点」），再点击 `btn-toggle-play` 暂停或断言到末尾自动停。

  3. `klinesAndLayers.spec.ts`（覆盖 spec **#5、#6、#7、#8**；样例 3 在本文件的层级测试中一并验证 `sectorScores` 接入）：
     - **spec #5 K 线显隐与记忆**：默认只有 `stock-kline-card` 无 `board-kline-card`；点 `kv-sector` 只有 `board-kline-card`；点 `kv-both` 两卡都在且左右并排时两卡主图 `svg` 的 `clientWidth` 与 `viewBox.baseVal.width` 相差 `< 2`，主图图例文字 `font-size` 为 `'10.5'` 或 `'11'`；点 `kv-arr-vertical` 切上下排不报错；在个股卡开 `chip-boll`（断言 `data-on === 'true'`）后切 `kv-sector` 再切回 `kv-stock`，`chip-boll` 的 `data-on` 仍为 `'true'`；在 `只看个股` 下点左栏板块行，`kv-stock` 的 `data-on` 属性仍为 `'true'`（`data-on` 已在 Task 10 约定）。
     - **spec #6 真实滚轮聚焦手势**：`page.setViewportSize({ width: 1440, height: 720 })` 并保证窗口滚动条存在（先评估 `document.documentElement.scrollHeight > window.innerHeight`，若不足则先滚到顶）；未聚焦时鼠标移到 `stock-kline-card` 主图 SVG 中心 `page.mouse.wheel(0, 200)` → `window.scrollY` 改变且卡片 `data-span`/`data-ypan` 不变；点击卡片标题栏或主图空白处聚焦（`focused` 状态可通过 `data-focused` 属性断言：给 `KlineChart` 根 div 加 `data-focused={String(props.focused)}`，先补进 Task 8 根属性约定）后再 `wheel(0, 200)` → `window.scrollY` 不变且 `data-ypan` 改变、`data-span` 不变；`wheel(150, 0)` → `data-shift` 改变而 `data-ypan` 不变；按住 `Control` `wheel(0, -200)` 松开 → `data-span` 变小；按 `Escape` 退出聚焦（`data-focused === 'false'`）后再 `wheel(0, 200)` → `window.scrollY` 改变。
     - **spec #7 经典指标与因子分离**：主图开 `chip-boll` 出现 `polygon.boll-band`；默认 MA 有 4 条线时记录 `path.overlay-line[data-line-label]` 总数 `N`，点 `MA60` 图例（`[data-line-off="MA60"]`）后 MA 相关 `path.overlay-line` 计数减 1（且 `[data-line-label="MA60"]` 为 0）再点恢复 `N`；点 `pin-sub-vol` 后 `.sub-pane` 数量为 **2** 且副图 `svg.kline-sub-svg` 的 `height` 属性仍为 `'290'`；点 `btn-add-sub` 打开指标库弹窗（断言 `[data-testid="indicator-lib-modal"]` 或 `.ant-modal` 可见），搜索 `振幅` 出现 `日振幅`，清空搜索后弹窗 `textContent` **不包含 `'因子'` 也不包含 `'ma20_bias'`**，关闭弹窗；点 MACD 窗格 `⚙参数`（`[data-sub-action="cfg"][data-sub-id="macd"]`）打开参数弹窗，对弹窗内 3 个 `.ant-input-number input` 依次 `fill('6')`、`fill('13')`、`fill('5')` 后点击确定按钮（`.ant-modal-footer .ant-btn-primary`），断言副图出现文本 `MACD(6,13,5)`；断言左侧 `factor-card` 存在，点击左栏另一只个股后 `factor-card` 文本（标题或数值）发生变化。
     - **spec #8 无板块、纯板块与纯净值模式**：样例 2 页面断言不存在 `board-selection-card` 且存在 `stock-selection-card`；点 `btn-ref-sector` 后出现 `ref-kline-card` 且文本含「参考」；**样例 3（`sector_only.json` 生成的 run）**：断言存在 `board-selection-card`、不存在 `stock-selection-card`、右侧默认显示 `board-kline-card`（纯板块模式 `kViewMode` 若默认 `'stock'` 导致没个股卡则显示规则兜底：纯板块模式下 `App` 默认 `kViewMode` 应为 `'sector'`——**在 Task 10 补一条：`layers.stock` 为 false 而 `layers.sector` 为 true 时初始 `kViewMode = 'sector'`**，保证纯板块样例首屏直接显示板块 K 线！）；并断言左栏板块 TopN 榜单（`board-selection-card` 内非空板块项数量 >= 3）非空，且在板块卡打开指标库（或直接验证副图 Tab）开启 `brank` 后副图出现「板块排名」文本（证明 `sectorScores` 真的进了 run 并驱动了排名副图）；样例 4 `nav_only.csv` 页面显示 `ref-index-kline-card` 与「未提供持仓或成交明细」数据说明文字、无 `board-selection-card`/`stock-selection-card`。

  4. `offlineAndModals.spec.ts`（覆盖 spec **#9、#10 后半、#11**，用 `test.describe.serial` 保证本文件内顺序，最后一个离线测试结束时停共享 daemon 也没事——因为别的 spec 文件 `beforeAll` 都会自己调 `serverBaseUrl()` 恢复）：
     - **spec #9 离线 `file://` 直开与在线一致性**：先在线 `openReportPage(page, runs.twoLayer.runId)` 打开样例 1（记录当前 `timeline-date`、主图所有 `path.overlay-line` 的 `d` 属性数组 `onlineMainD`、副图 `path.sub-line` 的 `d` 属性数组 `onlineSubD`）；运行 CLI `build ${runs.twoLayer.runDir} --out ${E2E_HOME}/offline-site`（默认完整导出，stdout 打印 `indexHtmlPath`）与 `build ${runs.twoLayer.runDir} --positions-only --out ${E2E_HOME}/offline-lite`；执行 `runCliSync(['stop'])` 停掉共享 daemon 并用 `fetch(base).catch(() => 'down')` 确认 HTTP 服务**确实已停止监听**；新开 browser context（`viewport: { width: 1440, height: 900 }` 与在线一致）`page.goto('file://' + offlineIndexPath)`：首屏正常渲染（`stock-kline-card` 出现）、主图 `path.overlay-line` 的 `d` 数组与 `onlineMainD` **逐一相等**、副图 `path.sub-line` 的 `d` 数组与 `onlineSubD` 逐一相等（因默认 `span`/`view`/`curDate`/宽度完全一致，紧凑还原与指标计算完全一致）；再点击主时间轴切换日期、点击 `pin-sub-vol` 钉住 VOL 副图、点击左栏 `[data-code="600519"]` 候选股行成功看到它的 K 线标题、点 `btn-index-hs300` 打开沪深300 指数弹窗；全程收集 `pageerror`、console error、`requestfailed` **全部为 0**，且 `<head>` 无外部 CDN 链接（`page.evaluate` 检查所有 `script[src]`/`link[href]` 均以 `file:` 开头或为 `./`）。再开轻量包 `offline-lite` 点未持仓候选股 `600519`：显示「本离线包未包含该标的行情」空态，且 `failedRequests` 与 `requestfailed` 均为 **0**（无 `ERR_FILE_NOT_FOUND`）。
     - **spec #10 多方案切换与弹窗快捷键隔离**（放在离线停服测试**之前**执行或执行完调 `await serverBaseUrl()` 恢复服务）：在线打开样例 1，记录当前持仓列表与因子卡文本，用 `plan-select` 切换到另一方案 `P3`（antd `Select` 测试定位：`page.getByTestId('plan-select').click()` 后点击弹出的 `.ant-select-item-option` 中标题/文本含 `P3` 的选项），断言切换后左侧持仓列表与因子卡文本正确切换为 `P3` 的数据（首日 P1 持仓含 `600000`、P3 持仓含 `000001`，先跳回首日第 0 天再对比两方案标的代码不同）；打开成交明细 Drawer（`btn-trades`）或指标库 Modal，记录 `timeline-date` 与聚焦个股卡 `data-span`，按 `T`、`ArrowRight`、`ArrowLeft`、`+`、`-`，断言日期与 `data-span` 均未改变；按一次 `Escape` 断言弹窗关闭，再按一次 `ArrowRight` 断言 `timeline-date` 恢复前进一天（快捷键与焦点恢复正常）；在成交明细里点某行「看买点」跳回对应 `buyDate` 且显示对应个股 K 线（若当前在只看板块模式则自动切为只看个股）。
     - **spec #11 焦点保持与因子卡当日性（含播放播到变化日）**：点击左栏 `[data-code="600000"]` 个股 A，跳到它已卖出的日期，断言个股 K 线仍显示 A 且出现「当日未持仓」提示；点击左栏 `[data-code="${meta.changeStockCode}"]`（即 `600000`）选中该股票，通过跳日期输入框（固定 `data-testid="input-jump-date"`，已在 Task 9 约定）填入 `meta.prevDate` 回车精确跳到 `dates[23]`，断言因子卡/状态标签显示旧值（不含 `'明日拟卖'`）；`await page.clock.install()` 后读取 `timeline-root` 的 `data-speed-ms`，点击 `btn-toggle-play` 并 `await page.clock.runFor(Number(speedMs))` 精确播放 **1 步**到 `meta.changeDate`，断言 `timeline-date` 变为 `meta.changeDate` 且因子卡或状态标签文本包含 `'明日拟卖'` 或 `'99'`——证明稀疏快照在播放推进时正确还原出当日最新 `factors/statusNote` 而非首次持仓日旧值。

- [ ] **Step 3: 运行 E2E 并循环修复直到全绿**

  Run: `pnpm build && pnpm test:e2e`
  Expected: Playwright 所有 spec 通过，退出码 0；`ps aux` 检查无残留 E2E daemon 或 Chromium 进程（除主人自己原有的进程外）。

  排查常见问题指引（供执行者排障参考）：
  - 若 `file://` 页面空白：检查 `dist/web/index.html` 是否还有 `<script type="module">` 或 CSS 外链，查看 page `console` 消息。
  - 若 `page.mouse.wheel` 测试页面没滚：确认页面高度超过 viewport（主时间轴展开、窗口高度设 700px），且鼠标位置在元素内部。
  - 若 daemon 在 stop 后端口短暂占用：测试各套件复用同一隔离 home 的 daemon 由 `serverBaseUrl()` 自动复用，除专门的 `stop` 测试外不要反复 stop。

- [ ] **Step 4: 检查点确认**

  Run: `pnpm test && pnpm typecheck`
  Expected: 单元测试与类型检查也保持全绿（无 git 操作）。

---

### Task 14: 中文 README、npm scripts 收尾与最终全量验证

**Files:**
- Create: `README.md`
- Modify: `package.json`（确认 `bin`、`scripts`、`files`/`optionalDependencies` 完整合理）

**Interfaces:**
- Consumes: 前 13 个任务的全部 CLI 命令与行为。
- Produces: 中文用户文档与完整可一键执行的项目脚本。

- [ ] **Step 1: 整理 `package.json` 脚本与 bin**

  确认：
  - `"bin": { "back-render": "./bin/back-render.mjs" }`（`bin/back-render.mjs` 有可执行权限，必要时 `chmod +x bin/back-render.mjs`）。
  - `"scripts"`：`"build": "tsup && node scripts/build-web.mjs"`、`"typecheck": "tsc --noEmit"`、`"test": "vitest run"`、`"test:e2e": "playwright test"`。
  - `optionalDependencies` 保留 `@duckdb/node-api`，`dependencies` 包含 `commander, csv-parse, react, react-dom, antd, @ant-design/icons, dayjs`。

- [ ] **Step 2: 编写中文 `README.md`**

  按 spec §9.3 完整覆盖：
  1. 简介与两种使用方式（在线本地服务自动打开 vs 离线目录压 zip 发给别人）。
  2. 安装与构建：`pnpm install`、`pnpm build`、全局链接 `pnpm link --global`（或直接用 `node /Users/admin/WorkSpace/back_render/bin/back-render.mjs`，及环境变量 `BACK_RENDER_BIN` 配置给 Python helper 用）。
  3. **方式 A（Python 回测完自动打开）**：完整粘贴 `python/replay_helper.py` 用法与最简内联代码块，展示 `payload` 支持单方案（`daily` + `trades` / `positions`）与多方案（`byPlan`）示例，说明 `open_browser=False` 用于参数遍历批量防刷屏、`data_end_date` 默认行为。明确说明 Python 侧零第三方依赖（传 DataFrame 也自动处理）。
  4. **方式 B（命令行读 JSON/CSV）**：`back-render open --nav nav.csv --trades trades.csv`、`back-render open report.json`、列名自动兼容清单与 `--col-map`、`--nav-is-unit`、单位净值虚拟本金 100 万规则、`--run-id` 与 `--out` 二选一及非本工具目录绝不覆盖的安全规则。
  5. **数据源配置**：默认两个 SQLite 路径表、`dataSources` JSON 示例（含用 `--data-sources-file` 指定）、切 DuckDB 加速个股与市场宽度的完整示例（指出 DuckDB 仅支持 `stocks` 角色，指数用 baostock、板块用 THS）、全局配置文件 `~/.config/back-render/config.json` 路径、`BACK_RENDER_HOME` 作用。
  6. **盲测与遮罩说明**：`dataEndDate` 默认取回测最后交易日、所有数据与行情统一截断规则、遮罩未来与向右平移 K 线的保护逻辑。
  7. **页面操作指南**：主时间轴点击/拖动/收起吸顶/`T` 键；K 线显隐三态与排列；聚焦滚轮规则与退出方式；MA/BOLL 开关与单线开关/参数；副图 Tab 单显与圆点钉住（最多 3 格）；选股参考因子卡；收益总览与成交明细跳转。
  8. **离线分享（zip）**：`back-render build <runDir>`（或 `open ... --offline`）→ 默认全量含候选股、板块、指数 K 线，体积参考（约 50MB 未压缩、zip 约 18MB 量级，随标的数变化），压缩成 zip 发给别人解压双击 `index.html`；`--positions-only` 轻量包与 `--max-offline-stocks` 说明。
  9. **运维命令与 FAQ**：`back-render runs`、`back-render open <runId>`、`back-render stop`、后台日志位置（`cacheDir/server.log`）、DuckDB 文件锁被 `hithink-finance` 同步占用怎么办、默认 SQLite 路径不存在如何改配置、端口被占用时自动换端口（看打开的 URL 端口即可）。

- [ ] **Step 3: 全量端到端验证（按顺序执行真实命令，记录输出）**

  依次执行：
  1. `pnpm typecheck` → 0 error。
  2. `pnpm test` → 全部 Vitest 测试通过。
  3. `pnpm build` → `dist/cli.js`、`dist/prewarm-worker.js`、`dist/web/index.html` 全部生成成功，并检查 `dist/web/index.html` 不含 `type="module"`。
  4. `pnpm test:e2e` → 全部 Playwright 用例通过。
  5. 真实样例演示（用隔离 `BACK_RENDER_HOME` 临时目录跑，不弹主人桌面浏览器）：在带 `BACK_RENDER_HOME=<tmpHome>`、`BACK_RENDER_BIN="$(command -v node) $(pwd)/bin/back-render.mjs"`、`BACK_RENDER_BROWSER_CMD=true` 的环境变量下运行 `python3 examples/export_mb_replay.py --out <tmpHome>/demo-mb-run` 生成真实 `mb` 回测复盘包，再运行 `node bin/back-render.mjs build <tmpHome>/demo-mb-run --out <tmpHome>/demo-mb-site` 生成离线目录；断言两个目录关键文件存在、离线目录 `du -sh` 体积合理（远小于旧版 164MB 的常规量级或有清晰数据支撑），执行完用 `BACK_RENDER_HOME=<tmpHome> node bin/back-render.mjs stop` 确保关闭测试 daemon 并清理临时目录。
  6. 只读确认 `/Users/admin/WorkSpace/quant-trading` 未被改动（例如 `git -C /Users/admin/WorkSpace/quant-trading status --short` 只读查看：若存在本任务开始前就有的未提交改动不碰它们，确认本任务没有新增修改 `quant-trading` 的文件；`sector_rotation_research` 下无新增输出文件）。

  Expected: 上述 6 项全部通过（报告中如实附运行结果，有失败先修复再宣称完成）。

---

## 附：设计文档（Spec）覆盖对照表

| Spec 章节 | 对应实施任务 |
|---|---|
| §2 目标/非目标/反目标（不碰主仓、盲测反目标、滚轮反目标、因子不混指标） | Global Constraints + Task 3/8/10/13 测试 |
| §3 数据库与环境实测事实（adjustflag=3、THS 表结构、DuckDB 边界、node:sqlite） | Task 4（SQL 与驱动）、Task 4 测试 |
| §4.1 包结构、IIFE 内联、antd 版本与主题/快捷键隔离 | Task 1、Task 10、Task 11 |
| §4.2.1 RawInputPayload、字段别名、多方案与内嵌快照、type 推断 | Task 3（测试 #1、#2、#3） |
| §4.2.2 稀疏快照无损签名、`trades` 反推（buy 含/sell 不含） | Task 3 + `shared/snapshots.ts`（Task 10） |
| §4.2.3 日期/代码清洗、`dataEndDate` 全量截断与跨期平仓 7 字段（含 `exitReason/divCash/holdDays`）置空及 trades 白名单 | Task 3（测试）+ Task 4/5/11/13 断言 |
| §5.1 manifest 字段、PlanMeta/fileKey、sectorScores | Task 1 类型 + Task 3 生成 |
| §5.2 daily/positions/candidates/events/trades/klines 元素契约 | Task 1 类型 + Task 3 实现 + Task 5 覆盖 |
| §5.3 CLI `open`/`build`/`serve`/`stop`/`runs`、覆盖红线、单位净值、离线导出规则与 `klineIndex`、紧凑 7 元组 | Task 3、Task 6、Task 11、Task 13、Task 14 |
| §5.4 daemon 进程模型、stdio 重定向防卡死、Python helper | Task 6（spawnSync 管道卡死断言）、Task 12、Task 13 |
| §6.1 数据源角色与优先级、配置文件、`BACK_RENDER_HOME` | Task 4 `config.ts`、Task 1 `paths.ts` |
| §6.2 驱动 SQL 口径与 `prev_close`、参数绑定 | Task 4（实现 + SQL 冒烟测试） |
| §6.3 市场宽度共享缓存与后台预热（Worker 分块 + DuckDB 快路径） | Task 5（实现 + 缓存隔离测试） |
| §6.4 K 线预热范围、覆盖优先级、前复权正确公式与成本同步 | Task 1 `qfq.ts`（公式单测）、Task 5 `kline.ts`、Task 8（成本/买卖点换算） |
| §7.1 Header、收益总览 Modal、成交明细 Drawer 与看买点跳转 | Task 10（组件与 jsdom 测试）+ Task 13 E2E |
| §7.2 主时间轴展开/收起/吸顶/迷你曲线/brush/遮罩 | Task 7 `timelineMath` + Task 9 + Task 13 E2E |
| §7.3 市场环境条与账户 KPI（亿元单位） | Task 5 单位转换 + Task 10 `MarketStrip` |
| §7.4 左侧自适应三态 + 双 false 布局、焦点生命周期、因子卡、事件卡 | Task 5 `sectorScores.ts` + Task 10（jsdom 测试）+ Task 13 E2E #8/#11 |
| §7.5 K 线显隐三态与记忆、主图 MA/EMA/BOLL 与单线开关、副图 `viewSubs` 单一模型、指标库白名单、参数弹窗、聚焦滚轮手势 | Task 7 `viewState` + Task 8（组件测试）+ Task 13 E2E #5/#6/#7 |
| §8 指标公式口径与全序列 warmup | Task 2（对拍黄金值测试 + warmup 不变性测试） |
| §9 测试策略（9.1 单测 / 9.2 E2E 全部 11 项 / 9.3 工程质量含 `window.onerror` 错误角标与 README） | 各任务 Vitest + Task 10 `error-badge` + Task 13 E2E（含 `globalSetup`）+ Task 14 README 与全量验证 |

---

## 修订记录（Fable 独立审阅后加固，已同步更新 spec）

本计划在初版自审后由 `fable` 子代理做全文独立审阅，并经主会话逐条对照真实库表、源码与实测验证后修正：跨期交易额外清理 `exitReason/divCash/holdDays` 并只落白名单字段；DuckDB 驱动全接口 `Promise` 化（`conn.run`/`getRowObjects` 异步），修复实测发现的 `v_daily.prev_close` 整列全 NULL 缺陷（统一 `COALESCE(prev_close, LAG(close)...)` 与全历史窗口保证单日/区间一致）及 `DuckDBDateValue` 日期序列化；离线所有数据 JS 自初始化且 `StaticDataProvider` 对 `daily/market` 也按需懒加载 `<script>`，`klineIndex` 带 `file` 字段；`Manifest` 落盘 `startDate/endDate` 消除 `manifestDailyStart` 悬空引用；THS 不存在板块用例改为已核实无记录的 `999999`；所有测试显式使用 `bin/back-render.mjs` 与 `BACK_RENDER_BIN` 不依赖 PATH；统一紧凑非空 `KBar[]`、统一 `DataProvider.loadPlanData` 收 `planId`、补 `focusKind`、Wilder null 延续前值与 CCI 实测口径对齐（含真实 Python 黄金值）、`tests/setup.ts` 提前至 Task 1、预热 `PrewarmScheduler` 依赖注入与 `partial` 按行存在判断、daemon `--br-home` 显式 argv 身份校验 + `'wx'` 并发冷启动锁防误杀与双开、Python `_clean` Series 优先 `tolist` 与 `timeout_s` 参数、§9.2 全部 11 项 E2E 精确断言补齐及 `globalSetup`/`E2E_TMP_HOME` 跨 worker 共享、`qfqPreclose` 乘 `factorNorm` 保证振幅不失真、`error-badge` 防白屏落地 Task 10。

# Back Render（back-render）回测过程可视化 Node CLI 设计文档

- 日期：2026-12-28
- 目标项目目录：`/Users/admin/WorkSpace/back_render`（当前为空目录、非 git 仓库）
- 文档状态：**已定稿**（完成原型对齐、独立检查员 builder-check 修订、主人确认 React + Ant Design 组件方案；离线分享形态经主人拍板定为「全量离线目录压缩成 zip」，不做单文件 HTML 选项）

> 标记约定：
> - **[已确认]**：与主人在本次讨论中明确确认或看过的原型交互，主人已拍板同意。
> - **[我的决定]**：我为落地补齐的实现与默认值决策，主人可在审阅设计时修改；实现者按此执行，不必再来问主人。

---

## 1. 背景与意图（Why）

主人在 `quant-trading/sector_rotation_research` 做 A 股量化策略研究（板块轮动、板块→个股、ML 选股、出场规则原型等），现有复盘可视化有两个来源，都存在明显问题：

1. `replay_viz/`（`renderer.py` + `template_html.py` + 1063 行字符串 `template_js.py`）：
   - 所有模块（方案横向对比 HTML 大表、7 段长说明、时间轴与缩略净值、资金磁贴、当日事件、板块 Top10、持仓表、板块标签、单张 K 线、608 笔历史成交表）串成一条纵向长页面，没有「总 → 市场 → 板块 → 个股」主次层级。
   - K 线只有一个槽位，看个股时看不到板块形态（互斥切换）；没有「当时市场环境」（大盘/沪深300 涨跌、全市场成交额、主板成交额）。
   - 写死 SlowA 口径（`top_ind`、SlowA 打分、`K` 槽位、`top_ind` 排名线），没有板块选择层的策略无法直接用。
   - Python 拼 `summaryTableHtml` 传给前端显示；为每次报告预生成 **661 个 K 线 `.js` 文件（139MB）** + 每日完整持仓快照 `daily_*.js`（每个 4.6MB），单目录产物 **164MB**，而用户一次只看几只 K 线。
   - K 线 `dataZoom` 在鼠标未聚焦悬浮时就拦截滚轮缩放，导致想滚页面却缩放了图。
2. `build_visual_report.py` 产出的单文件 HTML（20MB）绑定特定 SlowA 研究里程碑，不可复用给其他策略。

**意图**：抽离出一个独立的 Node CLI（命令名 `back-render`），后续任何新策略在回测结束后用一行调用即可自动生成标准化的回测复盘包并自动打开交互页面；页面有清晰主次层级、能看当时市场环境、板块/个股选择与经典技术指标，且交互手势不跟网页滚动打架。

---

## 2. 目标、非目标、反目标

### 2.1 目标（Goals）
- 提供独立 Node CLI 命令 `back-render`，不依赖 `quant-trading` 主仓的 Node 工程或配置。
- 策略侧接入成本极低：
  - **方式 A（推荐日常自动打开）**：在 Python 回测脚本末尾用标准库 `json` + `subprocess` 将内存数据以 JSON 通过 stdin 管道喂给 `back-render open --stdin-json`，回测完自动打开浏览器，Python 不被常驻服务卡住。
  - **方式 B（纯命令行读文件）**：`back-render open` 直接读取标准 JSON 或 CSV 文件（`--nav` + `--trades`），适合事后重开或手动整理的报告。
- 规范化转换、字段清洗、稀疏持仓压缩、标准目录生成**全部在 Node CLI 中实现一份**，方式 A 和方式 B 共用，不产生两套逻辑。
- 页面信息层级清晰（按第 7 节原型对齐规格），支持有板块层、无板块直接选个股、纯板块轮动三种策略形态。
- K 线只展示经典技术指标（MA/EMA/BOLL 等）并支持参数调整与副图钉住对比；选股参考因子单独放左侧卡片展示。
- 默认从本地两个 SQLite 数据库补齐 K 线（个股、板块、指数）与市场环境数据；支持可选的本地 DuckDB 数据源加速个股与市场宽度聚合；允许策略自带 K 线覆盖兜底。
- 支持两种浏览形态：本地服务交互模式（默认自动打开方式）与纯离线静态目录模式（`file://` 双击直开、可发给别人、无需数据库）。

### 2.2 非目标（Non-goals）
- 不修改 `quant-trading` 主仓的任何代码、配置、`package.json` 或文档（遵守 `sector_rotation_research/README.md` 边界声明）。
- 不修改任何冻结策略逻辑（如 `engine.py`），本工程交付物本身不包含对 `sector_rotation_research` 业务文件的改动；如何在某策略末尾调用 CLI 以文档示例和适配函数样例提供。
- v1 只做**日频（日线）**回放，不做分钟级/盘中实时回放，不接实时联网行情接口。
- 不做回测执行、参数寻优、组合优化本身；CLI 只可视化已有的回测输出。
- 不替代 `quant-trading/apps/web` 的在线实验管理平台。

### 2.3 反目标（Anti-goals，出现即视为缺陷）
- **盲测泄露**：页面以任何形式展示超出 `dataEndDate` 的行情 K 线、指数点位、市场成交额或涨跌家数（包括关掉「遮罩未来走势」之后）。
- **Python 被卡死或进程堆积**：`subprocess.run(...)` 同步调用后回测脚本不退、或每调用一次残留一个独立 Node 服务进程。
- **滚轮劫持**：鼠标未聚焦 K 线/主时间轴时，悬浮滚轮改变了图表缩放/平移而不是正常滚动网页。
- **指标与因子混装**：技术指标库/指标列表里混入 ML 因子（如 `ma20_bias` 等以因子库列名出现的项）；Python 拼 HTML 字符串传给前端渲染。

---

## 3. 已验证的环境与数据库事实（实现时以此为准，不要臆测表结构）

### 3.1 运行环境
- macOS（Darwin），Node `v22.22.2`（满足 `@duckdb/node-api` 的 `node >= 22.12.0`），`pnpm 10.33.0`。
- Python 环境不唯一（至少存在 `/Users/admin/WorkSpace/quant-trading/services/quant/.venv/bin/python` 与 `/Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13`）。
  - 因此 Python 调用方代码**只用标准库**（`json`、`subprocess`、`math`、`tempfile`），不依赖 numpy/pandas 一定安装；若传入对象是 pandas DataFrame / numpy 标量，提供简单鸭式类型转换（见 5.5 节）。
- `/Users/admin/WorkSpace/back_render` 作为独立包根目录（建议 `package.json` 私有 `"private": true`，Node >= 22，`type: "module"`）。**不执行 `git init` 或 git commit**（主人未要求）。

### 3.2 baostock SQLite
- 默认路径：`/Users/admin/WorkSpace/baostock_data/data/baostock.db`（存在）。
- 表 `stock_kline_d`（约 3000 万行，3 种复权各一份）：
  - DDL 关键列：`code TEXT`（格式 `'sh.600000'` / `'sz.000001'`）、`date TEXT`（`'YYYY-MM-DD'`）、`adjustflag INTEGER`（注释明确 **`1后复权 2前复权 3不复权`**）、`open, high, low, close, preclose, volume, amount, turn, trade_status, pct_chg`。
  - 索引：`PRAGMA index_list` 实测有主键索引 `sqlite_autoindex_stock_kline_d_1`（`pk=1`）与普通索引 `idx_skd_flag_date(adjustflag, date)`。
  - 实测单票查询 `WHERE code=? AND adjustflag=3 AND date>=? AND date<=? ORDER BY date`（2189 行）耗时 **约 10ms**；为防止 SQLite 选错 `idx_skd_flag_date` 慢查，SQL 加 `INDEXED BY sqlite_autoindex_stock_kline_d_1`（与项目 `data_loader.py` 现有一致）。
  - **主板口径**：代码中股票部分（去掉 `sh.`/`sz.` 前缀后）以 `'60'` 或 `'00'` 开头（即 `substr(code,4,2) IN ('60','00')`）。
  - **市场宽度性能实测**：全市场按 `date` 一次性 `GROUP BY` 扫 2015–2023（约 2189 天）耗时 **48 秒**（绝不能在请求线程同步跑！）；按单日精确查询（含全市场成交额、主板成交额、涨/跌家数一条 SQL 同时聚合）实测 **约 41ms/天**。设计缓存与后台预热见 6.3 节。
- 表 `index_kline_d`：`code`（`'sh.000001'` 上证指数、`'sh.000300'` 沪深300、`'sz.399001'` 深证成指、`'sz.399006'` 创业板指、`'sh.000905'` 中证500、`'sh.000852'` 中证1000 均存在）、`date, open, high, low, close, preclose, volume, amount, pct_chg`（无 `adjustflag` 字段）。指数表仅几千行，全段查询毫秒级。

### 3.3 同花顺（THS）SQLite
- 默认路径：`/Users/admin/WorkSpace/ths_data/同花顺K线数据.db`（存在）。
- 表 `标的维表` 列：`标的ID, 代码, 接口代码, 市场ID, 名称, 标的类别, 板块类型, 是否ST, 是否核心宽基, 上市日期, 更新时间`。
  - `标的类别` 实测只有 4 类：`主板个股`（3194）、`指数`（540）、`概念指数`（390）、`行业指数`（90）。
  - **重要**：THS 库**没有创业板/科创板个股**，所以「全市场成交额/涨跌家数」不能用 THS 个股算，必须走 `stocks` 数据源（baostock 或 DuckDB）。
  - 板块代码映射：行业板块内部代码如 `'881101'`（种植业与林业），在 THS 中 `标的ID = '行业指数_881101'`；概念板块如 `'885xxx'` 对应 `'概念指数_885xxx'`。实现时不要硬拼前缀：先执行 `SELECT 标的ID, 名称 FROM 标的维表 WHERE 代码=? AND 标的类别 IN ('行业指数','概念指数') LIMIT 1` 查得准确 `标的ID` 与名称并缓存（查不到再回退尝试 `'行业指数_'+code`）。
- 表 `日K线` 列（中文名需双引号）：`"标的ID", "市场ID", "复权方式", "时间戳", "时间", "开盘", "最高", "最低", "收盘", "成交量", "成交额", "换手率", "是否已收盘", "拉取批次"`。
  - 板块 K 线 SQL 口径（实测 9 年 2189 行耗时 **2.6ms**）：
    ```sql
    SELECT "时间" AS date, "开盘" AS open, "最高" AS high, "最低" AS low,
           "收盘" AS close, "成交量" AS volume, "成交额" AS amount, "换手率" AS turn
    FROM "日K线"
    WHERE "标的ID" = ? AND "复权方式" = ? AND "是否已收盘" = 1
      AND "时间" >= ? AND "时间" <= ?
    ORDER BY "时间" ASC
    ```
  - `复权方式` 取 `'不复权'`（板块指数一般只有不复权，前端切「前复权」时若板块无 qfq 则回退原值并禁用按钮或提示）。日期比较用字符串列 `"时间"`（格式 `'YYYY-MM-DD'`）。

### 3.4 本地 DuckDB（可选数据源）
- 本机已发现的真实文件：`/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb`（由已安装的全局 npm 包 `@hithink-tech/hithink-finance-cli` 维护）。
- 该包使用官方驱动 `@duckdb/node-api`（版本 `1.5.4-r.1`）。我们在 `back_render` 自己 `package.json` 里声明依赖 `"@duckdb/node-api": "^1.5.4"`（若离线安装受限，可选 `optionalDependencies` 并在缺包时给清晰安装提示，避免阻塞纯 SQLite 用法）。
- 已实测用 `@duckdb/node-api` 只读打开成功且非常快：`DuckDBInstance.create(path, { access_mode: 'READ_ONLY' })` 打开 **40ms**；`v_daily` 按日聚合 `date <= '2023-12-31'` 全段 1726 天成交额 **19ms**；单股 4 年 K 线 **29ms**。
- 库内表/视图：
  - `v_daily`：`thscode`（`'000001.SZ'` / `'600000.SH'` 格式）、`date`（DATE 类型，驱动返回 `DuckDBDateValue` 对象，SQL 中须 `CAST(date AS VARCHAR)` 取 `'YYYY-MM-DD'` 字符串）、`open, high, low, close, prev_close, volume, amount`（均 DOUBLE，`close/volume/amount` 为 JS number）。
  - `v_daily_qfq`（前复权）、`v_daily_hfq`（后复权）：`thscode, date, open, high, low, close, volume, amount`。
  - `dim_symbol`：`thscode, ticker, name, exchange, asset_type`（`asset_type` 实测只有 `'a-share'`）。**没有指数、没有板块指数**（查 `000300%` 为空）。
  - 因此 DuckDB 驱动只支持角色 `stocks`（个股 K 线与全市场/主板成交额、涨跌家数），不支持角色 `indices` 与 `boards`；若用户把 `indices`/`boards` 也配成 `duckdb`，在启动/open 校验阶段直接报中文配置错误提示改回 baostock/ths。
  - `v_daily` 主板过滤：`substr(thscode, 1, 2) IN ('60', '00')`；代码内部转换：`600000` ↔ `'600000.SH'`，`000001` ↔ `'000001.SZ'`（规则：6 开头 → `.SH`，0/3 开头 → `.SZ`）。
  - **前收盘实测修正**：`v_daily.prev_close` 列虽存在但**整列全为 NULL**（实测 2023-12-29 全市场 5224 行 `COUNT(prev_close)=0`）。因此凡需前收盘价处（个股 `preclose`、涨跌平比较）统一用 `COALESCE(prev_close, LAG(close) OVER (PARTITION BY thscode ORDER BY date))`——上游若以后补了真实除权参考价 `prev_close` 会优先采用，当前全空时回退前一交易日收盘。单日宽度查询的窗口函数也必须回溯 `date <= 当日` 的全部历史（不能只取最近 2 天，否则长期停牌后复牌个股在窗口内只有 1 行会漏算涨跌），以保证 `getMarketDailyOne(d)` 与 `getMarketDailyRange` 在 `d` 日结果完全一致（已实测一致）。
  - **BigInt**：`COUNT(*)`、`SUM()` 等返回 JS `BigInt`，数据出口统一递归转换 `bigint -> Number`，并处理 `Date` 对象转 `'YYYY-MM-DD'` 字符串。
  - **写锁**：若 hithink-finance 正在写入同步，`access_mode: 'READ_ONLY'` 打开会报锁冲突。驱动层捕获锁错误时做最多 3 次短间隔重试（200ms/500ms/1000ms），仍失败则给出可读中文错误（「DuckDB 正在被 hithink-finance 同步写入占用，请稍后重试，或在配置中切回 baostock-sqlite」）。服务进程内对同一 DuckDB 文件**复用单实例单连接**（`Map<path, { inst, conn }>`，`conn` 用 Promise 互斥队列串行执行查询），不要每次请求开关文件；关闭用同步方法 `conn.closeSync()` 后 `inst.closeSync()`，并从缓存 `Map` 删除该 `path` 防止二次关闭或复用已关闭连接。
- Node 内置 `node:sqlite`：实测可直接 `new DatabaseSync(path, { readOnly: true })` 读 baostock。它会向 stderr 打 `ExperimentalWarning`。建议优先使用零原生编译依赖的 `node:sqlite`（在启动脚本或 CLI 入口用 `process.removeAllListeners('warning')` 或 `--disable-warning=ExperimentalWarning` 抑制该警告），是否换 `better-sqlite3` 留给实现者（若换需验证 pnpm 下 prebuilt 安装正常）。

---

## 4. 整体技术架构

### 4.1 包结构与模块边界
单一 pnpm 包（不是 monorepo），位于 `/Users/admin/WorkSpace/back_render`：

```
back_render/
  package.json                  # bin: { "back-render": "./bin/back-render.mjs" }
  bin/back-render.mjs           # 入口：抑制 ExperimentalWarning，import ../dist/cli.mjs
  src/
    cli/                        # commander 命令解析：open / build / serve / stop / runs
    normalize/                  # 唯一的数据规范化与标准 run 目录写出（A、B 共用）
    datasources/                # DataSourceDriver 接口与 baostock / ths / duckdb 实现、角色解析
    market/                     # 市场环境聚合、共享磁盘缓存、后台 worker 分块预热
    server/                     # 本地 HTTP 服务、daemon 守护进程管理、API、静态资源服务、离线打包
    indicators/                 # 技术指标纯函数库（主图叠加与副图，含参数）——前端与测试共用
    web/                        # 前端 React + TS 源码，Vite 构建到 dist/web
  scripts/                      # 开发辅助脚本（如演示样例生成）
  examples/                     # 可运行的三种策略接入样例（生成 demo run 目录）
  docs/superpowers/specs/       # 本设计文档
```
- 构建工具：TypeScript + `tsup`（打包 CLI 与 server 为 `dist/cli.mjs`）+ Vite（构建 `src/web` 到 `dist/web`）。CLI 包内置打包好的前端静态文件，安装/构建后运行不依赖外部 CDN、不联网加载资源（ECharts/自绘库全部本地打包）。若主人需要全局敲 `back-render`，在 `back_render` 执行 `pnpm link --global`（写进 README 使用说明，不在构建测试里自动改全局环境）。
- 前端技术栈 **[已确认]**：**React 19 + Ant Design（antd）+ TypeScript + Vite**。版本与现有 `quant-trading/apps/web` 对齐：`react`/`react-dom` 用 `19.x`（参考 `apps/web` 当前 `19.3.1`），`antd` 锁 `6.7.x`（参考 `6.7.4`），`@ant-design/icons` 锁 `6.3.x`（避免未验证的未来大版本）。全部依赖经 Vite 本地打包进 `dist/web`，**不使用任何 CDN 或外部字体链接**，离线 `file://` 直开完全可用。
  - **antd 与自绘边界 [已确认]**：
    - 通用 UI 控件优先用 antd：`Button`、`Select`（方案切换、舞台档位、速度）、`Segmented`（`只看个股/只看板块/双图同屏`、`左右/上下`、`仓位/回撤/成交额` 切换）、`Input` / `InputNumber`（跳日期、参数表单）、`Modal`（指标库、参数设置、收益总览、指数 K 线弹窗）、`Drawer`（成交明细）、`Table`（成交明细、方案指标对比、分年度收益）、`Checkbox` / `Switch`（遮罩未来、吸顶、复权切换）、`Tooltip`、`Tag` / `Badge` 等。
    - **图形区保持自绘**：K 线主图（蜡烛、MA/EMA/BOLL 线、通道填充、B/S 买卖点、持仓色带）、副图指标窗格（MACD 柱线、十字线、22px 独立数值标题带）、主时间轴曲线与 brush 手柄，用 **Canvas（蜡烛/柱线/曲线）+ SVG 或 DOM 叠加层（十字线、文字标签、可点击图例）** 自绘，保证 1:1 像素对齐和聚焦滚轮手势完全可控。副图指标 Tab 标签条因带自定义钉住小圆点，可用普通 `div` 自绘样式与 antd 暗色风格协调，不硬套 `Tabs` 组件。
  - **暗色主题统一**：顶层用 antd `ConfigProvider` 配 `theme={{ algorithm: theme.darkAlgorithm, token: { colorBgBase: '#0b1220', colorBgContainer: '#131c2e', colorBgElevated: '#1a2540', colorBorder: '#263350', colorText: '#e5ecf6', colorTextSecondary: '#8fa1bd', colorPrimary: '#38bdf8', borderRadius: 6 } }}`；涨跌色在业务样式中固定红涨 `#f04b5f` / 绿跌 `#16b876`（覆盖 antd 默认状态色避免混淆）。补充布局间距用少量普通 CSS 文件 + CSS 变量，不引入 Tailwind。
  - **弹窗与快捷键协调**：当任何 antd `Modal` / `Drawer` 处于打开状态（或在 `Input`/`Select` 输入中）时，全局回放快捷键（方向键、`T`、`+`/`-`/`0`、空格）一律不响应；`Esc` 只关闭当前最上层弹窗/抽屉，关闭后把焦点还给之前聚焦的 K 线卡片或主时间轴。

### 4.2 唯一规范化流水线 `normalize`
目录结构（标准 run 目录）：
```
<run_dir>/
  manifest.json
  daily/<fileKey>.json          # 逐日净值与账户（数组，按日期升序）
  positions/<fileKey>.json      # 稀疏持仓快照（只在变化日存完整持仓）
  candidates/<fileKey>.json     # 可选：稀疏选股候选/榜单快照（无则文件不存在）
  events/<fileKey>.json         # 当日事件流（无则空数组）
  trades/<fileKey>.json         # 历史成交记录（无则空数组）
  klines/<kind>_<code>.json    # 仅当调用方自带 K 线覆盖时存在
```
任何入口都先转成内存中的 `RawInputPayload`，调用同一个 `normalizeAndWrite(rawPayload, options) -> { runDir, runId, warnings }`。

#### 4.2.1 `RawInputPayload` 输入契约（A、B 共用，字段别名在 Node 内统一兼容）[我的决定]

为避免每个策略都写转换代码，规范化器同时接受 camelCase 与常见 snake_case/中文列名别名（先按字段别名表统一映射到内部规范字段，再走后续流程）：

| 规范字段 | 接受的别名（按优先级） |
|---|---|
| `date` | `date`, `日期`, `trade_date`, `time` |
| `equity` | `equity`, `total_equity`, `total_value`, `mkt_value_plus_cash`, `总权益`, `总资产`（`nav`/`净值` 见单位净值规则） |
| `cash` | `cash`, `可用现金`, `现金` |
| `posRatio` | `posRatio`, `pos_ratio`, `position_ratio`, `仓位比例`, `仓位` |
| `code` | `code`, `symbol`, `thscode`, `股票代码`, `证券代码` |
| `buyDate` | `buyDate`, `buy_date`, `buy_fill_date`, `signal_buy_date`, `买入日期`, `建仓日期` |
| `sellDate` | `sellDate`, `sell_date`, `sell_fill_date`, `卖出日期`, `平仓日期`（允许 `null`/空字符串） |
| `buyPrice` | `buyPrice`, `buy_price`, `buy_fill_price`, `买价`, `买入价` |
| `sellPrice` | `sellPrice`, `sell_price`, `sell_fill_price`, `卖价`, `卖出价` |
| `costPrice` | `costPrice`, `cost_price` 显式优先；未给时回退用 `buyPrice`/`buy_price`/`buy_fill_price`（即**图上成本线默认画真实成交买入价，不含佣金摊薄**，避免最低 5 元佣金把小额交易的价格成本线抬高造成视觉错位；不从 `cost_total/shares` 推） |
| `sectorCode` / `sectorName` | `sectorCode`, `ind_code`, `board_code` / `sectorName`, `ind_name`, `board_name` |
| `shares` | `shares`, `股数`, `持股数` |
| `exitReason` | `exitReason`, `exit_reason`, `sell_reason`, `卖出原因` |
| `msg` | `msg`, `message`, `note`, `原因`, `说明` |
| `name` | `name`, `stock_name`, `disp_name`, `名称`, `股票名称` |

输入顶层结构支持以下三种形式（内部统一归并成 `Record<planId, PlanInputData>`）：
1. **单方案/平铺数组**：顶层 `daily`（或 `nav`）为数组；`positions` / `trades` / `events` / `candidates` 为数组。若这些数组中的行带 `plan` 或 `planId` 字段，则按该字段分组到对应方案；不带则归入 `options.plan`（CLI `--plan`，默认 `payload.defaultPlan` 或 `'main'`）。
2. **`byPlan` 字典（多方案推荐结构）**：顶层 `byPlan: { [planId]: { label?, metrics?, badges?, notes?, daily: [...], positions?: [...], trades?: [...], events?: [...], candidates?: [...] } }`。此时顶层其他 `daily` 等数据字段忽略或与之合并（不混用时清晰）。
3. **内嵌每日快照流（兼容现有 `mb_stock_backtest` 的 `daily_snapshots`）**：`daily` 数组的每一行若自带 `positions`（数组）或 `events`（数组）或 `top_ind`（数组，视作板块榜单候选 `candidates` 的来源之一：`{type:'board', code: ind_code, name: ind_name, score, rank}`），规范化器自动把这些内嵌数组拆分到对应方案的 `positions` / `events` / `candidates` 输入中（前提是调用方没有另外显式传同名的独立字段，显式字段优先）。

其他顶层字段与输入形态规则：
- `plans`（`PlanMeta[]`）仅作方案元数据补充：规范化时汇总「`plans` 中列出的 id ∪ 数据中出现的全部 `planId`」生成最终 `manifest.plans`，未提供元数据的方案自动补 `{ id, label: id }`（**绝不把多方案静默丢成单个 `'main'`**）。
- `positions` 输入元素既接受快照对象 `[{ date, items: PositionItem[] }]`，也接受自带 `date` 的扁平持仓行数组（自动按 `date` 分组为 `{ date, items }`）。
- `klines` 输入既接受数组 `[{ kind, code, name?, bars: KBar[] }]`，也接受映射 `{ "<kind>_<code>": KBar[] 或 { name?, bars: KBar[] } }`，统一解析后写入 `klines/<kind>_<code>.json`。
- `type`（标的类型 `stock` / `board`）推断优先级 [我的决定]：
  1. 行内显式 `type` 或 `assetType` / `asset_type`（若为 `'board'`/`'sector'`/`'板块'` → `board`；`'stock'`/`'个股'` → `stock`）；
  2. 若 6 位代码匹配 `/^(881|885)\d{3}$/`（同花顺行业指数 `881xxx`、概念指数 `885xxx` 固定号段；A 股股票代码号段为 `60/00/30/68` 及北交所 `43/83/87/920`，与 `881`/`885` 不重叠）→ 判为 `board`，并在 `warnings` 记录自动识别的板块代码数量；
  3. 在 `sectorUniverse` 中列出的代码 → `board`；
  4. 其余 → `stock`。推断结果同步决定自动推断 `layers.sector`。
- `sectorScores`：v1 为**整个 run 共享一份**（存于 `manifest` 顶层），不支持不同方案各自不同的板块打分矩阵（若多方案共享同一板块信号——如 P1–P5 都用同一 SlowA 信号——直接共享即可；文档注明此 v1 限制）。

#### 4.2.2 持仓稀疏压缩与快照生成规则 [我的决定]
1. 若输入给了显式 `positions`（每日完整列表或稀疏列表），先展开成「按 `daily` 日期轴对齐的每日完整持仓列表」（未给 `positions` 的日子沿用最近上一快照，早于首个快照日为空仓）。
2. 规范化器再从**每日完整持仓**生成稀疏快照，采用**无损业务字段签名**（修复「股数没变但 `statusNote`/`factors` 变了被吞掉」的问题）：
   - 落盘的 `PositionItem` 字段：`type, code, name, shares, weight, costPrice, statusNote, sectorCode, sectorName, factors`（键排序后稳定序列化）。
   - **`close` 和 `pnlPct` 默认不写入 `positions` 落盘**（它们每天随收盘价变化，若入签名会导致天天生成快照失去稀疏意义）；前端展示现价/浮动盈亏时按当日 K 线收盘价与 `costPrice` 现算（若缺 `costPrice` 则只显示现价，不硬凑成本）。
   - 变化签名 = 当日 `items` 按 `type + ':' + code` 排序后上述落盘字段 JSON 的稳定序列化字符串。与前一交易日签名不同（或首个交易日）则写入一条 `{ date, items: 当日完整列表 }` 快照。因签名包含 `statusNote` 和 `factors`，「次日拟卖」状态变化与每日因子变化都会准确保存，二分还原后的这些字段与输入 **100% 一致**。
3. `candidates` 稀疏压缩同理，签名覆盖 `{ type, code, name, score, rank, factors }`（候选分数/排名变化也会触发保存新快照）。建议调用方候选榜传 Top 30–50（契约不强制截断，只在超大候选列表如 > 500/天时给 warning）。
4. 若未给 `positions` 但给了 `trades` → 规范化器从 `trades` 反推每日收盘持仓快照，再走上面同一稀疏压缩：
   - 持仓判定口径（已对 `mb_stock_backtest` 100 笔实测确认：**`buyDate` 当日收盘持有，`sellDate` 当日收盘不持有**，因为 T+1 开盘卖出）：`buyDate <= d` 且（`sellDate` 为 `null`/空 或 `d < sellDate`）。
   - 推导出的持仓项含 `{ type, code, name, shares, costPrice: buyPrice, sectorCode, sectorName }`；未给 `shares` 时 `shares` 置 `null`（只按标的存在与否判断持有）。

#### 4.2.3 通用清洗与 `dataEndDate` 全量截断（盲测安全底线）
- 日期归一：接受 `'YYYY-MM-DD'`、`'YYYY/MM/DD'`、`'YYYY-MM-DD HH:mm:ss'`、`Date` 实例、`pandas Timestamp` 序列化后的 ISO 字符串、`YYYYMMDD`；统一输出 `'YYYY-MM-DD'`。
- 股票代码归一：从 `'sh.600000'`、`'600000.SH'`、`600000`、`'000001'`、甚至 CSV 里丢前导零变成的 `1` 或 `'1'` 中，提取纯数字部分后 `padStart(6, '0')` 得到 6 位代码（若原始为带字母等非纯数字特殊代码则保留原字符串并给出 warning）。**严禁把 `000001` 变成 `'1'`**。板块 `881xxx` 等 6 位代码同样适用补零/保留规则。
- 清洗 `NaN` / `Infinity` / `-Infinity` / 字符串 `'NaN'` → `null`（Python 侧也按 5.4 节 `_clean` 预清洗并以 `allow_nan=False` 发送）。
- `dataEndDate` 计算与**全量物理截断** [我的决定]：
  - 默认 = 所有方案 `daily` 中最大的 `date`。
  - 若调用方显式提供 `dataEndDate`，取 `min(显式 dataEndDate, max(daily.date))` 作为最终截止日，写入 `manifest.json` 的 `dataEndDate`。
  - **不仅行情 SQL 截断，策略自身的所有时序数据也在规范化阶段物理截断到 `date <= dataEndDate`**，确保前端任何模式（含关闭遮罩未来）都拿不到截止日后的信息：
    - `daily`、`positions`、`candidates`、`events`：直接剔除日期 > `dataEndDate` 的记录/快照；
    - `trades`：保留 `buyDate <= dataEndDate` 的记录；若某笔 `sellDate > dataEndDate` 或 `sellDate == null`（含 `sellDate` 为 null 但脏输入仍带卖出结果的记录），一律视为截至截止日尚未平仓——统一置 `sellDate = null`，并将所有依赖卖出结果才知道的 **`sellPrice`、`pnlNet`、`retNet`、`exitReason`、`divCash`、`holdDays` 全部置为 `null`**（`holdDays` 固定置 `null` 不做交易日重算；`divCash` 原值是截至卖出日的累计分红，含截止日后分红故必须清空），在成交表显示「持有中」，浮盈由前端按当日 K 线计算，**绝不泄露截止日之后的平仓价、平仓盈亏、卖出原因、期末持有天数与未来分红**。此外 `trades` 落盘**只保留 §5.2 列出的白名单字段**，原始 `closed_trades` 中的 `sell_amount`、`sell_comm`、`stamp_tax`、`sell_signal_date` 等卖出派生字段一律不写入标准 run；
    - `benchmarks`：若带 `dates` 则按日期过滤到 `<= dataEndDate`；若不带 `dates`（与默认方案日期对齐），按默认方案 `daily` 截断后的长度同步截断 `nav`；
    - `sectorScores`：按 `sectorScores.dates` 过滤出 `<= dataEndDate` 的索引，同步切片 `values` 每行并更新 `dates`。
  - 截断后若任一方案 `daily` 为空（例如显式 `dataEndDate` 早于回测起始日），直接报错终止并给出中文说明，不生成空报告。
  - 自带 `klines` 中 `date > dataEndDate` 的记录统一剔除并在 `notes`/`warnings` 记录警告。主时间轴日期轴与游标可到达的最大日期 = 截断后的 `daily` 最后日期（自然 `<= dataEndDate`）。

---

## 5. 数据契约与调用接口（重点）

### 5.1 `manifest.json` 字段规格
| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `schemaVersion` | `1` | 必填（规范化自动写入） | 契约版本 |
| `generator` | `'back-render'` | 必填（自动写入） | 工具身份标记，用于安全识别本工具生成的目录以允许原子覆盖 |
| `normalized` | `true` | 必填（自动写入） | 标识这是已规范化的标准 run 目录（区别于原始输入 JSON） |
| `title` | string | 默认 `'策略复盘'` | 页面标题 |
| `initCash` | number | 金额模式默认 `daily[0].equity`；单位净值模式默认 `1_000_000`（见 5.3 节） | 初始资金，用于净值归一与金额展示（先定 `initCash` 再做 `equity = nav * initCash` 换算，顺序单向无循环） |
| `defaultPlan` | string | 默认 `plans[0].id` | 默认打开的方案 id |
| `plans` | PlanMeta[] | 默认从数据中出现的所有方案自动汇总（单方案默认 `[{id:'main', label:title}]`） | 多方案元数据（见下） |
| `dataEndDate` | `'YYYY-MM-DD'` | 默认 `max(daily.date)` | 行情硬截止日（写入最终归一值） |
| `startDate` | `'YYYY-MM-DD'` | 截断后全部方案 `daily` 的最早日期 | 全局回测起始日（daemon 重启后仅从磁盘 manifest 即可确定 K 线预热起点与列表日期范围） |
| `endDate` | `'YYYY-MM-DD'` | 截断后全部方案 `daily` 的最晚日期（恒等于 `dataEndDate`） | 全局回测结束日 |
| `dataSources` | `Record<Role, SourceSpec>` | 可选，角色含 `'stocks'\|'indices'\|'boards'` | 各角色独立指定数据源（见第 6 节） |
| `notes` | string[] | 默认 `[]` | 口径/偏差说明，显示在「收益总览」弹层 |
| `benchmarks` | `{ label: string, nav: (number\|null)[], dates?: string[] }[]` | 默认 `[]` | 额外基准曲线（与默认方案日期对齐，可选自带 dates）；沪深300 基准无需传，CLI 自动生成 |
| `layers` | `{ sector?: boolean, stock?: boolean }` | 自动推断 | 是否展示板块层/个股层。自动推断规则：存在 `board` 类型持仓或 `sectorScores` 或板块候选 → `sector=true`；存在 `stock` 类型持仓或个股 trades/candidates → `stock=true` |
| `sectorUniverse` | `{ code: string, name: string }[]` | 可选 | 板块代码与名称映射（用于显示板块中文名；不给则尝试从 `dataSources.boards` 的 `标的维表` 读取，再回退显示代码） |
| `sectorScores` | `{ label?: string, dates: string[], codes: string[], values: (number\|null)[][] }` | 可选 | 板块打分矩阵：`values[codeIdx][dateIdx]`（**维度顺序写死为 `[codeIdx][dateIdx]`**）。提供时左侧「板块打分 Top N」在任意日期可实时算出完整排名；同时驱动板块 K 线的「板块打分」与「板块排名」副图。不提供时不生成排名副图，左侧板块列表仅展示当前持仓/选中板块与策略给定的板块候选 |

`PlanMeta`：
```ts
type PlanMeta = {
  id: string;
  label: string;
  fileKey: string;     // 规范化自动生成：对应数据文件名（如 'main' -> daily/main.json）
  metrics?: { label: string; value: string; tone?: 'up' | 'down' | 'neutral'; hint?: string }[];
  badges?: string[];   // 口径标签，如 ['本金2万元', 'T+1开盘成交', '零2024+盲测数据']
  notes?: string[];    // 该方案专属说明
};
```
`metrics` 是结构化键值（替代旧版 `summaryTableHtml` HTML 字符串），前端统一渲染对比表格和卡片；`tone` 控制涨跌色（不提供则按文本是否以 `+`/`-` 开头辅助判断，或由 builder 简单处理，禁止前端 `innerHTML` 注入未转义 HTML）。

### 5.2 各数据文件的元素结构
> 文件名中的 `<fileKey>` 取自 `manifest.plans[].fileKey`（常规即方案 id）。HTTP API 路由里的 `:planId` 参数接收业务方案 `id`，服务端先查 `manifest.plans` 找到对应 `fileKey` 再读文件（查不到返回 404，绝不把 URL 参数直接拼路径）。离线 `StaticDataProvider` 同样按 `plans` 中的 `fileKey` 拼文件名。
- `daily/<fileKey>.json`（数组，每项）：
  `{ date: string, equity: number, cash?: number|null, mktValue?: number|null, posRatio?: number|null, dayReturn?: number|null }`
  - `posRatio` 缺省且 `cash` 存在时前端算 `1 - cash/equity`；`dayReturn` 缺省前端按相邻 `equity` 比值算；累计收益与回撤前端按 `equity` 推导。
- `positions/<fileKey>.json`（稀疏快照数组，按 `date` 升序）：
  - 每项：`{ date: string, items: PositionItem[] }`。
  - **语义明确**：存的是「截至该日收盘的**完整持仓列表**」，不是相对上一天的增减差分。前端给定日期 `d` 用二分查找最后一个 `snapshot.date <= d` 的快照；若 `d` 早于第一个快照日期则为空仓。
  - `PositionItem`：
    `{ type: 'stock'|'board', code: string, name?: string, shares?: number|null, weight?: number|null, costPrice?: number|null, statusNote?: string, sectorCode?: string, sectorName?: string, factors?: Record<string, number|string|null> }`
    - `factors`：策略自报的当日选股参考因子键值对（直接显示在左侧「当时选股参考因子」卡）；未给 `factors` 时，因子卡回退展示从 K 线即时计算的通用参考值（20日/60日动量、RSI14、20日乖离、换手率、ATR% 等）。
    - 现价与浮盈展示：前端加载该标的 K 线后取回放日收盘价作为现价；若 `costPrice` 存在则按 `(现价 - costPrice)/costPrice`（`raw` 模式直接用不复权收盘价与真实成交价成本比；`qfq` 模式下价格与成本同乘当日因子，比例一致）算浮动盈亏比例，未给 `costPrice` 只显示现价、盈亏显示 `--`，不硬凑成本。
- `candidates/<fileKey>.json`（可选，结构同稀疏快照：`[{ date, items: CandidateItem[] }]`）：
  - `CandidateItem`：`{ type?: 'stock'|'board'（默认 stock）, code: string, name?: string, score?: number|null, rank?: number|null, factors?: Record<string, number|string|null> }`。
  - 用途：纯个股选股策略展示「当日策略打分 Top N / 候选池」（不只是当前持仓的几只）；两层策略也可用它给出当日入选板块或个股候选列表。同样按「当日完整候选列表」稀疏存储。
- `events/<fileKey>.json`：
  `[{ date: string, side?: 'buy'|'sell'|'dividend'|'block'|'info', type?: string, code?: string, name?: string, msg: string }]`
  - `side` 决定左侧色条颜色（buy 红、sell 绿、dividend 金、block 紫、info 灰），有 `code` 可点击定位到该股/板块 K 线。
- `trades/<fileKey>.json`：
  `[{ id?: string, type?: 'stock'|'board'（默认 stock）, code: string, name?: string, buyDate: string, sellDate?: string|null, buyPrice?: number|null, sellPrice?: number|null, shares?: number|null, pnlNet?: number|null, retNet?: number|null, divCash?: number|null, holdDays?: number|null, exitReason?: string, sectorCode?: string, sectorName?: string }]`
  - `sellDate: null` 表示期末未平仓，成交表中显示「持有中」，K 线持仓色带画到回放日为止；`sellPrice` 允许 `null`（**废除旧版 17 字段强制非空校验**）。
- `klines/<kind>_<code>.json`（策略自带 K 线覆盖，可选）：
  `{ kind: 'stock'|'index'|'board', code: string, name?: string, bars: KBar[] }`
  - 其中 `KBar` 为对象：`{ date: string, open: number|null, high: number|null, low: number|null, close: number|null, volume?: number|null, amount?: number|null, turn?: number|null, preclose?: number|null }`（按 `date` 升序）。
  - **强约束 [我的决定]**：标准契约统一使用字段明确的 `KBar` 对象，不使用无字段名的 OHLC 位置数组（历史代码里 `[o,c,l,h]` 与 `[o,h,l,c]` 顺序不一致曾造成混淆，这里从契约层根除）。

### 5.3 CLI 命令规格
命令名 `back-render`，全部支持 `--help`。

1. `back-render open`（默认主命令，也可允许直接 `back-render <input.json>` 作为 `open` 的省略写法）：
   - 输入三选一（互斥，同时给报错）：
     - `--stdin-json`：从 stdin 读完整 JSON 字符串作为未打包 payload。
     - 位置参数 `<fileOrDir>`：若为标准 run 目录（含 `manifest.json` 且已规范化，`schemaVersion===1` 且标记 `"normalized": true` 在 manifest 中——加 `manifest.normalized: true` 字段区分「原始 payload 单文件」与「标准目录」），直接注册/打开；若为 JSON 文件则读出 JSON 走规范化器生成标准 run 目录。
     - `--nav <csv或json路径>`（必填于该模式下）+ 可选 `--trades <路径>` + `--positions <路径>` + `--events <路径>` + `--candidates <路径>`。
   - CSV 支持选项：`--col-map '<json字符串>'`（如 `{"date":"交易日期","equity":"总资产","code":"证券代码","buyDate":"买入日期","sellDate":"卖出日期","buyPrice":"买价","sellPrice":"卖价","shares":"股数","exitReason":"卖出原因"}`）用于列名特殊映射。默认自动兼容 4.2.1 别名表中的中英文列名（匹配不区分大小写、空格与下划线）。
   - 单位净值与金额模式（消除 `initCash` 循环定义）[我的决定]：
     - 判定为「单位净值模式」的条件：显式 `--nav-is-unit`，或输入数据没有 `equity` 字段而使用了 `nav`/`净值` 字段（若某字段列值首值 < 10 且非显式 `equity` 列，按净值处理）。
     - 换算顺序固定单向：先确定 `initCash`（若显式 `--init-cash`/`initCash` 则用它；单位净值模式未给时默认 `1_000_000`（100 万元虚拟本金）并在 `manifest.notes` 写明「输入为单位净值，展示金额按 100 万元虚拟本金折算，收益率与回撤按净值计算」；金额模式未给时 `initCash = 排序后 daily[0].equity`），再做 `equity = nav * initCash`。单位净值模式下前端「总权益」卡副标题附注当前净值值（如 `净值 1.234`），收益百分比完全精确。
   - 通用选项与目录/覆盖规则 [我的决定，安全红线明确]：
     - `--title <str>`、`--init-cash <number>`、`--default-plan <id>`、`--plan <id>`（单文件输入指定方案 id，默认 `'main'`）、`--plan-label <str>`。
     - 输出路径解析：**`--out <dir>` 永远表示 run 目录本身的精确路径**（`runDir = path.resolve(dir)`，绝不自动在其下再拼 `runId` 子目录）。不传 `--out` 时 `runDir = path.resolve(runsDir, runId)`。
     - `--run-id <id>`：指定 run 的唯一 id（未传时默认生成 `YYYYMMDD-HHmmss-<6位随机>`），仅在默认 `runsDir` 模式下用于拼目录名与标识。**`--out` 与 `--run-id` 同时传入视为参数冲突，直接报错提示二选一**（避免目录名与 id 不一致）。
     - **目录覆盖安全红线**：任何写入/覆盖目标 `runDir`（无论是默认 `runsDir/<runId>` 还是显式 `--out`）都必须满足以下之一才允许落盘：① 目标路径当前不存在；② 目标目录内存在 `manifest.json` 且可解析、含 `"generator": "back-render"` 和 `"schemaVersion": 1`（确认是本工具生成的 run 目录）。若目标目录已存在但不是本工具 run 目录（例如用户 `--out` 指向了 `outputs` 等普通业务目录），**直接拒绝写入并报中文错误，绝不删除或清空其中任何文件**。
     - 原子替换：通过安全检查后，先写入同级临时目录 `<runDir>.tmp-<随机后缀>/`（完整写好所有文件并校验 `manifest.json` 存在），再将旧目录 rename 为 `<runDir>.bak-<随机后缀>`、把临时目录 rename 为正式 `runDir`，成功后删除备份目录（失败则把备份 rename 回去回滚，避免跨文件系统 copy 或半文件暴露；临时/备份目录与目标在同一父目录保证同一文件系统原子 rename）。若残留同名 `.tmp-*` 先清理自建临时目录。
     - `--data-source <role=type:path>`（可重复传入）与 `--data-sources-file <json路径>`（直接传整个 `dataSources` JSON 文件路径，推荐路径含冒号/中文/空格时使用）覆盖 manifest `dataSources`。
     - 打开控制选项（互斥优先级写死）：
       - `--no-open`：优先级最高——只规范化生成标准 run 目录并打印结果（若同时给了 `--offline`，仍生成离线站点文件，但**不打开任何浏览器、不拉起/不触碰后台服务**，完全静默落盘）。对应批量参数遍历 `open=False`。
       - `--no-browser`：通知/复用常驻服务并注册 run，但不新开浏览器标签页（stdout 或 `--json` 返回 `url` 供用户自行点击）。
       - 默认（都不传）：生成标准 run 目录 → 拉起/复用常驻服务 → 自动打开浏览器标签页。
     - `--offline`：在生成标准 run 目录后，额外生成 `file://` 可直接双击打开的离线静态站点。**离线站点默认目录统一为 `<runDir>-offline/`**（独立同级目录，绝不放在 `runDir` 内部），可用 `--offline-out <dir>`（或 `build` 命令的 `--out`）指定其他离线目录（`--out` 在 `open` 中始终指 run 目录，不挪作离线目录用途，语义唯一）。不带 `--no-open` 时生成后用系统默认浏览器直接打开离线 `index.html`（不依赖后台服务）。
   - 标准 JSON 输出选项 `--json`：stdout 仅输出一行 JSON `{ runId, runDir, url?, offlineHtml? }`（未打开服务时 `url` 省略或为 `null`，未生成离线时 `offlineHtml` 为 `null`；非 `--json` 时 stdout 打印人类可读摘要，所有日志/警告走 stderr，保证 `--json` 可被 Python `json.loads(stdout)` 稳定解析）。

2. `back-render build <runDir或payload文件>`（离线静态导出——供主人存档或**直接发给别人**使用）：
   - 选项：
     - `--out <dir>`（可选，默认 `<runDir>-offline/`；其含义是**离线站点目录本身**的精确路径）。
     - `--open`（生成后用默认浏览器打开 `index.html`；不传 `--open` 时 `build` 默认不弹窗，只写文件并在终端输出 `index.html` 路径）。
     - 离线分享载体说明 [已确认]：离线报告统一以**离线目录**形式产出，主人发送时自行压缩成 zip 发给别人（全量数据 zip 约十几 MB，对方解压双击 `index.html` 即看）；**不提供、不实现 `--single-file` 单文件 HTML 选项**（保持简洁，主人明确拍板 zip 即可）。
     - 控制导出范围的选项（默认值面向「发给别人随便点」）：`--positions-only`（极简小包，只导持仓与成交个股，用于自己快速存个轻量包）、`--max-offline-stocks <N>`（默认 **1500**，防御极端全市场策略导出几千只候选股把包撑到几百 MB；超过上限时优先保留全部持仓/成交个股，再按候选出现频率从高到低补足至 N 只，并在终端与 manifest `notes` 中明确记录截断了多少只低频候选股）。
   - `build --out` 与 `--positions-only` 等目录覆盖保护同 run 目录安全红线：目标目录不存在，或存在 `index.html` 且文件内容含 `<meta name="back-render-site" content="1">` 才允许原子替换；否则拒绝覆盖非本工具目录。
   - 离线目录生成物：`index.html`（自包含前端壳：内联 IIFE JS 与 CSS，含 `<meta name="back-render-site" content="1">` 与 `window.__BACK_RENDER_MODE__ = 'static'`，无任何外部 JS/CSS 文件或 CDN 引用）、`data/meta.js`（含 `klineIndex`）、`data/daily_<fileKey>.js`、`data/positions_<fileKey>.js`（统一都生成保证静态路径可预测，空则写空数组）、`data/candidates_<fileKey>.js`、`data/events_<fileKey>.js`、`data/trades_<fileKey>.js`、`data/market_<fileKey>.js`（每方案一份，`window.__BR_DATA__["market:" + planId]`）、`data/kline_dates.js`（全局交易日历数组 `window.__BR_KLINE_DATES__`，只存一份）、`data/kline/<kind>_<code>.js`（导出集合内每只标的对应一个紧凑 K 线文件，写 `window.__BR_KLINES__["<kind>_<code>"]`）。所有 `data/*.js` 都是自包含自初始化的普通脚本：写 `__BR_DATA__` 前先执行 `window.__BR_DATA__ = window.__BR_DATA__ || {};`，写 `__BR_KLINES__` 前先执行 `window.__BR_KLINES__ = window.__BR_KLINES__ || {};`，JSON 文本中的 `<` 一律转义为 `\u003c`。
   - **离线 K 线导出标的集合（默认全量可点，保证收件人随便点都有图）** [我的决定，已按真实数据测算]：
     - 个股集合 `stockCodes` = 所有方案 `positions` ∪ `trades` ∪ `candidates` 中出现的 `type='stock'` 代码并集（默认就含候选池个股，收件人点候选股也能看 K 线），受 `--max-offline-stocks`（默认 1500）防御上限保护；`--positions-only` 时退化为仅 `positions` ∪ `trades`；`--include-codes` 可额外指定补充代码。
     - 板块集合 `boardCodes` = `sectorScores.codes`（若有，行业板块通常全量 90 个）∪ 所有方案 `positions`/`trades`/`candidates`/`events` 中出现的板块代码；`--positions-only` 时仅取 `positions`/`trades` 涉及的板块。
     - 指数集合 `indexCodes` = 固定包含沪深300（`sh.000300`）与上证指数（`sh.000001`），保证收件人点市场环境条指数 chip 一定能打开指数 K 线弹窗（若 `benchmarks` 或其他地方用到额外指数也一并加入）。
     - **统一的 K 线日期范围**（不再按每只标的单独裁剪首尾，保证收件人随便点哪只、往左往右拖视野一致）：起日 = `runStartDate - 320 个日历日`（预热 MA60/MACD），止日 = `dataEndDate`（硬截断盲测红线）。与数据库实际交易日取交集。
     - **真实体积实测基准（写入设计作为回归参照）**：在当前真实回测的 **571 只持仓/成交个股 + 全部 90 个行业板块、2335 个交易日**规模下，采用下方紧凑格式未压缩总量约 **49.6 MB**（平均每标的 K 线 `.js` 约 65KB），`zlib`（等价 zip deflate）压缩后约 **18 MB**——适合压缩成 zip 发给他人。注意对比：若离线用每根 K 线带字段名的 `KBar` 对象存，仅这 571 只个股未压缩就要 104.8MB（所以**离线 K 线文件必须用紧凑格式，禁止直接落盘 KBar 对象数组**）。
   - **离线 K 线紧凑存储格式与还原（只影响离线 `.js` 文件，进入组件前还原成 `KBar[]`）**：
     - `data/kline_dates.js` 写入 `window.__BR_KLINE_DATES__ = ["2014-06-03", ...];`（全局共享交易日轴，仅一份）。
     - 每标的 `data/kline/<kind>_<code>.js` 写入：
       `window.__BR_KLINES__ = window.__BR_KLINES__ || {}; window.__BR_KLINES__["stock_600000"] = { kind:"stock", code:"600000", name:"浦发银行", rows: [[open, high, low, close, volume, amount, preclose], null, ...] };`
       其中 `rows` 与全局 `__BR_KLINE_DATES__` **严格等长且索引一一对应**：当日该标的停牌/无数据/未上市时该位置为 `null`；非空行固定为 **7 元组 `[open, high, low, close, volume, amount, preclose]`**（顺序唯一写死，供 VOL 副图与精确 `preclose` 涨跌幅/复权链使用；不存复权双份或预计算指标，全部由前端与在线模式共用的纯函数按需计算，保证离线表现与在线完全一致）。
     - `StaticDataProvider.loadKline(kind, code)` 加载后负责把 `rows` 按 `__BR_KLINE_DATES__` 映射还原为标准 `KBar[]`（跳过 `null` 行）再交给 `buildKlinePayload`/组件，**UI 组件、指标库、复权模块在在线与离线两种模式下接收到的数据结构完全相同**。
   - **离线 K 线索引清单 `klineIndex`（兜底防 404）**：`data/meta.js` 中写入 `window.__BR_META__.klineIndex`（或统一挂在 `meta.klineIndex`：`Record<"<kind>:<code>", { name: string, startDate: string, endDate: string, file: string }>`，其中 `file` 为相对离线根目录路径 `"data/kline/<kind>_<code>.js"`）。
     `StaticDataProvider.loadKline` 先查 `meta.klineIndex`：正常全量导出下持仓/候选/板块/指数都在清单内直接 `<script src>` 懒加载；若极少数情况下 key 不在清单（例如 `--positions-only` 包中点了未持仓候选股），**立即返回结构化空态结果，绝不插入 `<script>` 标签、绝不发网络请求**，前端显示「本离线包未包含该标的行情（可用完整离线模式导出包含候选池的版本）」，保证零 `ERR_FILE_NOT_FOUND`。
   - 离线非 K 线数据加载方式（**关键防坑**）：`file://` 协议下浏览器禁止 `fetch()` 本地文件（CORS）。所有数据文件写成自初始化 JS 赋值语句，按需通过动态插入普通 `<script src>`（无 `type=module`）懒加载，且按 URL 缓存加载 Promise 防重复插入：`loadPlanData(kind, planId)` 先从 `manifest.plans` 找到 `planId` 对应的 `fileKey`（找不到返回 `[]` 不发请求），若 `window.__BR_DATA__['kind:fileKey']` 未定义则插入 `./data/<kind>_<fileKey>.js`；`loadMarket(planId)` 同理插入 `./data/market_<fileKey>.js`；`loadKline` 先查 `klineIndex['kind:code']`，有才插入 `./` + `entry.file`（脚本 `onerror` 时返回 `{missing:true, reason}` 友好空态而不抛未捕获异常）。`data/meta.js` 与 `data/kline_dates.js` 在 `index.html` `<head>` 直接普通 `<script src>` 同步引入（位于内联 IIFE bundle 之前）。
   - 前端统一 `DataProvider` 接口：`RemoteDataProvider`（`fetch('/api/...')`）与 `StaticDataProvider`（离线目录模式下先查 `klineIndex` 再按需 `<script>` 懒加载，并把紧凑 `rows` 还原为 `KBar[]`），UI 组件完全无感。

3. `back-render serve`：前台启动服务（开发/调试用），选项 `--port <port>`（默认读配置或 `18765`）、`--host`（默认 `127.0.0.1`，不对外暴露局域网）。内部隐藏参数 `--daemon-child` 表示由 `open` 拉起的后台子进程（`stdio` 重定向到 `~/.cache/back-render/server.log`）。

4. `back-render stop`：读取 `~/.cache/back-render/server.json`（`{ pid, port, token }`），调用 `POST http://127.0.0.1:<port>/api/shutdown`（Header 携带 `x-br-token: <token>`）优雅关闭；无响应时回退 `process.kill(pid)`（先校验进程命令行包含 `back-render` 或 `dist/cli.mjs`，防误杀 PID 复用的其他进程），删除 `server.json`。

5. `back-render runs`：列出所有可发现的 run（合并扫描默认 `runsDir` 下的合法 run 目录与注册表 `cacheDir/runs-index.json` 中登记的外部 run，按最近打开/修改时间排序，输出 `runId, title, runDir, plan数, 日期范围, dataEndDate`）；`back-render open <runId>`（或 `back-render open-run <runId>`）：当位置参数不是存在的文件/目录路径而是 runId 时，按注册表/默认目录找到该 run 并直接打开（无需重新规范化）。

#### 5.3.1 外部 run 注册表 `runs-index.json` 与服务发现规则 [我的决定]
- 注册表路径：`cacheDir/runs-index.json`（默认 `~/.cache/back-render/runs-index.json`），内容 `{ [runId]: { runDir: string, title: string, lastOpenedAt: string } }`。
- 写入时机：每次 `back-render open`（包括 `--out` 写到任意自定义目录的 run）完成后，都将 `{ runId, runDir: 绝对路径, title, lastOpenedAt }` 原子写入该注册表（先读合并再写临时文件 rename），并向常驻服务发送 `POST /api/runs/refresh`（带 token，服务不在跑时若本次 `--no-open` 则跳过）。
- 服务解析 `runId` 顺序：① 默认 `runsDir/<runId>/manifest.json` 存在且合法 → 用它；② 否则查 `runs-index.json[runId]` 且磁盘上该 `runDir/manifest.json` 存在且 `generator === 'back-render'` → 用它；③ 都没有 → 返回 404 `{ error: '未找到回测记录 ...' }`。同 `runId` 重复注册时更新 `runs-index.json` 指向最新一次 `open` 的 `runDir`（默认目录优先规则仍适用，避免注册表失效时找不到默认目录的 run）。
- 路径安全白名单：服务端所有读取 `daily/positions/trades/klines` 等文件的操作，只允许读取由上述解析器解析出的 `runDir` 下的固定白名单相对文件名（用 `path.resolve` + 校验结果以 `path.resolve(runDir) + path.sep` 为前缀）。`planId` 映射文件名规则：若 `planId` 只含字母数字下划线与连字符（`/^[A-Za-z0-9_-]+$/`），直接作为文件键；否则生成安全 `fileKey`（如 `plan1`、冲突加序号），各数据文件命名为 `<fileKey>.json`，`PlanMeta` 带 `fileKey` 字段记录映射，`plan.id` 保留业务原名。

### 5.4 本地服务与「回测完自动打开」的进程模型（核心约束：Python 不阻塞、不堆积）
1. `back-render open --stdin-json ...` 本地服务分支默认行为（即未传 `--no-open` 且未传 `--offline`；`--offline` 不带 `--no-open` 时只构建离线站点并直接用系统浏览器打开 `file://` 的 `index.html`，不拉起后台服务）：
   - 规范化并写入 `runDir`（毫秒级完成；不在这里做全市场宽度全段聚合）。
   - 探测常驻服务：读 `~/.cache/back-render/server.json` → `GET http://127.0.0.1:<port>/api/health`（超时 500ms）且返回 `{ ok: true, app: 'back-render' }` → 视为健康；同时校验返回的 token 一致（读取本地文件得到的 token 放进请求头验证，防止撞上别的程序占用了 18765 端口）。
   - 若服务不健康：
     - 若 `server.json` 中 PID 存活但 `/api/health` 不通，先用上述校验 kill 清理 stale 状态。
     - 用 `spawn(process.execPath, [cliEntryPath, 'serve', '--daemon-child', '--port', String(port)], { detached: true, stdio: ['ignore', logFd, logFd] })` 并 `child.unref()` 启动后台服务（日志写到 `~/.cache/back-render/server.log`）。`detached: true` + `unref()` 保证父 CLI 进程退出后服务继续存活，同时**不会让 Python 的 `subprocess.run` 卡住等待 stdout 管道关闭**（`stdio` 全部重定向到文件或 `'ignore'`，绝不继承管道 fd——这是 `subprocess.run` 卡死的经典根因！务必写进验收测试）。
     - 轮询 `/api/health`（每 100ms 一次，最多等 5 秒）；服务启动时把 `{ pid, port, token, startedAt }` 原子写入 `server.json`（先写临时文件再 rename）。若首选端口 18765 被非本应用占用，自动在 `18765..18785` 中选第一个空闲端口并写入 `server.json`（所有打开 URL 均以 `server.json` 实际端口为准）。
   - 通过 `runs-index.json` 注册表 + `POST /api/runs/refresh`（带 token）确保本次 `runDir`（无论是否在默认 `runsDir` 下）立即可被服务解析到，保证浏览器打开 URL 后不 404。
   - 触发系统打开浏览器：macOS 用 `spawn('open', [url])`（同样 `detached`/不阻塞、`stdio:'ignore'`；非 macOS 用 `xdg-open` / `cmd /c start`，或跨平台小工具 `open` npm 包，选轻量跨平台 `open` 包或三平台 switch 均可，标记为实现细节）。
     URL 形如：`http://127.0.0.1:<port>/?run=<runId>`（token 通过 HttpOnly cookie 在首次带 `?key=<token>` 访问时种下或查询参数携带均可——由于只监听 `127.0.0.1` 且后端校验请求来源 `Sec-Fetch-Site`/`Origin` 为本服务即可，token 机制保持简单：`server.json` 保存 token，首次打开 URL 带 `?key=<token>` 后服务端 `Set-Cookie` 记住，后续 API 校验 cookie 或 loopback 来源；简单起见可只监听 `127.0.0.1` + 校验 `Host` 头为 `127.0.0.1:<port>` 防 DNS rebinding，`token` 用于 `/api/shutdown` 等写操作）。
   - **CLI 退出**：完成上述步骤后 CLI 进程正常 `exit(0)`，总耗时目标 **< 1.5 秒**（冷启动服务）/ **< 0.5 秒**（服务已存在）。
2. Python 侧调用片段（零第三方依赖，文档与示例照抄即可）：
   ```python
   import json, math, os, shlex, subprocess

   def _clean(o):
       if isinstance(o, dict):
           return {k: _clean(v) for k, v in o.items()}
       if isinstance(o, (list, tuple)):
           return [_clean(x) for x in o]
       if hasattr(o, "columns") and hasattr(o, "to_dict"):  # pandas DataFrame（有 columns）
           return _clean(o.to_dict("records"))
       if hasattr(o, "tolist") and hasattr(o, "index") and not hasattr(o, "columns"):
           return _clean(o.tolist())  # pandas Series：优先转原生 list（即使它也有 to_dict）
       if hasattr(o, "tolist"):  # numpy ndarray
           return _clean(o.tolist())
       if hasattr(o, "item"):  # numpy 标量（递归确保 numpy NaN -> Python None）
           try: return _clean(o.item())
           except Exception: pass
       if hasattr(o, "strftime"):  # pandas Timestamp / datetime
           return o.strftime("%Y-%m-%d")
       if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
           return None
       if hasattr(o, "to_dict"):
           return _clean(o.to_dict())
       return o

   def open_backtest_replay(payload: dict, open_browser: bool = True,
                            data_end_date: str | None = None, run_id: str | None = None,
                            data_sources: dict | None = None, extra_args: list | None = None,
                            timeout_s: float = 120) -> dict:
       payload = _clean(payload)
       if data_end_date: payload["dataEndDate"] = data_end_date
       if data_sources:
           merged = dict(payload.get("dataSources") or {}); merged.update(data_sources)
           payload["dataSources"] = merged
       cmd = shlex.split(os.environ.get("BACK_RENDER_BIN", "back-render")) + ["open", "--stdin-json", "--json"]
       if not open_browser: cmd.append("--no-open")
       if run_id: cmd += ["--run-id", run_id]
       if extra_args: cmd += list(extra_args)
       p = subprocess.run(cmd, input=json.dumps(payload, ensure_ascii=False, allow_nan=False),
                          text=True, capture_output=True, timeout=timeout_s)
       if p.returncode != 0:
           raise RuntimeError(f"back-render failed (code={p.returncode}): {p.stderr}")
       return json.loads(p.stdout)  # 返回完整 CLI JSON（含 url 与 runDir）
   ```
   - 若用户环境 PATH 里找不到 `back-render`，支持环境变量 `BACK_RENDER_BIN`（完整路径如 `node /Users/admin/WorkSpace/back_render/bin/back-render.mjs`，此时命令列表前缀用 `shlex.split` 展开）覆盖可执行文件路径——写进 Python helper 与 README。

---

## 6. 数据源驱动、缓存与离线 K 线切片

### 6.1 角色与配置优先级
`Role` 三种：
- `stocks`：个股不复权 K 线（`open/high/low/close/volume/amount/turn/preclose`）+ 全市场/主板成交额与涨跌家数。可用类型：`baostock-sqlite`、`duckdb`。
- `indices`：指数 K 线（上证指数 `sh.000001`、沪深300 `sh.000300` 等）。可用类型：`baostock-sqlite`。
- `boards`：板块 K 线（行业/概念板块代码 `881101` 等）。可用类型：`ths-sqlite`。

`SourceSpec`：`{ type: string, path: string }`。
解析优先级（每个角色独立解析）：
1. CLI `--data-source` / `--data-sources-file` / API 请求级指定覆盖。
2. 策略 payload / manifest 中的 `dataSources[role]`。
3. 全局配置文件 `~/.config/back-render/config.json` 中的 `dataSources[role]`。
4. 内置默认：
   - `stocks` & `indices`：`{ type: 'baostock-sqlite', path: '/Users/admin/WorkSpace/baostock_data/data/baostock.db' }`
   - `boards`：`{ type: 'ths-sqlite', path: '/Users/admin/WorkSpace/ths_data/同花顺K线数据.db' }`
   若默认文件在磁盘上不存在，报中文错误提示到配置文件修改 `dataSources`，**不要静默乱找其他库**。
- 配置文件 `~/.config/back-render/config.json` 还提供 `serverPort`（默认 18765）、`runsDir`（默认 `~/.back-render/runs`）、`cacheDir`（默认 `~/.cache/back-render`）等可选项。

### 6.2 驱动接口与 SQL 口径
```ts
interface StocksDriver {
  type: string;
  sourceKey: string;
  getStockKline(code6: string, start: string, end: string, dataEndDate: string): Promise<KBar[]>;
  getMarketDailyRange(start: string, end: string, dataEndDate: string): Promise<MarketDailyRow[]>; // 供 worker 分块调用
  getMarketDailyOne(date: string, dataEndDate: string): Promise<MarketDailyRow | null>;
  isFastFullRange(): boolean; // duckdb 为 true，baostock-sqlite 为 false
}
// IndicesDriver.getIndexKline 与 BoardsDriver.getBoardKline 同样返回 Promise（前者 Promise<KBar[]>，后者 Promise<{name:string,bars:KBar[]}|null>）；
// BoardsDriver.lookupBoardMeta 同步返回 {code,name}|null；所有驱动 closeAll(): void（DuckDB 用 closeSync）。
// 统一返回 Promise 的原因：官方 @duckdb/node-api 的 DuckDBInstance.create / connect / conn.run / getRowObjects 全部为 async（已在 1.5.4-r.1 类型声明与真库实测确认），baostock/THS 虽用同步 DatabaseSync 也统一包成 async 返回 Promise。
```
所有 SQL 无条件限制 `date <= min(end, dataEndDate)`（`CAST(? AS DATE)` 绑定日期字符串），并在返回前再次过滤任何 `date > dataEndDate` 的行。所有 SQL 参数绑定（已实测 `await conn.run(sql, [p1, p2])` 数组绑定可用），禁止拼接代码或日期进 SQL。
- **Baostock `getStockKline`**：
  ```sql
  SELECT date, open, high, low, close, preclose, volume, amount, turn
  FROM stock_kline_d INDEXED BY sqlite_autoindex_stock_kline_d_1
  WHERE code = ? AND adjustflag = 3 AND date >= ? AND date <= ?
  ORDER BY date ASC
  ```
  其中 `code` 参数为 `('sh.' + code6)`（`code6` 以 6 开头）否则 `('sz.' + code6)`；`date <= min(end, dataEndDate)`。
- **Baostock 单日市场宽度 `getMarketDailyOne(date)`**（实测约 41ms）：
  ```sql
  SELECT
    SUM(amount) AS totalAmt,
    SUM(CASE WHEN substr(code, 4, 2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
    SUM(CASE WHEN close > preclose THEN 1 ELSE 0 END) AS upCnt,
    SUM(CASE WHEN close < preclose THEN 1 ELSE 0 END) AS downCnt,
    SUM(CASE WHEN close = preclose THEN 1 ELSE 0 END) AS flatCnt
  FROM stock_kline_d
  WHERE adjustflag = 3 AND date = ?
  ```
  注意在极端脏数据下 `preclose` 可能为 0 或 null，SQL 加 `preclose IS NOT NULL AND preclose > 0` 条件用于涨跌判断分支（如 `SUM(CASE WHEN preclose > 0 AND close > preclose THEN 1 ELSE 0 END)`）。`amount` 单位是**元**，前端显示时除以 `1e8` 转成「亿元」（保留整数或 1 位小数）。
- **Baostock `getMarketDailyRange(start, end)`（仅供后台 worker 分块调用）**：
  按小段日期区间（例如每次 **20 个交易日/约 1 个月**，避免 48 秒的大全表扫描一次性卡 CPU 与磁盘）执行与上面相同列的 `SUM` 聚合 + `GROUP BY date ORDER BY date`，`WHERE adjustflag = 3 AND date >= ? AND date <= ?`。每块之间 `setImmediate` 让出事件循环（若在 worker thread 中运行则天然不阻塞主服务）。
- **Baostock `getIndexKline(indexCode, start, end)`**：直接查 `index_kline_d WHERE code = ? AND date >= ? AND date <= ? ORDER BY date ASC`（无 `adjustflag`）。默认指数代码映射：上证指数 `sh.000001`、沪深300 `sh.000300`（内部 API 接受标准代码 `'sh.000001'` / `'000300'` 自动补 `sh.`/`sz.` 前缀）。当日涨跌幅优先用 `pct_chg / 100` 或 `(close - preclose)/preclose`。
- **THS `getBoardKline(boardCode)`**：先用 `标的维表` 查 `标的ID` 与 `名称`（带内存缓存 Map），再按 3.3 节 SQL 查 `日K线`（`"复权方式"='不复权'`、`"是否已收盘"=1`、`"时间" <= dataEndDate`）。
- **DuckDB 驱动连接与取数 API（已实测固定写法）**：动态 `await import('@duckdb/node-api')`；`inst = await DuckDBInstance.create(path, { access_mode: 'READ_ONLY' })`；`conn = await inst.connect()`；`res = await conn.run(sql, paramsArray)`；`rows = await res.getRowObjects()`（返回 `Record<string, unknown>[]`，`date` 用 SQL `CAST(date AS VARCHAR)` 已是字符串；`COUNT(*)` 等整数聚合返回 `bigint`，递归把 `bigint` 转 `Number`）。关闭用 `conn.closeSync()`、`inst.closeSync()`。
- **DuckDB `getStockKline`**（`stocks` 角色配 duckdb 时）：
  - 不复权查 `v_daily`（内层扫到 `dataEndDate` 算窗口保证区间首行也能取到前收，外层过滤日期区间）：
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
    参数数组 `[thscode, endCap, start, endCap]`，其中 `endCap = min(end, dataEndDate)`；`thscode` 由 `normalizeCode6` 后的 6 位代码转换（`6` 开头 → `'xxxxxx.SH'`，否则 `'xxxxxx.SZ'`）。实测 `'600000.SH'` 2023-12-25..29 每日 `preclose` 非空且与上一日 `close` 衔接正确。
  - **DuckDB 市场宽度 SQL（按日聚合与区间聚合共用同一 `pc` 表达式，保证同日完全一致）**：
    - 单日 `getMarketDailyOne(date, dataEndDate)`（若 `date > dataEndDate` 直接返回 `null`）：
      ```sql
      WITH px AS (
        SELECT v.thscode, v.date, v.close, v.amount,
               COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
        FROM v_daily v
        WHERE v.date <= CAST(? AS DATE)
      )
      SELECT CAST(date AS VARCHAR) AS date,
        SUM(amount) AS totalAmt,
        SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
        SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
        SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
        SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
      FROM px WHERE date = CAST(? AS DATE)
      GROUP BY date
      ```
      参数 `[date, date]`。实测 2023-06-01 约 160ms 返回 `totalAmt≈9.7626e11`、`mainAmt≈6.0951e11`、`upCnt=2563, downCnt=2284, flatCnt=195`（结果写入共享缓存后一天只算一次；与 baostock 同日 `up=2568/down=2215/flat=215` 接近，差异源于两库证券覆盖范围略不同，跨源缓存以 `sourceKey` 隔离互不串用）。
    - 区间 `getMarketDailyRange(start, end, dataEndDate)`（调用方按 ≤20 个交易日小块传入时同样毫秒级完成）：
      ```sql
      WITH prev_day AS (SELECT MAX(date) AS d FROM v_daily WHERE date < CAST(? AS DATE)),
      px AS (
        SELECT v.thscode, v.date, v.close, v.amount,
               COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
        FROM v_daily v
        WHERE v.date >= COALESCE((SELECT d FROM prev_day), DATE '1900-01-01') AND v.date <= CAST(? AS DATE)
      )
      SELECT CAST(date AS VARCHAR) AS date,
        SUM(amount) AS totalAmt,
        SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
        SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
        SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
        SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
      FROM px WHERE date >= CAST(? AS DATE) AND date <= CAST(? AS DATE)
      GROUP BY date ORDER BY date ASC
      ```
      参数 `[start, endCap, start, endCap]`（`endCap = min(end, dataEndDate)`；`prev_day` 多带一天前收缓冲使 `start` 当天也能算出正确涨跌平）。实测 2015–2023 全段 1726 天窗口聚合约 0.3 秒，且 `2023-06-01` 的 `upCnt/downCnt/flatCnt/totalAmt/mainAmt` 与单日查询完全一致。返回前过滤掉 `date` 为空的行并递归做 `bigint -> Number`。

### 6.3 市场环境共享缓存与后台预热（解决 baostock 全段聚合 48 秒问题）
- 缓存位置：在 `cacheDir` 下维护一个独立的轻量缓存 SQLite 库 `market_cache.sqlite`（用同一个 SQLite 库库打开，建表 `market_daily(source_key TEXT, date TEXT, total_amt REAL, main_amt REAL, up_cnt INTEGER, down_cnt INTEGER, flat_cnt INTEGER, PRIMARY KEY(source_key, date)) WITHOUT ROWID`），`source_key` 由 `stocks` 驱动 `type + path + 文件 size + mtimeMs` 哈希生成（源库更新后自动失效重建）。
- 读取逻辑（API `GET /api/runs/:runId/market`）：
  1. **沪深300 与上证指数**曲线与点位直接从 `indices` 角色读（毫秒级），立即返回。
  2. 全市场/主板成交额与涨跌家数：先查缓存表已有日期。若请求包含「单日 date」，缓存未命中则同步调用 `getMarketDailyOne(date)`（约 40ms）并写入缓存后返回——保证用户拖动到任何一天时当日市场条**立刻**有数字！
  3. 对于整段曲线数据（主时间轴「全市场成交额」副图、市场环境小走势图），返回当前已缓存的序列以及 `partial: true/false`。若该 run 的 `[startDate, dataEndDate]` 区间尚未全部缓存，向后台任务队列投递一次预热任务（同一 `source_key + range` 去重防并发重复算）。
- 后台预热任务：
  - 使用 `node:worker_threads` 在工作线程里独立只读打开源库（避免阻塞主服务 HTTP 事件循环），按 20 交易日分块计算未缓存日期并批量 `INSERT OR IGNORE` 写缓存表（worker 内直接写同一个缓存文件；主线程进程只在 worker 完成通知后清除自己的缓存读取内存 Map 并标记 `partial: false`）。
  - 若 `stocks` 驱动为 DuckDB：后台任务直接一次全段查完（约 20ms）写入缓存。
  - 前端主时间轴初始先用指数与已缓存市场数据渲染，`partial: true` 时前端延迟 1.5 秒自动重拉一次 `/market`（最多重拉若干次直到 `partial === false`），曲线平滑补齐，不弹错误。
  - 离线 `build` 模式下：离线页面必须完整显示市场曲线，因此 `build` 同步在导出前确保 `[startDate, dataEndDate]` 市场缓存完整（缓存已存在则秒过；首次冷构建可能需要几十秒，在终端打印进度提示「首次计算全市场成交额缓存，后续所有策略复用…」），并把各方案完整 `market` 对象写进 `data/market_<fileKey>.js`（键 `"market:" + planId`）。**离线模式的数据截止严格 `<= dataEndDate`**。

### 6.4 K 线查询与复权口径（API 与离线共用核心函数 `buildKlinePayload`）
- API：`GET /api/runs/:runId/kline?kind=stock|index|board&code=<code>&range=full|view`（v1 直接按 `full` 返回从预热起点到 `dataEndDate` 的整段日线数组——单标的 9 年约 2200 根 OHLC 对象 JSON 约 180KB，本地 loopback 返回 < 10ms，浏览器渲染当前可视 110 根很快；无需复杂的按可视窗口服务端切片，保留前端平移缩放自由）。
- **预热起点**：统一从 `addDays(manifest.startDate, -320)`（`manifest.startDate` 为写入 manifest 的全局回测起始日，`runStartDate - 320 个日历日`，约前 220 个交易日预热；纯函数用 UTC 加减日历日避免时区偏移）开始，保证期初 MA60、BOLL、MACD 就有完整数值（220 个交易日 > 60 日均线与 MACD 26+9 平滑收敛需求）。默认最早不早于数据库可得日期。
- **K 线覆盖优先级**：
  1. run 目录下存在 `klines/<kind>_<code>.json`（调用方自带）：直接使用它（已校验截断到 `<= dataEndDate`）。
  2. 否则按角色驱动去对应数据库查询。
  - `stock` 用 `stocks` 角色驱动；`index` 用 `indices` 角色驱动；`board` 用 `boards` 角色驱动。找不到某标的时返回 HTTP 404 / 清晰 JSON 错误，前端在 K 线区域显示「未找到 xxx 的行情数据（数据源：…）」空状态，而不是崩溃白屏。
- **前复权（qfq）与不复权（raw）**：
  - K 线组件提供 `[不复权] [前复权]` 切换（个股默认 `不复权` 与真实成交价一致，可切前复权看平滑走势；板块和指数禁用该切换或恒为原值）。工具栏文案写「不复权」/「前复权」（不写「未复权」）。
  - `qfq` 计算 [公式方向已用真实库数据验算修正]：利用不复权序列中的 `preclose` 与上一有效交易日 `close` 推导复权链——
    - `ratio[0] = 1`；对 `i >= 1`：`ratio[i] = ratio[i-1] * factorStep(i)`，其中当 `preclose[i] > 0` 且前一有效收盘 `prevValidClose > 0` 时 `factorStep(i) = preclose[i] / prevValidClose`，否则 `factorStep(i) = 1`（正常未除权日 `preclose[i] ≈ prevValidClose`，比值 ≈1；除息日 `preclose < prevClose`，`ratio` 变小）。
    - 设 `ratioLast` 为序列最后一个有效交易日的 `ratio`（不随停牌 null 行归零），**前复权因子为 `factorNorm[i] = ratioLast / ratio[i]`**（不是 `ratio[i]/ratioLast`——方向写反会导致除息后出现假暴跌）。
    - 数值验算例：前一日收盘 `10`、除息日 `preclose = 9`、除息日收盘 `9.5`。则 `ratio = [1, 0.9]`，`ratioLast = 0.9`，`factorNorm = [0.9/1, 0.9/0.9] = [0.9, 1.0]`。前复权收盘价变为 `[10*0.9, 9.5*1.0] = [9.0, 9.5]`，日收益率 `(9.5-9.0)/9.0 = +5.56%`，与交易所除息参考价口径 `(9.5 - preclose)/preclose` **完全一致**（且与 baostock `adjustflag=2` 实测 `sh.600000` 除息日 qfq/raw 比值随时间向最新日收敛到 1 的方向一致）。
    - 各字段换算：`qfqOHLC[i] = rawOHLC[i] * factorNorm[i]`，`qfqPreclose[i] = preclose[i] * factorNorm[i]`（代数恒等可证 `preclose[i]*factorNorm[i]` 恰等于前一有效 bar 的 `qfqClose`，因此前复权下日振幅 `(H-L)/preclose` 与不复权完全一致）（`close` 为 `null` 的停牌行各 OHLC 保持 `null` 不画蜡烛，但因子链沿 `prevValidClose` 连续）；展示用前复权成交量 `volume_qfq[i] = volume[i] / factorNorm[i]`（保持价格×量与成交额量级守恒），`amount` 保持原始成交额不变。
  - **买卖点/成本线同步换算**：处于 `qfq` 模式时，历史成交价与成本（`buyPrice`、`sellPrice`、`costPrice`）同样乘以对应交易日的 `factorNorm[i]` 后再画在图上。当某日 `abs(factorStep(i) - 1) > 0.005` 时指标栏金色提示「当日除权除息」。

---

## 7. 页面信息架构与交互规格（原型已确认项 + 明确默认值）

整体深色金融终端风格（沿用现有暗色视觉基因：`--bg: #0b1220`、`--panel: #131c2e`、`--border: #263350`、文字 `#e5ecf6`、次级 `#8fa1bd`；涨跌红涨 `#f04b5f` / 绿跌 `#16b876`；指标线色板经过色盲对比度校验：`#338ced`（蓝）、`#e76624`（橙）、`#00a888`（青）、`#d28e05`（黄））。桌面宽屏优先（最小可用宽度 1280px，1366×768 与 1920×1080 下布局不破版）。

### 7.1 顶部 Header 与弹层入口
- 常驻顶部信息：报告 `title`、`方案选择下拉`（antd `Select`，多方案时显示，切换时尽量保留当前回放日期与当前焦点标的/显隐配置）、口径徽标 `badges`（antd `Tag`，超过 5 个收进「更多」Popover/Tooltip）、按钮 `[收益总览]`、`[成交明细]`、`[数据与数据源]`（小弹层用 antd `Modal` 展示 `dataEndDate` 盲测截止徽标与各角色当前生效的数据源 type/path 摘要）。
- **`[收益总览]` 弹层**（antd `Modal`，宽度约 1000px，替代旧版铺满首屏的大表和长说明）：显示全部 `plans` 横向指标对比表（用 antd `Table` 基于各 `plan.metrics` 动态并集 label 作列、方案为行，或键值对比行；点击行切换到该方案并关闭弹层）、全局 `notes` 与各方案 `notes` 文本（React 纯文本节点渲染防 XSS）、当前方案全段净值与沪深300 大图（自绘折线图，规则同主时间轴基准）、分年度收益表（由 `daily` 计算，antd `Table`）。`plans` 有 `metrics` 才显示对比表，没有则只显示净值与年度收益。
- **`[成交明细]` 抽屉**（antd `Drawer` 右侧滑出，宽约 1080px）：
  - 表格用 antd `Table`，筛选栏用 antd `Input`（搜索代码/名称/板块）、`Select`（年份、卖出原因、盈亏方向）；行尾 `[看买点]`、`[看卖点]`（antd `Button` size="small"）：点击后关闭抽屉、跳到对应日期（`buyDate` 或 `sellDate`，若 `sellDate` 为 null 则「看卖点」按钮禁用并提示未平仓）并把 `focusStockCode` 设为该 `code`、`focusKind = 'stock'`（若当前显隐为「只看板块」则切为「只看个股」以保证用户能看到所点的股票 K 线——这是「看买点/卖点」明确意图下的例外切换；其他情况保留用户当前显隐模式）。
  - 无 `trades`（如纯权重轮动只有 `events`）时，抽屉展示「调仓记录」表（从 `events` 的 buy/sell 项或相邻持仓快照差异生成的日期、买入标的、卖出标的摘要列表），同样支持点击跳回放日，不报错。
  - 键盘协调：Modal/Drawer 打开期间严格遵循 4.1 节键盘挂起规则，`Esc` 只关闭弹窗/抽屉本身，不退出底层 K 线聚焦态，也不触发主时间轴快捷键。

### 7.2 回测主时间轴（[已确认]）
- 布局位置：页面顶部（Header 下方），作为整个回放的控制主轴；下方紧接「当时的具体情况」。
- 控制与状态：
  - 展开态：完整面板，含工具条（日期大字号显示、`◀ 前一天`、`▶ 播放/⏸ 暂停`、`后一天 ▶`、`⏮ 上一调仓`、`下一调仓 ⏭`、跳年份/跳日期输入与按钮、速度下拉（慢/中/快，如 400ms/150ms/40ms 每步）、区间快捷按钮（全段、近 1/3 段、近 1/9 段、定位当前游标附近）、副图选择（`仓位比例` / `回撤` / `全市场成交额`）、`[✓] 遮罩游标之后的未来走势` 复选框、`[收起时间轴 ▲]` 按钮）。
  - 主图：策略账户净值（`equity / initCash` 或首日起归一，明确标在图例为「策略净值」）与 **沪深300 归一净值基准**（自动对齐同一交易日日期轴，用 `indices` 的沪深300 收盘序列按日对齐，首日=1），以及 `manifest.benchmarks` 额外基准曲线。画出可见范围内的买入/卖出三角标记（来自 `trades` 的 `buyDate`/`sellDate` 或 `events` 的 buy/sell，抽稀防止密集成片重叠）。
  - 副图窄条（与主图严格共享左右边距、同一游标竖线像素对齐）：
    - `仓位比例`：0–100% 阶梯面积图（来自 `daily.posRatio`）；
    - `回撤`：水下回撤面积图（前端由 `equity` 历史峰值算）；
    - `全市场成交额`：按日柱状图（来自 `/market` 缓存数据，数据还在后台补齐时先画已缓存部分，不报错）。
  - 底部时间缩放窗（brush）：迷你全览曲线 + 可拖左右手柄缩放区间、拖中间平移区间、点击空白处居中窗口。
  - **交互规则**：
    - **单击或按住拖动**主图/副图任意位置 → 游标跳到对应交易日 `dayIdx`，下方「当时的具体情况」全部实时联动。
    - 悬停（未按下）→ 十字参考线与浮层提示（显示该日日期、策略净值与累计收益、沪深300 净值、仓位、回撤），不跳转 `dayIdx`。
    - 播放中 → 游标按选定速度自动步进，超过当前时间缩放窗右端时自动平移缩放窗；到末尾自动停止。
    - 滚轮：**未聚焦**主时间轴时滚轮只滚网页；单击主图聚焦后，`Ctrl/Cmd + 滚轮`（或触控板捏合）缩放时间范围，普通滚轮横向分量平移窗口（`Esc` 或点外部退出聚焦）；底部 brush 手柄任何时刻都可直接拖。
  - **收起态 [已确认]**：收起整个时间轴面板，只留一条**吸顶（sticky top: 0）紧凑控制条**：日期大字、`◀` `播放` `▶`、上/下调仓、速度、一条**可点击/可拖动跳转的迷你净值曲线带**（含调仓刻度与当前游标白线）、当前净值/累计收益/仓位摘要、`吸顶` 开关复选框（取消勾选则收起后控制条随页面一起滚走，不吸顶）、`[展开时间轴 ▼]` 按钮。快捷键 `T` 切换展开/收起（输入框聚焦时不触发）。
- **未来遮罩 vs `dataEndDate` 硬上限 [已确认+安全底线]**：
  - 「遮罩游标之后的未来走势」只是视觉遮罩（游标之后曲线打暗色遮罩或隐藏、K 线只画到游标日）；
  - **无论是否勾选遮罩**，所有可见行情数据的最大日期都不超过 `manifest.dataEndDate`（服务端/静态数据生成阶段就已经硬截断，前端根本不持有 `dataEndDate` 之后的任何行情数据！）。

### 7.3 「当时的具体情况」上半区：市场环境 + 账户 KPI
- **市场环境横条**（深蓝冷色边框与普通卡片区分）：
  - 标签「当时市场」+ `沪深300`（收盘点位 + 当日涨跌幅红绿）+ `上证指数`（收盘点位 + 当日涨跌幅）+ `全市场成交额`（亿元 + 较昨日增减百分比）+ `主板成交额`（亿元）+ `涨/跌家数`（涨红跌绿）。
  - 若该日某指数停牌/无数据则显示 `--`。点击 `沪深300` 或 `上证指数` chip 可打开一个轻量弹层展示该指数的经典 K 线图（复用下方 K 线组件，`kind='index'`）。
- **账户与累计收益 KPI 带**（6 张紧凑 KPI 卡）：
  - 总权益（元）、累计收益（截至当日，%）、当日盈亏（%）、当前回撤（%，由截至当日历史峰值算）、当前仓位（%）、现金占比（%）。全段年化、全段最大回撤、方案 DSR 等全段指标放「收益总览」弹层，不与截至当日数字混淆。

### 7.4 左侧：自适应策略选择区 + 选股参考因子卡 + 当日事件 [已确认]
- 根据 `manifest.layers`（或自动推断结果）渲染三个层级的有无：
  1. **`sector=true && stock=true`（两层：板块 → 个股）**：
     - 卡片「板块选择」：优先从 `sectorScores` 计算当日打分 Top 5（显示名次、`板块名`、分数，处于持仓中的板块标 `配置` 标签）；无 `sectorScores` 时展示当前持仓板块 + `candidates` 中板块项（若有），都没有则展示持仓中的板块并提示「本策略未提供板块打分榜」。点击某板块：更新 `focusSectorCode`（右侧若显示板块 K 线则画该股所属新板块；联动个股列表高亮该板块个股，但不强制改变 `focusStockCode` 之外的其他状态——注意原型里点板块曾顺带切第一只股，为避免「只看个股时点板块结果个股图也跳了」的意外，**点板块只改 `focusSectorCode`，不再自动篡改 `focusStockCode`**；若用户想换个股再点个股行）。
     - 卡片「个股选择」：显示当日持仓个股列表（名称、所属板块、浮动盈亏%，`statusNote` 非空时以 tag 显示如「明日拟卖」「顺延」），点击某个股 → 设 `focusStockCode` 并同步 `focusSectorCode` 为该个股所属板块（`sectorCode`）。
  2. **`sector=false && stock=true`（无板块：直接选个股）**：
     - **绝不渲染「板块选择」卡片**。
     - 卡片「个股选择」：若提供了 `candidates` 则展示当日候选/打分排名列表（排名、名称、分数、`持` 标签），点击任意候选股（包括未持仓的）都能看它的 K 线；若未提供 `candidates` 则展示当前持仓个股列表 + 当日 `trades` 涉及个股。
     - 右侧 K 线区只显示个股 K 线，另提供默认关闭的按钮 `[+ 展开所属行业参考对照]`：展开后显示该股所属板块/行业指数的 K 线卡（明确标注 `[参考·非策略选择]`，数据用 `sectorCode` 走 `boards` 数据源查；若该股无 `sectorCode` 则禁用该按钮并说明未提供所属行业映射）。
  3. **`sector=true && stock=false`（纯板块轮动）**：
     - 左侧只显示「板块选择」卡（Top N 或持仓板块）与事件，没有「个股选择」卡；右侧只显示板块 K 线。
  4. **`sector=false && stock=false`（纯净值/仓位输入，无任何持仓、成交、候选或板块打分数据）** [我的决定]：
     - 左侧**不渲染**空的「板块选择」或「个股选择」卡；显示「数据说明」卡（提示「本报告仅提供净值/仓位数据，未提供持仓或成交明细，可拖动上方主时间轴查看各日市场环境与收益变化」）与「当日事件」卡（若 `events` 非空）。
     - 右侧显示一张标注「市场参考 · 沪深300（非持仓标的）」的沪深300 指数 K 线卡，便于对照大盘走势，不留白屏。若勾选了显隐逻辑此分支不受 `kViewMode` 影响。
- **焦点标的与选中板块的生命周期（切日期/播放不抢焦点）** [我的决定]：
  - 状态：`focusStockCode`（当前焦点个股）、`focusSectorCode`（当前焦点板块）、`focusKind`（当前焦点是 `stock` 还是 `board`，用于单显时的目标与因子卡对象）。
  - 初始默认值：在两层或个股模式下，`focusStockCode` 依次回退取「首日第一只持仓股 → 首日第一只候选股 → 第一笔交易的个股代码 → null」；`focusSectorCode` 取「首日板块打分 Top 1（若有 `sectorScores`）→ 第一持仓板块 → null」。默认 `focusKind`：有个股层则 `'stock'`（默认只看个股模式正好显示该股），纯板块模式则为 `'board'`。
  - 用户点选：点击左侧个股 → 设 `focusStockCode = code` 且 `focusKind = 'stock'`（并同步 `focusSectorCode` 为该股 `sectorCode`）；点击左侧板块 → 设 `focusSectorCode = code` 且（在当前显隐包含板块图时）`focusKind = 'board'`，但不修改右侧显隐模式（显隐仍由 7.5 节按钮决定；K 线卡片各自渲染各自绑定标的——注意：**两张 K 线图各自的绑定代码明确解耦为「个股 K 线卡始终画 `focusStockCode`，板块 K 线卡始终画 `focusSectorCode`」**，这样双图同屏时点个股不会误改板块图、点板块也不会把个股图切丢，两者各自更新对应的那张图！只有单显「只看个股」时展示 `focusStockCode` 卡、单显「只看板块」时展示 `focusSectorCode` 卡，清晰简单）。
  - 切日期或播放时：**`focusStockCode` 与 `focusSectorCode` 保持不变**——即使用户选中的股票在某天已经卖出、不在当日持仓里了，也**继续显示该股的 K 线**（方便观察「卖出后走势如何」），同时在左侧列表上方或个股图标题旁显示一个小提示标签「当日未持仓」（若当日仍在持仓则正常高亮列表行，不显示该标签）。`focusSectorCode` 同理保持，不随每日 Top1 变化自动跳榜。仅当用户主动点击其他标的、或从「成交明细 → 看买点/卖点」点击跳转时才改变对应焦点代码；切换方案 `planId` 时尽量保留原 `focusStockCode`（若该方案全期从未出现过该股仍可看其 K 线，无需清空，仅当用户想切回当前持仓时点击列表即可）。
- **「当时选股参考因子」卡片 [已确认]**：
  - 独立卡片，标题「当时选股参考因子」+ 当前焦点标的（`focusKind === 'board'` 或纯板块模式取 `focusSectorCode`，否则取 `focusStockCode`）的名称/代码。
  - 显示内容：先取当前回放日（经稀疏快照二分还原后）该标的持仓项的 `factors`，若当日不在持仓但存在当日候选快照且该标的在候选中，取候选 `CandidateItem.factors`；非空则展示该字典键值网格（按稳定键序排列，数值颜色只对正负涨跌幅类字段用红绿或统一文本色，避免误标）。若该标的当前没有自报 `factors` → 回退展示由该股/板块 K 线计算的通用参考指标值（20日动量、60日动量、RSI14、20日乖离率、换手率（若有）、量比（5日）、ATR%，板块额外显示板块排名（若可算）），并在卡片底部小字注明「未提供策略自报因子，当前为按行情计算的通用技术指标参考值」。
- **「当日事件」卡片**：显示 `events` 中 `date === 当前回放日` 的事件列表（带 `side` 色条、`msg`、可点击代码），无事件时显示「当日无交易/调仓事件」。如当日有持仓变动但 `events` 为空，可附一行自动生成提示（如「持仓发生变动」）。

### 7.5 右侧 K 线区：显隐控制、经典技术指标与副图管理 [已确认]

1. **显隐控制条（仅在 `sector && stock` 两层模式显示）**：
   - 三个切换按钮：`只看个股` / `只看板块` / `双图同屏`，**默认 `只看个股`**。
   - 当选择 `双图同屏` 时，旁边出现排列切换：`左右并排`（默认） / `上下排列`。
     - 左右并排：两列等宽网格，两张卡片各自按**真实 CSS 像素宽高**渲染（绝不通过固定 1000 宽 viewBox 整体缩放导致字变小；`viewBox` 宽度 = 实测 `clientWidth`，SVG 高度固定 CSS px）。
     - 上下排列：两卡片纵向排列占满右栏宽度。
   - 左侧列表点选只更新数据和当前选中标的，**不擅自改变用户的 `只看个股/只看板块/双图同屏` 选择**（唯一例外为 7.1 节「成交明细 → 看买点/卖点」显式点击个股意图，此时确保个股图可见）。
   - **各 K 线实例独立记忆**：`stock` 主图与 `sector` 副图的指标开关、参数、窗口根数与平移偏移、副图 Tab 列表、钉住集合，在隐藏再重新显示时全部保留（用按实例 key 存储的状态对象实现；用户偏好如显隐模式、主图指标勾选可用 `localStorage` 持久化，键名带命名空间 `backRender:prefs:v1`）。拖动日期或播放刷新数据时**不重建卡片工具栏 DOM**（只更新 SVG/Canvas 内部与数值文本，避免焦点丢失和闪烁）。

2. **主图叠加指标（直选 chip，不进弹层）**：
   - 三个经典开关：`MA`（均线族）、`EMA`、`BOLL`（布林带），可独立开关、可同时开（默认 `MA` 开）。
   - 每个 chip 右侧带 `⚙` 小按钮：点击弹出参数设置小弹窗（不改该指标的开关状态）：
     - `MA`：4 个周期输入（默认 5, 10, 20, 60），线条颜色依次使用 `#338ced`, `#e76624`, `#00a888`, `#d28e05`，线标签 `MA5/MA10/...` 动态跟参数变。
     - `EMA`：3 个周期输入（默认 12, 26, 50）。
     - `BOLL`：`N`（默认 20，整数 ≥2）与 `K`（默认 2，支持 0.5 步长浮点 ≥0.5）；标准差用样本标准差 `ddof=1`（与 `tech_indicators.py` 一致）；画上轨/中轨/下轨三条线 + 上下轨之间半透明填充多边形（填充画在蜡烛下方，线画在蜡烛上方清晰可读）。
   - **主图左上角图内图例（可交互）**：
     - 第一行：检视日期（十字线悬停日优先，否则回放日）+ 当日开/高/低/收 + 当日涨跌幅（按 `close/preclose` 或前复权链计算）。
     - 第二行：已开启主图指标的各条线图例 chip（颜色圆点 + `MA5 77.13` 这样的标签与当前检视 bar 数值）。**点击某条线的图例 chip 单独隐藏/显示这一条线**（隐藏时标签变灰并带 `(隐)` 标记，数值仍显示，方便用户一键找回 MA60）。
   - 主图还包含：
     - 蜡烛图（红涨绿跌，`qfq` 与 `raw` 切换按钮放在 K 线工具栏：未复权/前复权，仅个股可用）、
     - **买卖标记**：该标的在当前方案中的历史买点（红色向上三角 + `B`）与卖点（绿色向下三角 + `S`），位置在当日 K 线最低价下方/最高价上方（`qfq` 模式按当日 `factorNorm` 换算成交价高度），悬停点显示成交日期、成交价、股数、净盈亏与退出原因；只画 ≤ 当前可见遮罩范围的点（开启遮罩未来时不画游标之后的未来买卖点！——**关键防未来泄露细节**：开启「遮罩未来走势」时，未来日期的 B/S 买卖标记也必须隐藏！只在游标日期或之前的买卖点显示！写入规格！）。
     - 持仓区间背景色带（当前回放日持有的标的，从其 `buyDate` 画到当前游标日的淡蓝背景带；已平仓区间从历史 trades 画到卖出日，均截断于游标日或按遮罩开关控制）与当前持仓成本虚线（`costPrice`）。
     - 回放游标蓝色虚线竖线 + 十字线（悬停时灰虚线十字贯穿主图，右侧显示价格标签）。
   - 主图高度固定（默认 290px，舞台三档高度也不改变主图高度）。

3. **副图：Tab + 钉住对比 + 固定高度舞台 [已确认]**：
   - 副图 Tab 栏展示当前卡片已添加的全部副图指标 `subIds`（默认个股：`subIds = ['vol', 'macd']`，`viewSubs = ['macd']`；默认板块 K 线：`subIds = ['brank', 'vol', 'macd']`（板块排名不可得时去掉 `brank`），`viewSubs = ['brank']`（无 `brank` 时 `['macd']`））。
   - 副图显隐与钉住采用**单一 `viewSubs: string[]` 状态模型 [我的决定]**（用唯一的当前显示数组管理同屏组合，避免多套状态互相同步产生歧义）：
     - `viewSubs` 保存当前副图舞台正在显示的副图 id 数组，长度始终 `1..3`（仅在用户把全部副图删光时才允许为空并显示空舞台提示）。
     - **点击 Tab 文字**：设 `viewSubs = [id]`（单显该指标）。
     - **点击 Tab 小圆点（钉住开关）**：
       - 若 `id` 不在 `viewSubs`：把 `id` 追加到 `viewSubs`（若 `viewSubs` 已有 3 个，则移除最早加入的那个再追加，保证最多 3 个同屏）。典型效果：正在单看 `MACD`（`viewSubs=['macd']`）时点 `VOL` 的圆点 → `viewSubs=['macd','vol']`，立即变为 MACD+VOL 同屏对照。
       - 若 `id` 已在 `viewSubs` 且 `viewSubs.length > 1`：从 `viewSubs` 移除它。
       - 若 `id` 是 `viewSubs` 中仅剩的 1 个：保持不变（至少保留 1 格显示）。
     - 点击 Tab 上的 `×`：从 `subIds` 和 `viewSubs` 中同时移除该 id；若 `viewSubs` 因此变空而 `subIds` 非空，则补 `viewSubs = [subIds[0]]`。
     - Tab 高亮样式：当前 `viewSubs` 中包含的 Tab 均高亮，`viewSubs.length > 1` 时圆点显示实心 `●` 并用强调色描边。
   - `[+ 副图指标]` 按钮：打开居中的「添加副图技术指标」弹层：
     - 顶部搜索输入框（实时按指标名称/短名/说明模糊过滤，大小写不敏感）。
     - 分类 pills：`全部`、`量能与换手`、`摆动与强弱`、`波动与振幅`（板块 K 线额外有 `板块自身指标`）。
     - **只允许收录以下经典技术指标（严格白名单，无 ML 因子）**：
       - 量能与换手：`VOL 成交量`（柱 + 均量线，参数均量周期默认 5）、`AMOUNT 成交额`（柱，亿元）、`换手率 TURN`（柱 + 均线，参数均值周期默认 5）。
       - 摆动与强弱：`MACD`（DIF、DEA、柱，参数 12,26,9）、`KDJ`（K、D、J，参数 N=9）、`RSI`（单线，参数 N=14，30/70 虚线）、`WR 威廉指标`（参数 N=14，-20/-80 线）、`CCI 顺势指标`（参数 N=14，±100 线）、`BIAS 乖离率`（参数均线周期默认 20）。
       - 波动与振幅：`ATR 真实波幅`（参数 N=14）、`ATR% 波动率`（参数 N=14）、`日振幅 AMPLITUDE`（柱，`(H-L)/prevClose*100`）。
       - 板块自身指标（仅板块 K 线可见，需数据支持）：`板块打分`（曲线，需 `sectorScores` 或序列可推）、`板块排名`（倒置 Y 轴曲线，1 名在最上，15 名参考线，需 `sectorScores` 可算或策略提供）。
     - 点击指标库中某项：若未添加则加入该卡片 `subIds` 末尾并设 `viewSubs = [id]` 立即显示它；已添加的项再点则从 `subIds` 和 `viewSubs` 移除（按 7.5 节规则保证 `viewSubs` 非空或显示空舞台提示；弹层内实时更新「✓ 已添加 / + 添加」状态，弹层不自动关闭方便连续挑选）。按 `Esc`、点右上角 `✕` 或点遮罩空白关闭弹层。
   - **固定高度副图舞台**：
     - 舞台总高度三档可选（卡片右上角下拉：`紧凑 200px` / `标准 290px`（默认）/ `宽松 420px`）。
     - 当前显示的副图数 `n`（`1 ≤ n ≤ 3`）将舞台绘图区等分为 `n` 格（底部留 22px 公共日期轴，每格顶部预留 **22px 独立标题带**）。卡片总高度只取决于舞台档位，切换 1 格还是 3 格时卡片总高度不变！
     - 每格内容：
       - 顶部标题带（独立背景色 `#111c30`，曲线只在标题带下方绘图区绘制，绝不穿过文字）：
         - 左侧：指标名（含实际参数如 `MACD(12,26,9)`）+ 当前检视 bar 的各项数值（柱值标 `柱 xxx` 或带单位如 `68.0万手`，各线标 `DIF -1.52` 等，用对应线色；窄宽度放不下时按顺序截断尾部数值项，绝不与右侧按钮重叠）。
         - 右侧操作按钮：`单显`（设 `viewSubs = [id]`，只改当前显示集合）、`⚙参数`（打开参数弹窗）、`×`（从 `subIds` 和 `viewSubs` 移除该指标，若 `viewSubs` 因此变空而 `subIds` 非空则补 `subIds[0]`）。
       - 左侧独立 Y 轴刻度（上标大值、下标小值，中间可标中值；倒序排名轴上方标 1、下方标最大排名），**不做双 Y 轴叠加**；参考虚线（如 RSI 30/70、KDJ 20/80、MACD 0 轴等）画细虚线并在右侧小字标注参考线名。
       - 底部公共日期刻度（宽卡 7 个 `YYYY-MM-DD`，窄卡宽 <760px 时 4 个 `YYYY-MM`，首尾刻度向内对齐不裁切）。
       - 十字线：鼠标在主图或任意副图格移动时，主图与副图舞台都画同一交易日的竖直虚线，鼠标所在窗格额外画水平虚线与价格/指标值标签，左上角各窗格数值同步切到悬停那根 K 线（离开图表恢复显示回放日数值）。

4. **K 线聚焦与滚轮手势（铁律）[已确认]**：
   - 每张 K 线卡片有一个明确的「聚焦态」：单击 K 线主图或副图画布（非工具按钮）即聚焦该卡片——蓝色外发光边框 + 「● 已聚焦」徽标 + 手势提示文字；同时页面最多只有一张 K 线卡（或主时间轴）处于聚焦态，点另一张自动转移聚焦。
   - **未聚焦时**：鼠标在 K 线上任意移动只更新十字线与图例数值读数；**滚轮事件处理器第一行就判断未聚焦直接 `return`（绝不调用 `preventDefault`）**，浏览器正常滚动网页，K 线的根数窗口、横向偏移、纵向偏移完全不变。
   - **聚焦后**（在聚焦卡片的 SVG/Canvas 上监听 wheel，`{ passive: false }`）：
     - `ev.ctrlKey || ev.metaKey`（触控板双指捏合在 Chrome/Safari 映射为 `ctrlKey=true` 的 wheel，或用户按住 Ctrl/Cmd 滚轮）→ **放大缩小**：以鼠标水平位置对应的 K 线索引为锚点（缩放前后该索引在屏幕上的相对位置不变），可见根数 `span` 范围限制在 `[15, 600]`。缩放因子用连续比例 `exp(deltaY * 0.0022)` 并夹紧单次 `[0.7, 1.4]`。
     - 否则，横向滚动分量为主（`|deltaX| > |deltaY|`）或按住 `Shift` 滚垂直滚轮 → **横向平移时间窗口**：自然滚动方向（双指左滑 `deltaX>0` 内容向左移、看到更晚日期），累加小数部分后取整偏移 `shift`（普通鼠标无 `deltaX` 时用 `Shift+滚轮` 或按住左键左右拖）。
     - 否则（普通上下滚 `deltaY`）→ **K 线主图内部纵向平移**：只改变主图价格显示中心 `yPan`（范围 `[-3, 3]`，禁止无限漂走），**页面不滚动、K 线时间窗口与缩放根数不变、副图指标保持自适应缩放**。
     - 聚焦时按住鼠标左键拖动：左右拖 = 平移时间窗口（抓取方向），在主图上上下拖 = 纵向平移价格视野（拖动超过 2px 才判定为拖动，避免单击抖动）。
     - 辅助键盘（聚焦时）：`+`/`=` 放大、`-` 缩小、`0` 复位默认窗口（`span=110`，纵向偏移归零）；Esc 或点击该卡片外任意位置退出聚焦。
   - 工具栏常驻窗口按钮（所有状态可用，不要求聚焦）：`◀` 向左平移 15 根、`▶` 向右平移 15 根、`－` 缩小（窗口扩大 1.25×）、`＋` 放大（窗口缩小至 0.8×）、`复位视野`、`窗口 N 根` 计数显示。
   - 横向平移边界：默认（未手动平移 `shift=0`）窗口跟随回放游标——开启遮罩未来时右端就是游标日（游标在最右一根），关闭遮罩未来时游标在窗口约 72% 位置（右侧露出约 28% 后续走势，但绝不超出 `dataEndDate` 最后交易日）。手动平移后叠加 `shift` 偏移（以 bar 为单位），开启遮罩未来时 `iEnd` 最大也不允许超过 `state.dayIdx`（防从 K 线平移偷看未来！——**重要验收点**：遮罩未来开启时，向右平移 K 线窗口也不能把游标之后的 K 线拉进视野！只有关闭「遮罩未来走势」后才允许向右平移查看回测区间内的后续走势，且上限仍是 `dataEndDate`）。

---

## 8. 技术指标计算库规格（`src/indicators/`，前后端共用纯 TS 函数）

所有指标严格因果（第 `i` 个值只用 `<= i` 的数据），基于完整历史序列计算后切片显示（不能只对可视窗口内 110 根切片算 MA60/MACD，否则窗口前段数值因缺少历史 warmup 而失真！——**关键正确性要求，写入测试**）。

输入序列元素：`{ date, open, high, low, close, volume?, amount?, turn?, preclose? }`（qfq 模式下用 qfq OHLC 计算 MA/EMA/BOLL/MACD/KDJ/RSI/BIAS 等价格类指标，量能类指标用原始 volume/amount，与常见行情软件一致）。

- `SMA(arr, n)`：前 `n-1` 项为 `null`；若窗口内含 `null`（停牌缺失日）则该日 `null` 或跳过缺失对齐日期索引（前端传入对齐到该标的交易日序列的数组，停牌日 `open/high/low/close` 为 `null` 时 K 线留空档不画蜡烛，均线跳过 null 值连续延伸或断点均可，统一为「窗口内非 null 数达 n 才算均值，否则 null」并测试记录）。
- `EMA(arr, n)`：种子 `EMA_0 = arr[0]`（非 null 首值），递推 `EMA_i = a*close_i + (1-a)*EMA_{i-1}`，`a = 2/(n+1)`（与 `tech_indicators.py` 中 `ewm(span=n, adjust=False)` 一致）。
- `BOLL(n=20, k=2)`：中轨 = SMA20，样本标准差 `sqrt(Σ(c-mean)^2 / (n-1))`（`ddof=1`），上下轨 `mid ± k*sd`。
- `MACD(fast=12, slow=26, sig=9)`：`DIF = EMA(fast) - EMA(slow)`，`DEA = EMA(DIF, sig)`，柱 = `2*(DIF - DEA)`（国内行情软件口径；设计说明中注明 ML 因子表 `tech_indicators.py` 的 `macd_hist` 是不乘 2 的特征口径，图表按看盘软件标准画 ×2）。DIF 线色 `#338ced`、DEA 线色 `#e76624`，正柱红 `#f04b5f`、负柱绿 `#16b876`（柱围绕 0 轴上下有位置冗余编码）。
- `KDJ(n=9)`：9 日最高 `HHV`、最低 `LLV`，`RSV = HHV==LLV ? 50 : (C-LLV)/(HHV-LLV)*100`（前 8 日窗口不足 9 日时用可得窗口的最高最低），初值 `K_0 = RSV_0`（或 50，统一为 50 初值：`K_0=50, D_0=50` 之后按 `(2*prevK + RSV)/3` 与 `(2*prevD + K)/3` 递推），`J = 3K - 2D`。Y 域自适应可见 K/D/J 极值并覆盖 `[0,100]` 加少量边距。
- **Wilder 平滑统一语义（与 `tech_indicators.py` `_wilder_series` 实测源码完全对齐）**：`wilder(arr: (number|null)[], n)`：收集非 null 值，凑满第 `n` 个非 null 值时以这 `n` 个值的简单均值为 `prev` 并在该位置输出；种子位置之前的所有下标输出 `null`；此后每个位置若 `arr[i]` 非 null 则 `prev = (prev*(n-1)+arr[i])/n`，若为 `null` 则 `prev` 不变，**该位置输出 `prev`（延续前值，不是输出 `null`）**。
- `RSI(n=14)`：`diff[i] = close[i]-close[i-1]`（`i=0` 或任一 close 为 null 时 `diff[i]=null`），`gain[i] = diff[i]==null ? null : max(0, diff[i])`、`loss[i] = diff[i]==null ? null : max(0, -diff[i])`；`avgGain = wilder(gain, n)`、`avgLoss = wilder(loss, n)`；当 `avgGain[i] == null` 时 `RSI[i] = null`，当 `avgLoss[i] <= 1e-12` 时 `RSI[i] = 100`，否则 `RSI[i] = 100 - 100/(1 + avgGain[i]/avgLoss[i])`；固定 Y 域 `[0, 100]`，参考线 30/70。
- `WR(n=14)`：`-100*(HHV(H,n)-C)/(HHV-LLV)`，固定 Y 域 `[-105, 5]`，参考线 -20/-80。
- `CCI(n=14)`：`TP=(H+L+C)/3`，`MA = SMA(TP,n)`，`dev_j = TP_j==null || MA_j==null ? null : |TP_j - MA_j|`（即每日 `TP` 减**当日自身** `MA_j` 的绝对偏差，前 `n-1` 个位置为 `null`），`MD = SMA(dev, n)`（窗口内 14 个 `dev` 全为非 null 才有值，故**首个有效 CCI 出现在下标 `2n-2`，n=14 时为下标 26**）；`MD==null` 或 `MD==0` 时 `CCI=null`，否则 `CCI = (TP - MA)/(0.015*MD)`，参考线 ±100。此公式逐行对应 `tech_indicators.py` L171–174 的 `ma_tp = tp.rolling(14).mean(); md = (tp - ma_tp).abs().rolling(14).mean(); (tp - ma_tp)/(0.015*md)`（该文件注释虽写 talib，实际代码为逐日偏离滚动均值，这里以其真实代码口径为准并直接对拍）。
- `BIAS(n=20)`：`(C - SMA(C,n)) / SMA(C,n) * 100`，0 轴参考虚线。
- `ATR(n=14)`：TR 首行 `H-L`，之后 `max(H-L, |H-prevC|, |L-prevC|)`（若当日或前日 H/L/C 任一为 `null` 则该日 `TR=null`），Wilder 平滑（规则同上方 `wilder`：前 `n` 个非 null `TR` 均值种子，遇 `null` 延续前值），Y 域从 0 起。
- `ATR%(n=14)`：`ATR / C * 100`，Y 域从 0 起。
- `VOL / AMOUNT / 换手率 / 日振幅`：柱状图（VOL/AMOUNT 柱色随当日阴阳红绿，`换手率/日振幅` 蓝柱 `#338ced` 或红绿阴阳柱保持统一即可，VOL 加 MA5 均量线 `#d28e05`）。柱图 Y 轴一律从 0 开始。

单元测试要求：用一组固定的 30~120 根 OHLC 序列计算上述指标，把期望关键数值（第 n-1、n、最后一日值）写成断言快照（数值容差 `1e-4`），并与 Python `sector_rotation_research/tech_indicators.py` 中同口径函数（`wilder_rsi`、`wilder_atr`）对同一输入算出的结果交叉比对一次（开发验证脚本，不作为运行时依赖）。

---

## 9. 测试策略与验收标准（可验证目标）

### 9.1 单元测试（Vitest，全部离线可跑）
1. **规范化器**：
   - 脏输入清洗：`NaN`/`Infinity`/字符串 `'NaN'` → `null`；`'2023-01-05 00:00:00'` 与 `20230105` → `'2023-01-05'`；`code` 为 `1`、`'1'`、`'sz.000001'`、`'000001.SZ'` 均归一为 `'000001'`；乱序 `daily` 按日期排序；同日重复日期去重并给 warning。
   - 字段别名与类型推断：snake_case 输入（`buy_date`, `buy_fill_price`, `ind_code`, `pos_ratio` 等）自动映射为规范字段；无 `type` 列但代码为 `881140`/`885xxx` 的成交/持仓行自动推断为 `board` 并使 `layers.sector` 正确为 true；`costPrice` 默认取 `buyPrice` 而非含佣总成本。
   - 输入组织形式：`byPlan` 多方案字典、平铺带 `plan` 字段数组、`daily_snapshots` 内嵌 `positions/events/top_ind` 三种输入都拆分成正确的分方案文件；未传 `plans` 时 `manifest.plans` 包含所有数据中出现的全部 `planId`（不只 `'main'`）。
   - 持仓稀疏压缩与无损还原：连续 10 天持仓骨架不变但第 5 天 `statusNote` 变为「明日拟卖」或 `factors` 变化时，第 5 天必须生成新快照；任取日期二分还原出的持仓在**所有落盘保留字段（含 `statusNote`、`factors`、`costPrice`、`shares`、`weight`）上与原始每日输入完全一致**（属性测试/多随机样例断言；`close/pnlPct` 验证为前端现算不落盘）。`candidates` 的 `score/rank` 变化同样触发新快照。
   - `trades` 反推持仓：给定买卖区间，验证 `buyDate` 当天包含、`sellDate` 当天不包含；`sellDate: null` 到 `dataEndDate` 一直持有；纯板块 trades（含无 `type` 但代码 `881xxx`）同样适用。
   - `dataEndDate` 全量截断：默认等于 `max(daily.date)`；显式传更早日期（如 `2022-06-30`）时，`daily`、`positions`、`events`、`candidates`、`sectorScores`、`benchmarks` 中所有日期均 `<= '2022-06-30'`，`buyDate <= '2022-06-30'` 但 `sellDate` 在之后（或 `sellDate` 原本为 null 却带卖出字段）的交易被改为 `sellDate/sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 全为 `null` 且不含 `sell_amount` 等额外键；自带 `klines` 超期记录被剔除并产生 warning；显式 `dataEndDate` 早于起始日时清晰报错。
   - 目录与参数安全：`--out` 与 `--run-id` 同传报错；`--out` 指向一个已有的非 back-render 普通目录（含其他文件）时拒绝写入且原文件一个不少；合法的已有 run 目录重跑 `--run-id` 能原子替换成功；`--no-open` 与 `--offline` 同传时生成两类目录但不拉起服务也不打开浏览器；单位净值 CSV 未传 `--init-cash` 时默认 100 万本金且 `equity = nav * 1000000` 无循环错误。
2. **数据源驱动**：
   - 使用只读真实默认库（若路径存在）做冒烟测试：Baostock 查 `600000` 在 2015–2016 的 K 线首末日期正确且所有行 `date <= '2016-12-31'`；用错误索引陷阱验证 SQL 含 `INDEXED BY`；`600000` 查到的行数为 0 的股票代码安全处理；THS `881101` 能解析到 `行业指数_881101` 并返回 K 线；全市场单日查询返回 `totalAmt > mainAmt > 0` 且 `upCnt + downCnt + flatCnt > 0`。
   - DuckDB 驱动测试：若默认 DuckDB 文件存在，测试 READ_ONLY 打开、`thscode` 与 6 位代码互转、BigInt 转 Number、返回的 `date` 全是 `'YYYY-MM-DD'` 字符串且 `<= dataEndDate`，且个股 `preclose` 非空（`COALESCE(prev_close, LAG(close)...)`）与市场宽度 `upCnt/downCnt > 0`（防 `prev_close` 列全 NULL 假通过）、单日与区间同日数值完全一致；若文件不存在 `describe.skip`（不让无 DuckDB 的机器测试失败）。
   - 截断测试：对所有驱动请求 `end = '2026-12-31'` 但 `dataEndDate = '2023-12-31'`，断言返回数据最大日期 `<= '2023-12-31'`。
3. **指标库与前复权**：固定输入序列的期望值快照测试（容差 `1e-4`）；测试窗口滑动截断不改变已计算的全序列指标值（即先算全序列再 `slice(s,e)` 与直接计算全序列对应位置相等）。前复权单测：合成「收盘 10 → 除息 preclose 9 收 9.5」序列，断言 `factorNorm = [0.9, 1]`、`qfqClose = [9.0, 9.5]`、前复权日收益率 `+5.56%`（若写反会得到 -14.5%，必须能被抓出）；有 baostock 库时用真实 `sh.600000` 在 2023-07-21 除息日前后数据交叉验证 qfq 日收益率与 `(close - preclose)/preclose` 误差 `< 1e-4`。
4. **市场宽度缓存**：写入临时 SQLite 缓存 → 模拟重复请求同一日期只查源库一次（用计数 spy 验证）；源文件 mtime 变化后 `source_key` 改变触发重算。

### 9.2 端到端验收（Playwright 或 CDP 无头 Chrome 实测）
准备三个标准演示样例（`examples/` 下脚本可一键生成到临时目录，作为验收夹具）：
- **样例 1（两层策略）**：由 `mb_stock_backtest` 结构数据（或截取自 `backtest_results.pkl` 的一小段 2022–2023 真实快照另存 JSON，排除任何 2024+ 数据）导出的 run（含板块与个股、P1/P3 两方案、trades 含未平仓样本、events、sectorScores、自选 factors）。
- **样例 2（纯个股、无板块层）**：`nav.csv + trades.csv`（CSV 中股票代码故意存成无引号的 `000001` 或数字 `1` 形式测补零，含一笔未平仓交易）。
- **样例 3（纯板块轮动）**：`nav.csv`（仅净值与仓位列）+ 板块调仓 trades（`type='board'`，代码 `881101` 等），含 `sectorScores` 用于 TopN 榜单与排名副图。

E2E 必过断言：
1. **入口 A stdin 调用**：从 Python `subprocess.run` 调用 `open --stdin-json --json`（指定临时 `BACK_RENDER_HOME` 环境变量隔离测试的 runs/cache/server.json，保证测试不污染主人正式目录也不与正在运行的服务冲突！——设计中加入环境变量 `BACK_RENDER_HOME` 作为覆盖所有默认目录（runsDir、cacheDir、config 查找目录）的根目录开关，测试与多实例隔离都靠它），进程在 5 秒内正常退出（证明没有管道卡死），stdout 能被 `json.loads` 解析且含 `url`；访问该 `url` 页面正常渲染。加 `--no-open` 时**不**拉起服务、**不**调用浏览器 `open`。
2. **入口 B CSV 调用**：`back-render open --nav ... --trades ... --no-open --json` 生成标准目录，检查 `positions` 稀疏文件非空且 `000001` 代码前导零保留完整，`sellDate` 为空的交易正确推导出持有到最后的持仓。
3. **盲测硬防线 E2E**：对显式 `dataEndDate = '2022-12-30'`（早于数据本身末尾，验证策略数据也截断）及默认 `dataEndDate = '2023-12-31'` 两组样例，取消勾选「遮罩未来走势」：检查页面加载到的 `daily`、`positions`、`trades`、`sectorScores`、`events` 及所有 `/kline`、市场环境响应数据，日期/交易字段全部 `<= dataEndDate`（截断日之后的平仓价与平仓盈亏也确认不存在）；主时间轴游标拖到最后一天也不超过 `dataEndDate`；开启「遮罩未来走势」并点击回放后移后，K 线可视窗口最右一根日期 `<= 当前游标日期`（向右平移窗口也拉不出游标之后的 K 线），未来买卖点标记不渲染。
4. **主时间轴**：点击展开态主图 60% 位置 → 页面大日期与下方 KPI 日期同步变为对应交易日；点击收起 → 主面板隐藏、吸顶迷你曲线出现，点击迷你曲线 → 日期再次跳转；按 `T` 恢复展开；播放 3 步后游标前进 3 个交易日。
5. **K 线显隐与记忆**：默认 `只看个股` 只渲染 1 张 K 线卡；切 `只看板块` 只渲染板块卡；切 `双图同屏` 渲染 2 张且左右并排时两张图 SVG 的 `clientWidth` 与 `viewBox` 宽度一致（误差 < 2px）、字号属性仍为 `10.5`（不缩小）；在个股图开 BOLL 后切到只看板块再切回，BOLL 仍为开启状态；在只看个股时点左侧板块项，`kViewMode` 不变。
6. **聚焦滚轮手势（无头浏览器真实 `Input.dispatchMouseEvent` wheel 事件）**：窗口设小确保页面可纵向滚动——未聚焦时鼠标悬停 K 线发 `deltaY=120` wheel → `window.scrollY` 改变而 K 线 `span/yPan` 不变；单击聚焦后发 `deltaY` → 页面 `scrollY` 不变且 `yPan` 改变、`span` 不变；发 `deltaX` → `shift` 改变而 `yPan` 不变；发 `ctrlKey` wheel → `span` 改变；按 `Escape` 后再发 `deltaY` → 页面重新滚动。
7. **经典指标与因子分离**：主图开 BOLL 后出现通道填充 polygon，点 MA60 图例后 MA 线数减 1 再点恢复；钉住 `VOL` 后副图舞台显示 `VOL` 与 `MACD` 两格且副图舞台总高不变；打开指标库弹层搜索 `振幅` 能出现「日振幅」，弹层文本不包含 `因子`/`ma20_bias` 等字样；通过 `⚙参数` 把 MACD 改为 `6,13,5` 后副图标题变为 `MACD(6,13,5)`；左侧存在「当时选股参考因子」卡片且切换个股后数值更新。
8. **无板块、纯板块与纯净值模式**：样例 2 页面中不存在标题为「板块选择」的卡片，只有个股选择；展开「行业参考」才出现带 `参考` 标记的卡片；样例 3 页面存在板块选择、无个股选择，右侧只显示板块 K 线；新增仅 `--nav` 输入（无任何持仓/trades/candidates）的样例 4，断言页面显示沪深300 参考 K 线及数据说明提示、无空「板块选择/个股选择」卡片。
9. **离线 `file://` 直开与分享完整性**：运行 `back-render build <runDir> --out <tmpSite>`（默认完整导出）后，在**没有任何 HTTP 服务监听对应端口**的情况下，用无头 Chrome 直接打开 `file://<tmpSite>/index.html`——首屏正常渲染、点击主时间轴切换日期、点开个股切换 MACD/RSI/换手、**点开一只只在 `candidates` 里出现过但从未持仓的候选股也能成功看到它的 K 线**（默认含候选股）、点击市场环境沪深300 chip 能打开指数 K 线弹窗，控制台 0 error、无失败网络请求；对比同一份在线模式下该股 K 线与离线模式 K 线完全一致（紧凑还原与前端复权指标计算一致）。
   - 再验证 `back-render build <runDir> --positions-only --out <tmpLiteSite>`：点击一只未持仓候选股显示「本离线包未包含该标的行情」友好空态，且 Network **零 K 线请求、无 `ERR_FILE_NOT_FOUND`**。离线页面 `<head>` 与样式中无任何外部 CDN 链接（所有 JS/CSS 本地打包）。
10. **自动打开性能、多方案与弹窗快捷键隔离**：服务已运行时再次 `open` 耗时 < 1.5s（CI 冷机适当放宽至 < 3s）且 Python 调用方退出码为 0；多方案切换后指标与持仓正确切换；打开「成交明细」antd `Drawer` 或指标库 `Modal` 后按 `T`、方向键、`+`/`-`，断言回放日期与 K 线 span 均不改变，按一次 `Esc` 只关闭抽屉/弹窗且底层 `focus` 状态不混乱。
11. **焦点保持与因子卡当日性**：手动点选个股 A 后跳到有卖出事件的日期（A 已不在当日持仓），断言个股 K 线仍显示 A 并出现「当日未持仓」提示；若输入中个股在持仓不变的日子里 `statusNote`/`factors` 变化，回放播到对应日期时因子卡与状态标签显示当日最新值而非首次持仓日旧值。

### 9.3 非功能与工程质量要求
- 所有网络请求与文件路径错误给用户可读中文提示，不白屏；页面顶层保留 `window.onerror` 捕获展示到折叠错误角标方便调试。
- 后端 SQL 全部参数绑定（禁止字符串拼接日期/代码进 SQL）；服务只监听 `127.0.0.1`；文件读取严格限制在各 run 目录与允许的静态资源目录内（校验 `path.resolve` 前缀，防 `../` 路径穿越读取任意本地文件——安全底线）。
- 标准 run 目录与离线目录的替换严格按 5.3 节「目录覆盖安全红线 + 同级临时目录 rename 交换」执行（非 `back-render` 标记目录绝不覆盖删除，避免误删用户业务数据）。
- README（中文）包含：安装构建步骤、`pnpm link --global` 使用方法、方式 A（含完整可复制 Python helper）与方式 B 用法、数据源路径与 `dataSources` 配置示例（含 DuckDB 切换示例）、盲测 `dataEndDate` 说明、`BACK_RENDER_HOME` 环境变量说明、`stop`/`runs`/`build` 命令说明、常见问题（DuckDB 被同步占用、默认 SQLite 路径不存在如何改配置）。

---

## 10. 留给实现者自行决定的细节（不需主人回答）

- 内部 TypeScript 模块拆分文件名、React 状态管理选型（原生 `useReducer` + Context 或轻量 `zustand` 均可，避免引重型库）；样式在 antd `ConfigProvider` token 基础上用普通 CSS 文件 + CSS 变量补充（已明确不引 Tailwind）。
- `node:sqlite` vs `better-sqlite3`（倾向零原生依赖的 `node:sqlite` 并屏蔽 ExperimentalWarning，但若遇到兼容性障碍可换 `better-sqlite3`，同样须遵守本文档的 SQL、只读和截断约束）。
- 自绘 K 线用纯 SVG 字符串重绘（原型已验证 ~110–200 根时毫秒级顺滑）还是 Canvas + SVG 覆盖层（如果选 SVG 字符串重绘需确保播放时不卡顿，单图 < 8ms）；指标计算缓存（按序列引用+参数序列化做 key 缓存）。
- CSV 解析库选型（用成熟小包如 `csv-parse` 而非手写逗号 split，必须正确处理引号内逗号，例如中文原因描述含逗号）。
- 弹层动画、微调间距、图标字形（文本符号或内联 SVG 图标，不引外部图标字体 CDN）。

---

## 11. 建议的实施顺序概要（供后续 writing-plans 参考，非详细任务拆解）

1. 工程脚手架（package.json、tsconfig、tsup/Vite 构建、`bin/back-render.mjs` 骨架、`--help` 可用）。
2. 数据契约类型与规范化流水线（含单测，先把输入→标准目录跑通）+ 数据源驱动（baostock、ths、duckdb）与截断测试。
3. 市场宽度共享缓存与后台预热 + 本地 HTTP 服务 API + daemon 生命周期（`open`/`serve`/`stop`/`runs`、隔离 `BACK_RENDER_HOME`）。
4. 指标计算库与单测；自绘 K 线引擎（主图叠加、图例单线开关、副图 `viewSubs` 单状态模型、十字线、聚焦滚轮手势、买卖点与遮罩规则）。
5. 页面组装（antd `ConfigProvider` 暗色主题与 `Modal/Drawer/Table/Select/Segmented` 通用控件，Header/弹层、主时间轴展开收起、市场环境条与 KPI、自适应左侧选择与因子卡、显隐三态与布局、弹窗期间快捷键隔离）。
6. 离线 `build` 导出（`<script>` 懒加载 `StaticDataProvider`）与 `file://` E2E 验证。
7. 三种策略形态 examples 与全量 E2E 验收、性能与盲测硬防线复核、中文 README 完善。

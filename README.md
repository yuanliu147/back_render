# back-render：回测复盘可视化 CLI

`back-render` 是一个本地回测复盘回放工具：把你的策略净值、持仓、成交、候选股、调仓事件与板块打分规范化为**标准 run 目录**，再用浏览器回放每一天的持仓标的、当时选股因子、个股/板块 K 线、技术指标与市场环境。

- **零未来函数（盲测硬截止 `dataEndDate`）**：所有策略数据、交易派生字段与 K 线行情统一截断到 `dataEndDate`，前端不持有超期数据。
- **两种使用方式**：在线本地服务自动打开（适合回测完立刻复盘），或导出离线目录压成 **zip** 发给别人（对方解压双击 `index.html` 即可用，无需 Node/Python、无需联网）。
- **自绘 K 线 + React / antd v6 暗色主题**：主图叠加 MA/EMA/BOLL、17 项经典技术指标注册表、副图单显与最多 3 格钉住、主时间轴播放与 brush 缩放、选股参考因子卡独立展示。

---

## 目录

1. [简介与两种使用方式](#1-简介与两种使用方式)
2. [安装、构建与命令入口](#2-安装构建与命令入口)
3. [方式 A：Python 回测完自动打开](#3-方式-apython-回测完自动打开)
4. [方式 B：命令行读取 JSON / CSV](#4-方式-b命令行读取-json--csv)
5. [数据源配置](#5-数据源配置)
6. [盲测与遮罩说明](#6-盲测与遮罩说明)
7. [页面操作指南](#7-页面操作指南)
8. [离线分享（zip）](#8-离线分享zip)
9. [运维命令与 FAQ](#9-运维命令与-faq)
10. [附录：项目脚本与目录结构](#10-附录项目脚本与目录结构)

---

## 1. 简介与两种使用方式

| 对比项 | 在线本地服务（自动打开浏览器） | 离线目录（压缩 zip 分享） |
| --- | --- | --- |
| 典型触发方式 | Python `open_backtest_replay(...)`；CLI `back-render open ...` | CLI `back-render build ...` 或 `back-render open ... --offline` |
| 产物 | 标准 run 目录（默认在 `runsDir` 下）+ 本地 HTTP 服务 | **离线静态目录**（`index.html` + `data/*.js`） |
| 打开方式 | 自动用默认浏览器打开 `http://127.0.0.1:<port>/?run=<runId>`（可 `--no-browser` / `--no-open` 控制） | 本地双击 `<离线目录>/index.html`（`file://` 直开），或压缩成 zip 发给别人 |
| 运行依赖 | 本机装有 Node >= 22.12.0 与本工具构建产物；行情来自本地 SQLite / DuckDB | 对方**零依赖**：不需要 Node、Python，不需要联网，没有任何 CDN 外链 |
| 行情与指标加载 | K 线按需请求后端；市场宽度支持后台预热 | K 线按 `data/kline/*.js` 懒加载；市场宽度在导出时已同步预热写入 `data/market_*.js` |
| 后台进程 | 首次 `open` 自动拉起 detached 后台 daemon；`open` 命令完成后 CLI 立即退出 | 不启动任何 daemon |

两种使用方式的**前端是同一个自包含页面壳**：JS（IIFE 格式）与 CSS 全部内联在 `index.html` 中，不使用 `<script type="module">`，也不使用任何带 `crossorigin` 的外部 `<script src>`，因此在 `file://` 下不会被浏览器 CORS 策略拦截白屏。离线模式**只产出离线目录**，**不支持也不提供 `--single-file`**：分享时请把整个目录压缩成 **zip**，对方解压后双击其中的 `index.html`（必须保持 `index.html` 与 `data/` 同级）。

安全底线：HTTP 服务只监听 `127.0.0.1`（`--host` 传其它地址也会被强制改回 `127.0.0.1`）；敏感操作要求 `x-br-token` 校验；所有 SQL 参数绑定；静态文件与数据文件读取严格做目录前缀校验防 `../` 路径穿越；页面带 ErrorBoundary 与全局异常捕获，错误显示为中文提示与右下角「运行异常」折叠角标，避免白屏。

---

## 2. 安装、构建与命令入口

### 2.1 环境要求

- **Node**：`>= 22.12.0`（使用 Node 内置 `node:sqlite` 读取 SQLite，无需原生编译；本机实测 `v22.22.2`）。
- **pnpm**：`10.33.0`（或兼容的 pnpm 10）。
- **Python**（仅方式 A 的 Python helper 需要）：`>= 3.10`（函数签名使用了 `str | None` 联合类型语法；本机实测 `3.13`），**只用标准库**。

### 2.2 安装与构建

在项目根目录 `/Users/admin/WorkSpace/back_render` 下执行：

```bash
cd /Users/admin/WorkSpace/back_render
pnpm install
pnpm build
```

- `pnpm install`：若 pnpm 10 提示 `Ignored build scripts: esbuild` 属于常见提示，实测本项目的 `pnpm build`、`pnpm test`、`pnpm test:e2e` 均可正常执行。`@duckdb/node-api` 声明在 `optionalDependencies` 中，只有配置 DuckDB 数据源时才会动态加载。
- `pnpm build`：执行 `tsup && node scripts/build-web.mjs`，生成：
  - `dist/cli.js`：CLI 入口（`bin/back-render.mjs` 与后台 daemon 都调用它）。
  - `dist/prewarm-worker.js`：市场宽度后台预热 worker。
  - `dist/web/index.html`：自包含内联 IIFE JS 与 CSS 的前端壳（不依赖 `dist/web/assets/` 外部文件即可运行；构建脚本会自动内联并清理 HTML 引用）。

### 2.3 三种运行方式与 Python 的 `BACK_RENDER_BIN`

**运行方式一：直接用 `node` 执行（无需任何全局链接，立即可用）**

```bash
node /Users/admin/WorkSpace/back_render/bin/back-render.mjs --help
# 或在项目根目录下：
node bin/back-render.mjs open report.json
```

`bin/back-render.mjs` 已带可执行权限（`-rwxr-xr-x`）。本 README 后续示例为方便阅读统一写作 `back-render ...`；如果你没有做全局链接，把它替换成 `node /Users/admin/WorkSpace/back_render/bin/back-render.mjs` 即可。

**运行方式二（可选）：`pnpm link --global` 全局链接**

```bash
cd /Users/admin/WorkSpace/back_render
pnpm link --global
back-render --help      # 现在可直接使用 back-render 命令
```

这只是可选便利步骤，取消链接用 `pnpm unlink --global back-render`。测试与脚本均不假设全局 PATH 里存在 `back-render`。

**Python helper 找不到 `back-render` 时：设置 `BACK_RENDER_BIN`**

`python/replay_helper.py` 默认通过 `back-render` 调用 CLI。若未做 `pnpm link --global`，请设置环境变量（内部用 `shlex.split` 拆分命令前缀，支持 `"node 路径"` 形式）：

```bash
export BACK_RENDER_BIN="node /Users/admin/WorkSpace/back_render/bin/back-render.mjs"
```

Python 代码中设置亦可：`os.environ["BACK_RENDER_BIN"] = "node /Users/admin/WorkSpace/back_render/bin/back-render.mjs"`。

---

## 3. 方式 A：Python 回测完自动打开

### 3.1 最简用法（内联代码块，直接可复制）

Python 侧**零第三方依赖**（不 `import pandas`）：把你的策略 dict 直接传进来即可。即使把 pandas `DataFrame` / `Series`、numpy 数组/标量、`Timestamp`、`datetime` 或含 `NaN`/`Infinity` 的值塞进 `payload`，helper 也会用鸭式方法（`.to_dict('records')`、`.tolist()`、`.item()`、`.strftime('%Y-%m-%d')`）自动转成原生 JSON 类型，**不会修改你传入的原字典**。

```python
import os
import sys

# 让 Python 找到 back-render 自带的 replay_helper.py
sys.path.insert(0, "/Users/admin/WorkSpace/back_render/python")
from replay_helper import open_backtest_replay

# 未做 pnpm link --global 时，指定 CLI 调用前缀（二选一：写环境变量，或提前 export）
os.environ.setdefault(
    "BACK_RENDER_BIN",
    "node /Users/admin/WorkSpace/back_render/bin/back-render.mjs",
)

payload = {
    "title": "我的策略复盘",
    "initCash": 20000,
    "daily": [
        {"date": "2023-01-03", "equity": 20000, "cash": 12000},
        {"date": "2023-01-04", "equity": 20300, "cash": 8000},
        # ... 每日一条（按日期排序、截断由工具处理）
    ],
    "trades": [
        {
            "code": "600000", "name": "浦发银行",
            "buyDate": "2023-01-03", "buyPrice": 7.20,
            "sellDate": "2023-01-04", "sellPrice": 7.35,
            "shares": 1000, "pnlNet": 145.0, "exitReason": "止盈",
        }
    ],
}

res = open_backtest_replay(payload, open_browser=True)
print(res["url"], res["runDir"], res["runId"])
```

运行后函数在本地完成规范化、落盘并拉起/复用后台服务，返回结果字典并自动打开浏览器（CLI 子进程本身立即退出，不常驻阻塞你的 Python 回测脚本）：

```json
{"runId": "20261229-035000-a1b2c3", "runDir": "/Users/admin/.back-render/runs/20261229-035000-a1b2c3", "url": "http://127.0.0.1:18765/?run=20261229-035000-a1b2c3", "offlineHtml": null}
```

### 3.2 `open_backtest_replay` 完整签名与参数说明

```python
def open_backtest_replay(
    payload: dict,
    open_browser: bool = True,
    data_end_date: str | None = None,
    run_id: str | None = None,
    data_sources: dict | None = None,
    extra_args: list | None = None,
    timeout_s: float = 120,
) -> dict:
    ...
```

| 参数 | 默认值 | 作用与注意点 |
| --- | --- | --- |
| `payload` | 必填 | 回测字典，支持单方案（顶层 `daily` + `trades`/`positions` 等）或多方案（`byPlan`） |
| `open_browser` | `True` | `True`：启动/复用本地服务并打开浏览器；`False`：内部追加 `--no-open`，**只落盘并注册 run，不启动服务、不弹浏览器**（适合参数遍历批量生成） |
| `data_end_date` | `None` | 非空时写入 `payload["dataEndDate"]`（覆盖 payload 里原有的同名键），格式 `YYYY-MM-DD`；截断规则见第 6 节 |
| `run_id` | `None` | 指定 runId，内部传 `--run-id <run_id>`（落在 `<runsDir>/<run_id>` 下）。**不能与 `extra_args` 里的 `--out` 同时使用**，否则触发互斥报错 |
| `data_sources` | `None` | 数据源覆盖字典（如 `{"stocks": {"type": "duckdb", "path": "..."}}`），浅合并进 `payload["dataSources"]` |
| `extra_args` | `None` | 额外原样追加给 `back-render open` 的 CLI 参数列表，如 `["--out", "/tmp/run1"]`、`["--nav-is-unit"]`、`["--title", "参数组 A"]`、`["--plan", "P1"]` 等 |
| `timeout_s` | `120` | 子进程超时秒数；超时抛 `subprocess.TimeoutExpired`，非零退出码抛带 stderr 中文信息的 `RuntimeError` |

内部固定执行命令：`shlex.split(os.environ.get("BACK_RENDER_BIN", "back-render")) + ["open", "--stdin-json", "--json"]`，再把清洗后的 JSON 通过 stdin 传入（Node 端按 Buffer 收集完整字节后一次性 UTF-8 解码，中文跨 chunk 不会乱码）。

### 3.3 `payload` 支持的常见形态

**（1）单方案：`daily` + `trades` 或 `positions`**

- `daily`（必填，至少一条有效日期行）：每行支持 `date` / `equity` / `cash` / `mktValue` / `posRatio` / `dayReturn`（或单位净值 `nav`）。也支持在每条 `daily` 内嵌 `positions`（当日持仓列表）、`events`（当日事件列表）与 `top_ind`（当日板块候选，`ind_code`/`ind_name`/`rank`/`score`），本工具会自动抽取为对应序列。
- `positions`（可选）：支持两种写法——扁平每日持仓行 `[{date, code, name, shares, costPrice, weight, sectorCode, sectorName, statusNote, factors}, ...]`，或按日快照 `[{date, items: [{code, ...}, ...]}, ...]`。同一天同一 `(type, code)` 多条记录会自动聚合合并，保证 `items` 内唯一且 `shares` 不为负。
- `trades`（可选）：买卖成交记录列表。若未显式给 `positions` 而给了 `trades`，规范化器会用成交推导每日持仓（未平仓交易推导持仓至最后一天）。
- 若只有 `daily` 净值而没有任何持仓/成交/候选，`layers` 自动判定为纯净值模式，页面展示净值曲线与沪深300 参考 K 线。
- 可选顶层字段：`title`、`initCash`、`dataEndDate`、`defaultPlan`、`planId`、`badges`（标签数组）、`sectorScores`、`sectorUniverse`（`[{code, name}]`）、`benchmarks`（`[{label, nav: [...], dates?: [...]}]`）、`klines`（自带 K 线覆盖，同样受 `dataEndDate` 截断）、`dataSources`、`navIsUnit`（多方案元信息数组 `plans: [{id, label, metrics?, badges?, notes?}]` 也支持，见下文方案对象说明）。
- **列名映射不支持放在 `payload.colMap` 里**（`normalizePayload` 只读取 CLI/调用选项里的 `colMap`，Python helper 也不会把 `payload["colMap"]` 转成命令行参数；直接写进 payload 顶层会被忽略，列名不匹配时报 `输入缺少有效的 daily 净值数据`）。正确传法是：
  - CLI（含 `back-render open report.json` 读 JSON 文件时）：通过 `--col-map '<json>'` 传入；
  - Python helper 场景：通过 `extra_args=["--col-map", json.dumps(col_map, ensure_ascii=False)]` 传给 CLI。映射方向为 **`{规范字段名: 原始列名}`**，示例：

    ```python
    import json

    col_map = {"date": "交易日", "equity": "总权益", "buyDate": "建仓日期"}
    # payload 为前面构造好的字典，例如 daily 行仍是原始列名：{"交易日": "2023-01-03", "总权益": 100000}
    res = open_backtest_replay(
        payload,
        open_browser=True,
        extra_args=["--col-map", json.dumps(col_map, ensure_ascii=False)],
    )
    ```

`sectorScores`（板块打分矩阵，可选，用于左栏打分 Top5 与板块「打分/排名」副图）结构为：

```json
{
  "dates": ["2023-01-03", "2023-01-04"],
  "codes": ["881121", "881155"],
  "values": [
    [85.2, 90.1],
    [88.0, 80.3]
  ],
  "label": "板块综合得分"
}
```

其中 `values` 按「`values[codeIdx][dateIdx]`」组织，长度分别与 `codes`、`dates` 对应。

**（2）多方案：`byPlan`**

适合同时回测多组参数或多种子策略并横向对比、随时切换方案：

```python
payload = {
    "title": "板块轮动 2 万实盘复盘（双方案对比）",
    "initCash": 20000,
    "defaultPlan": "P3",          # 默认展示的方案 id（不传默认 main 或第一个方案）
    "dataEndDate": "2023-12-31",  # 显式盲测截止（会取 min(显式值, 各方案 daily 最大日期)）
    "badges": ["本金 2 万元", "仅沪深主板"],
    "byPlan": {
        "P3": {
            "label": "P3 低吸选股",
            "daily": [
                {"date": "2023-01-03", "equity": 20000, "positions": [{"code": "600000", "shares": 1000}]},
                {"date": "2023-01-04", "equity": 20400, "positions": [{"code": "600000", "shares": 1000}]},
            ],
            "trades": [...],      # 该方案的成交列表（可省略）
            "metrics": [{"label": "全段年化", "value": "25.3%"}, {"label": "最大回撤", "value": "-12.1%"}],
        },
        "P1": {
            "label": "P1 龙头选股",
            "daily": [...],
            "trades": [...],
            "metrics": [{"label": "全段年化", "value": "31.8%"}],
        },
    },
}
res = open_backtest_replay(payload, open_browser=True)
```

`byPlan` 场景下各方案独立的 `daily`/`trades`/`positions`/`events`/`candidates` 放在各自方案对象里；顶层若再给扁平的 `positions`/`events`/`candidates` 数组，元素需带 `plan` 或 `planId` 字段才会归并到对应方案。

方案级的 `label`、`metrics`、`badges`、`notes` **只放在方案对象里**（`byPlan[pid]` 内，或顶层 `plans: [{"id": "P3", "label": "...", "metrics": [...]}]` 方案元信息数组的元素内，单方案时放在 `byPlan` 对应项/方案对象里）；**顶层 `payload.metrics` 不会被读取**，写了也不会出现在「收益总览」里。`metrics` 数组元素格式为 `[{"label": "指标名", "value": "展示值"}, ...]`（最多取各方案出现过的标签横向对齐成表）。

### 3.4 参数遍历批量生成（防弹窗刷屏）与日期截断

参数遍历回测产生几十上百组结果时，**不要每组都弹浏览器**，用 `open_browser=False` 批量落盘，挑中意的几组再打开：

```python
saved = []
for idx, params in enumerate(param_grid):
    bt = run_my_backtest(params)  # 你自己的回测函数
    res = open_backtest_replay(
        {
            "title": f"参数组 {idx}: {params}",
            "daily": bt["daily"],
            "trades": bt["trades"],
        },
        open_browser=False,       # 只生成标准 run 目录并注册，不起服务、不弹窗
        run_id=f"grid-{idx:03d}", # 固定可辨识的 runId（同一 BACK_RENDER_HOME 下重跑会安全原子替换本工具目录）
        data_end_date="2023-12-31",
    )
    saved.append((idx, res["runId"], res["runDir"]))

# 之后想复盘哪一组就打开哪一组（也可以在页面左上角下拉切换同一批记录或先运行 back-render runs 查看）
open_backtest_replay  # 任意时刻也可用 CLI：
# back-render open grid-012
```

`data_end_date` 默认与截断行为：不传时不指定显式截止，默认取**所有方案 `daily` 的最大日期**（例如 `'2023-12-29'`）；传了 `data_end_date`（或在 `payload` 里给 `dataEndDate`）时取 `min(显式值, max(daily.date))`。详见第 6 节。

### 3.5 完整可复制 Python helper（`python/replay_helper.py` 原文）

下面就是仓库中 `python/replay_helper.py` 的完整源码（仅 73 行，零第三方依赖）。如果你希望在策略项目目录里直接 `from replay_helper import open_backtest_replay`，可以把下面代码整段保存为策略项目里的 `replay_helper.py`（前提是能通过 `BACK_RENDER_BIN` 或 PATH 找到本工具的 `back-render`）：

```python
"""back-render Python 便利调用助手（零第三方依赖）。

仅通过鸭式方法（to_dict('records') / tolist / item / strftime）识别
pandas DataFrame/Series、numpy 数组与标量等对象，自身绝不 import 第三方库。
"""

import json
import math
import os
import shlex
import subprocess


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
        try:
            return _clean(o.item())
        except Exception:
            pass
    if hasattr(o, "strftime"):  # pandas Timestamp / datetime
        return o.strftime("%Y-%m-%d")
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    if hasattr(o, "to_dict"):
        return _clean(o.to_dict())
    return o


clean_value = _clean


def open_backtest_replay(payload: dict, open_browser: bool = True,
                         data_end_date: str | None = None, run_id: str | None = None,
                         data_sources: dict | None = None, extra_args: list | None = None,
                         timeout_s: float = 120) -> dict:
    """清洗 payload（返回新对象，不修改调用方字典）并通过 stdin 调用 back-render open。"""
    cleaned = _clean(payload)
    if data_end_date:
        cleaned["dataEndDate"] = data_end_date
    if data_sources:
        merged = dict(cleaned.get("dataSources") or {})
        merged.update(data_sources)
        cleaned["dataSources"] = merged

    cmd = shlex.split(os.environ.get("BACK_RENDER_BIN", "back-render")) + ["open", "--stdin-json", "--json"]
    if not open_browser:
        cmd.append("--no-open")
    if run_id is not None:
        cmd += ["--run-id", run_id]
    if extra_args:
        cmd += list(extra_args)

    p = subprocess.run(
        cmd,
        input=json.dumps(cleaned, ensure_ascii=False, allow_nan=False),
        text=True,
        capture_output=True,
        timeout=timeout_s,
    )
    if p.returncode != 0:
        raise RuntimeError(f"back-render 调用失败 (code={p.returncode}): {p.stderr}")
    return json.loads(p.stdout)
```

### 3.6 仓库自带的真实回测导出示例

`examples/export_mb_replay.py` 演示了如何从真实回测 pickle 结果构造 `byPlan` 多方案 payload（只读打开 pickle，绝不写源目录），并通过 helper 生成带盲测截断的标准复盘 run：

```bash
# 只导出到指定目录，默认不弹浏览器（设 BACK_RENDER_HOME 可避免污染默认目录）
BACK_RENDER_HOME=/tmp/br-demo-home \
BACK_RENDER_BROWSER_CMD=true \
BACK_RENDER_BIN="node /Users/admin/WorkSpace/back_render/bin/back-render.mjs" \
python3 -B examples/export_mb_replay.py --out /tmp/br-demo-home/demo-mb-run

# 导出后打开（也可以直接加 --open 让它导出完顺手弹浏览器）
BACK_RENDER_HOME=/tmp/br-demo-home node bin/back-render.mjs open /tmp/br-demo-home/demo-mb-run
```

`export_mb_replay.py` 命令行参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--out <path>` | 必填 | 精确 run 输出目录（内部走 `extra_args=["--out", args.out]`，故不传 `run_id`） |
| `--open` | 不加（False） | 加上后导出并自动打开浏览器；默认只生成文件不弹窗 |
| `--data-end-date <date>` | `2023-12-31` | 传给脚本的盲测截止（脚本内筛 `2022-01-01` 到该日期的 `daily`），同时经规范化器取 `min` 截断 |

---

## 4. 方式 B：命令行读取 JSON / CSV

### 4.1 常见调用命令

`open` 是默认主命令：第一个参数不是已知子命令（`open`/`build`/`serve`/`stop`/`runs`/`open-run`/`help`）时，会自动当作 `open` 的位置参数处理，因此 `back-render report.json` 等价于 `back-render open report.json`。

```bash
# 1. 读 CSV 净值 + CSV 成交（可再叠加 --positions / --events / --candidates）
back-render open --nav nav.csv --trades trades.csv --title "CSV 复盘" --init-cash 20000

# 2. 读一个完整 payload JSON 文件（结构同方式 A 的单方案或 byPlan）
back-render open report.json
# 或直接：
back-render report.json

# 3. 通过标准输入传 JSON（Python/Shell 管道场景）
cat report.json | back-render open --stdin-json --json

# 4. 打开已生成的标准 run 目录或已注册的 runId（直接复用已有数据，不重新规范化）
back-render open /path/to/run-dir
back-render open <runId>

# 5. 指定盲测硬截止日、单位净值、自定义列名映射
back-render open --nav nav.csv --trades trades.csv \
  --nav-is-unit --init-cash 200000 \
  --col-map '{"buyDate":"建仓日期","sellDate":"平仓日期","code":"证券代码"}' \
  --data-end-date 2023-06-30 --no-open --json
```

输入方式互斥规则：`--stdin-json`、位置参数 `<input>`、`--nav` 三种方式**三选一**，同传多个会直接报错退出（退出码 1）。

位置参数 `<input>` 按以下顺序判定：
1. 若路径在磁盘上存在且是目录：必须是含合法 `manifest.json`（`generator: "back-render"`, `schemaVersion: 1`）的标准 run 目录，直接注册/打开（如同时给 `--out` 则原子复制一份到 `--out`）。
2. 若路径存在且是文件：作为 payload JSON 读取并规范化生成新 run。
3. 若路径不存在：视为已注册的 `runId` 查找，找不到则报错。

标准 run 目录落盘结构如下（比原始 payload 干净、自描述、可反复打开）：

```text
<runDir>/
  manifest.json               # 元信息、方案列表、initCash、startDate/endDate/dataEndDate、notes、板块打分元数据等
  daily/<fileKey>.json        # 截断后的每日净值/权益序列
  positions/<fileKey>.json    # 稀疏持仓快照 [{date, items:[...]}]
  candidates/<fileKey>.json   # 稀疏候选快照
  events/<fileKey>.json       # 调仓/买卖事件
  trades/<fileKey>.json       # 白名单清洗后的成交记录（16 个字段）
  klines/<kind>_<code>.json   # 可选：输入自带 klines 时落盘的截断覆盖行情
```

### 4.2 CSV / JSON 行字段自动兼容清单

列名匹配规则（见 `src/normalize/fields.ts`）：
- **精确键优先**，其次按「忽略大小写、空格与下划线」做近似匹配（如 `buy_date` 与 `buyDate` 可互相识别；空串/`null`/`undefined` 视为未提供，`0`/`false` 是有效值）。
- 股票/板块代码自动去掉 `sh.`/`sz.`/`bj.` 前缀与 `.SH`/`.SZ` 等后缀，纯数字补齐到 6 位（如 `1` → `000001`）；`881`/`885` 号段或显式 `type='board'` 识别为板块，未显式给 `type` 时结合 `sectorUniverse` 自动推断。
- 日期支持常见 `YYYY-MM-DD`、`YYYYMMDD` 等格式归一为 `YYYY-MM-DD`。

| 数据类别 | 规范字段与可自动识别的原始列名（按优先级从左到右） |
| --- | --- |
| 通用（多类共用） | `date`：`date` / `日期` / `trade_date` / `time`；`code`：`code` / `symbol` / `thscode` / `股票代码` / `证券代码`；`name`：`name` / `stock_name` / `disp_name` / `名称` / `股票名称`；`type`：`type` / `assetType` / `asset_type`（值识别 `stock`/`个股`、`board`/`sector`/`板块`）；`sectorCode`：`sectorCode` / `ind_code` / `board_code`；`sectorName`：`sectorName` / `ind_name` / `board_name` |
| `daily` | `equity`：`equity` / `total_equity` / `total_value` / `mkt_value_plus_cash` / `总权益` / `总资产`；单位净值 `nav`：`nav` / `净值` / `unit_nav`（精确键名）；`cash`：`cash` / `可用现金` / `现金`；`mktValue`：`mktValue` / `mkt_value` / `market_value` / `市值` / `持仓市值`；`posRatio`：`posRatio` / `pos_ratio` / `position_ratio` / `仓位比例` / `仓位`；`dayReturn`：`dayReturn` / `day_return` / `daily_return` / `日收益率` / `日收益` |
| `positions` | 通用字段 + `shares`：`shares` / `股数` / `持股数`；`weight`：`weight` / `pos_weight` / `持仓权重` / `权重`；`costPrice`：`costPrice` / `cost_price`（未给时回退取买价别名 `buyPrice`/`buy_price`/`buy_fill_price`/`买价`/`买入价`）；`statusNote`：`statusNote` / `status_note` / `状态说明` / `状态` / `备注`；`factors`：`factors`（JSON 对象或 dict） |
| `candidates` | 通用字段 + `score`：`score` / `得分` / `打分` / `评分`；`rank`：`rank` / `排名` / `名次`；`factors`：`factors`（`daily` 内嵌 `top_ind` 时另认 `ind_code`/`board_code`、`ind_name`/`board_name`） |
| `events` | `date`、`code`、`name` 同通用字段；`side`：`side` / `方向` / `买卖方向`（识别 `buy`/`sell`/`dividend`/`block`/`info`，以及 `买/买入/建仓`、`卖/卖出/平仓`、`分红/股息`）；`type`：`type` / `event_type` / `事件类型`；`msg`：`msg` / `message` / `note` / `原因` / `说明` |
| `trades` | `id`：`id` / `trade_id` / `成交编号`；`type`/`code`/`name` 同通用字段；`buyDate`：`buyDate` / `buy_date` / `buy_fill_date` / `signal_buy_date` / `买入日期` / `建仓日期`；`sellDate`：`sellDate` / `sell_date` / `sell_fill_date` / `卖出日期` / `平仓日期`（显式 `null`/空串表示未平仓，不回退查其它日期列）；`buyPrice`：`buyPrice` / `buy_price` / `buy_fill_price` / `买价` / `买入价`；`sellPrice`：`sellPrice` / `sell_price` / `sell_fill_price` / `卖价` / `卖出价`；`shares`：`shares` / `股数` / `持股数`；`pnlNet`：`pnlNet` / `pnl_net` / `net_pnl` / `净盈亏` / `盈亏`；`retNet`：`retNet` / `ret_net` / `net_ret` / `净收益率` / `收益率`；`divCash`：`divCash` / `div_cash` / `dividend` / `现金分红` / `分红`；`holdDays`：`holdDays` / `hold_days` / `持有天数`；`exitReason`：`exitReason` / `exit_reason` / `sell_reason` / `卖出原因`；`sectorCode` / `sectorName` 同通用字段 |

CSV 解析使用 `csv-parse`，支持带引号字段内的逗号（如中文卖出原因里含逗号）。补充文件（`--trades`、`--positions`、`--events`、`--candidates`）也支持传 `.json` 路径（数组本身，或 `{ "<类别名>": [...] }` 对象）。

### 4.3 `--col-map`、`--nav-is-unit` 与 100 万虚拟本金规则

- **`--col-map '<json>'`**：显式指定列名映射，标准格式为 **`{"规范字段名": "原始列名"}`**（实现也兼容反向 `{原始列名: 规范字段}` 写法；幂等）。优先级高于内置别名表。例如 CSV 里买入列叫 `entry_dt`：
  ```bash
  back-render open --nav nav.csv --trades trades.csv --col-map '{"buyDate":"entry_dt","sellDate":"exit_dt","retNet":"net_ret_pct"}'
  ```
- **金额模式 vs 单位净值模式自动判定**：
  - 若显式指定 `--nav-is-unit`（或 JSON 中 `"navIsUnit": true`），强制按单位净值处理；
  - 未显式指定时：只要所有 `daily` 行中**没有任何显式 `equity` 字段、且至少一行有 `nav` 字段**，自动按单位净值模式处理；
  - JSON 中显式 `"navIsUnit": false` 会禁止自动推断；CLI 的 `--nav-is-unit` 为布尔开关（传了即按单位净值处理，不传 `--nav-is-unit` 才会进入自动推断逻辑）。
- **单位净值的虚拟本金规则（100 万）**：
  - 单位净值模式下，展示用的金额序列按 `equity = nav * initCash` 折算，收益率与回撤按净值口径计算；
  - `initCash` 取值顺序：显式 `--init-cash`（或 `payload.initCash`，必须为正数） > 单位净值默认 **`1_000_000`（100 万元）**，并自动在口径备注写入「输入为单位净值，展示金额按 100 万元虚拟本金折算，收益率与回撤按净值计算」；
  - 若给单位净值数据传了 `--init-cash 20000`，就按 2 万元真实本金折算金额，而不是 100 万。
- **金额模式 `initCash`**：显式 `--init-cash` 优先，否则取当前默认方案首条非空 `equity`（净值基准随之按 `equity / initCash` 计算；首日 equity 缺失时兜底为 1）。

### 4.4 `open` 子命令完整选项表与打开优先级

| 选项 | 说明 |
| --- | --- |
| `[input]` | payload JSON 路径、标准 run 目录或已注册 runId |
| `--stdin-json` | 从标准输入读取 JSON payload |
| `--nav <path>` / `--trades <path>` / `--positions <path>` / `--events <path>` / `--candidates <path>` | CSV 或 JSON 文件路径（`--nav` 可与其它四个搭配） |
| `--col-map <json>` | 列名映射 JSON（`{规范字段: 原始列名}`） |
| `--nav-is-unit` | 输入为单位净值 |
| `--title <str>` | 报告标题（覆盖输入标题） |
| `--init-cash <num>` | 初始资金（正数） |
| `--data-end-date <date>` | 盲测硬截止日 `YYYY-MM-DD`（仅在**重新规范化 JSON/CSV/stdin** 时生效；打开已有 run 目录或 runId 时沿用已生成的 manifest） |
| `--plan <id>` | 单文件输入的方案 id（默认 `main`） |
| `--plan-label <str>` | 方案显示名称 |
| `--default-plan <id>` | 默认展示方案 id（多方案 `byPlan` 场景也可用 payload 的 `defaultPlan`） |
| `--run-id <id>` | 指定 runId，落盘到 `<runsDir>/<id>`（不可与 `--out` 同用） |
| `--out <dir>` | `open` 的 run 目录精确输出路径（不可与 `--run-id` 同用） |
| `--data-source <role=type:path>` | 数据源覆盖（可重复传多个角色），见第 5 节 |
| `--data-sources-file <json>` | 数据源 JSON 配置文件路径，见第 5 节 |
| `--no-open` | **只生成并注册 run，不启动服务、不打开浏览器**（优先级最高） |
| `--no-browser` | 在线模式下：启动/复用服务并返回 `url`，但不弹出浏览器 |
| `--offline` | 生成离线静态站点（`file://` 直接打开） |
| `--offline-out <dir>` | 离线站点输出目录（默认 `<runDir>-offline`） |
| `--positions-only` | 离线导出仅包含持仓与成交个股（配合 `--offline`） |
| `--max-offline-stocks <n>` | 离线导出个股数量上限（默认 `1500`） |
| `--include-codes <codes>` | 离线额外包含的个股代码（逗号分隔） |
| `--json` | stdout 仅输出一行 JSON 结果（warning 仍打印到 stderr） |

`--no-open` / `--no-browser` 的真实优先级（按当前实现严格说明）：

- **在线模式（不加 `--offline`）**：
  1. 传了 `--no-open`：只规范化落盘并注册 run，直接返回退出，**不拉起 daemon、不弹窗**，输出中 `url` 与 `offlineHtml` 均为 `null`。
  2. 未传 `--no-open`：自动启动或复用后台 daemon，并通知服务刷新 run 列表缓存；随后若传了 `--no-browser` 则不弹浏览器，否则打开 `http://127.0.0.1:<port>/?run=<runId>`。
- **离线模式（加 `--offline`）**：
  1. 先生成离线站点目录；
  2. **只有 `--no-open` 能阻止弹窗**（只落盘离线文件，不开浏览器也不拉 daemon）；未传 `--no-open` 时直接用 `file://` 打开离线 `index.html`——注意当前实现里 `--offline` 分支不检查 `--no-browser`，批量导出离线包请用 `--no-open`（或直接改用 `back-render build` 命令，它**默认就不弹窗**，需要弹窗时才显式加 `--open`）。
- `--json` 输出字段一览：
  - `open`（在线）：`{"runId":"...","runDir":"...","url":"http://..."|null,"offlineHtml":null}`
  - `open --offline`：`{"runId":"...","runDir":"...","url":null,"offlineHtml":"/abs/path/index.html"}`
  - `build`：`{"siteDir":"...","indexHtmlPath":"...","exportedStocks":453}`（注意：`exportedStocks` 字段值实际是写出的 **K 线文件总数**，包含个股 + 板块 + 指数，不只是个股数）
  - `stop`：`{"stopped":true|false,"ok":true}`
  - `runs`：run 摘要数组（字段含 `runId`、`title`、`planCount`、`startDate`、`endDate`、`dataEndDate`、`runDir`、`lastOpenedAt`）

### 4.5 `--run-id` 与 `--out` 二选一及目录覆盖安全红线

- `--out <dir>` 与 `--run-id <id>` **互斥，同传直接报错**：`--out` 指定精确的 run 目录路径；`--run-id` 指定默认 `runsDir` 下的目录名（不能包含 `/`、`\`、`..` 等路径字符）。两者都不传时，自动生成形如 `20261229-035012-x7k2p9` 的时间戳随机 runId，落盘到 `<runsDir>/<runId>`。
- **目录覆盖安全红线（绝不误删用户业务数据）**：
  - 标准 run 目录只允许写入以下两种目标：
    1. **目标路径当前不存在**（会自动创建父目录）；
    2. 目标已存在，但其 `manifest.json` 能解析且包含 `"generator": "back-render"` 和 `"schemaVersion": 1`。
  - **其余一切已存在目录一律拒绝写入——包括空目录！** 想把结果写进一个已经 `mkdir` 出来的空目录也会报中文错误拒绝，请先给一个新目录名。
  - 离线站点目录同样遵守红线：只有目标不存在，或其 `index.html` 含 `<meta name="back-render-site" content="1">` 标记时才允许替换；并且离线 `--out` 不能等于源 run 目录本身或源 run 的父目录。
  - 合法覆盖采用「同级 `.tmp-<随机>` 临时目录写全 → 旧目录 rename 为 `.bak-<随机>` → 临时目录 rename 为目标 → 删除备份」的原子交换方式，异常时尽量回滚，不会出现写一半把旧记录毁掉的情况。

---

## 5. 数据源配置

### 5.1 三种角色、支持的类型与内置默认路径

| 角色 `role` | 负责的数据 | 支持的数据源 `type` | 内置默认路径 `path` |
| --- | --- | --- | --- |
| `stocks` | 个股不复权日 K 线 + 全市场/主板成交额与涨跌家数（市场宽度） | `'baostock-sqlite'`、`'duckdb'` | `/Users/admin/WorkSpace/baostock_data/data/baostock.db`（`type: 'baostock-sqlite'`） |
| `indices` | 指数日 K 线（沪深300 `sh.000300`、上证 `sh.000001` 等） | 仅 `'baostock-sqlite'` | `/Users/admin/WorkSpace/baostock_data/data/baostock.db`（`type: 'baostock-sqlite'`） |
| `boards` | 同花顺板块（行业/概念）日 K 线 | 仅 `'ths-sqlite'` | `/Users/admin/WorkSpace/ths_data/同花顺K线数据.db`（`type: 'ths-sqlite'`） |

`SourceSpec` 统一为 `{ "type": "<类型>", "path": "<数据库文件绝对路径>" }`。角色类型配错（例如把 `indices` 配成 `duckdb`）会在打开数据源前直接报中文配置错误。

### 5.2 优先级顺序与全局配置文件路径

每个角色**独立**解析，优先级从高到低为：

1. CLI `--data-source role=type:path`（可重复，单次命令最高优先级）；
2. `--data-sources-file` 指定的 JSON 文件中的对应角色；
3. 输入 payload 中的 `dataSources[role]`（规范化时与第 1、2 层合并后**固化写入**该 run `manifest.json` 的 `dataSources`）；或离线 `build` 时源 run `manifest.dataSources[role]`；
4. 全局配置文件中的 `dataSources[role]`；
5. 上表的内置默认路径。

全局配置文件路径与 `serverPort` 配置：

- 未设置 `BACK_RENDER_HOME` 时：`~/.config/back-render/config.json`（即 `/Users/admin/.config/back-render/config.json`）。
- 设置了 `BACK_RENDER_HOME=<dir>` 时：配置文件路径变为 **`<dir>/config.json`**（全局 `~/.config/back-render/config.json` 不再读取）。
- 配置文件支持两个键：`dataSources` 与 `serverPort`（起始监听端口整数，默认 `18765`；`runsDir`/`cacheDir` 不由该文件配置，目录位置由 `BACK_RENDER_HOME` 决定）。

需要注意的一个实际行为：如果生成 run 时已经显式指定了任何 `dataSources`（通过 `--data-source`、`--data-sources-file` 或 `payload.dataSources`），合并结果会写进该 run 的 `manifest.json`；之后在线打开这个 run 时后端直接读 `manifest.dataSources`，因此**后改全局 `config.json` 不会覆盖已固化在 manifest 里的角色**。如果生成 run 时完全没有指定任何数据源，`manifest.dataSources` 不写该字段，在线服务每次打开时就会按 `manifest → config.json → 内置默认` 读取。

### 5.3 `dataSources` JSON 配置示例

全局配置文件 `~/.config/back-render/config.json` 示例：

```json
{
  "serverPort": 18765,
  "dataSources": {
    "stocks": {
      "type": "baostock-sqlite",
      "path": "/Users/admin/WorkSpace/baostock_data/data/baostock.db"
    },
    "indices": {
      "type": "baostock-sqlite",
      "path": "/Users/admin/WorkSpace/baostock_data/data/baostock.db"
    },
    "boards": {
      "type": "ths-sqlite",
      "path": "/Users/admin/WorkSpace/ths_data/同花顺K线数据.db"
    }
  }
}
```

也可以通过 `--data-sources-file <json>` 给单次 `open` / `build` 指定配置文件。该文件内容**两种写法都支持**：完整的 `{ "dataSources": { ... } }` 包装形式，或直接写 `{ "stocks": {...}, "indices": {...}, "boards": {...} }` 对象本身。例如保存为 `my-sources.json`：

```bash
back-render open report.json --data-sources-file my-sources.json
back-render build /path/to/runDir --data-sources-file my-sources.json --out /tmp/my-offline
```

命令行单角色覆盖用 `--data-source '<role>=<type>:<path>'`（路径含空格时把**整个参数**用单引号包住；可重复多次分别覆盖不同角色）：

```bash
back-render open report.json \
  --data-source 'boards=ths-sqlite:/Users/admin/WorkSpace/ths_data/同花顺K线数据.db' \
  --data-source 'stocks=baostock-sqlite:/Users/admin/WorkSpace/baostock_data/data/baostock.db'
```

### 5.4 切换 DuckDB 加速个股与市场宽度（完整示例）

本机通过 `hithink-finance` 维护的 DuckDB 文件默认位于：

`/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb`

把 `stocks` 切到 DuckDB 后：
- 个股 K 线与**全市场/主板成交额、涨跌家数（市场宽度）**都走 DuckDB 查询；
- DuckDB 驱动的 `isFastFullRange()` 为 `true`，全段市场宽度可一次聚合算完并写入本地缓存（不像 baostock SQLite 需要后台分块预热），`amount` 单位统一换算为**亿元**展示；
- **DuckDB 仅支持 `stocks` 角色**（本地 DuckDB 库内没有指数与板块表）：`indices` 必须保持 `baostock-sqlite`（baostock），`boards` 必须保持 `ths-sqlite`（THS）；
- 底层通过可选依赖 `@duckdb/node-api`（已声明在 `package.json` 的 `optionalDependencies` 中）以 `access_mode: 'READ_ONLY'` **只读**打开，绝不写入 DuckDB 库；所有 SQL 参数绑定，统一把 `BigInt` 转 `Number`。

下面四种配置方式任选其一即可：

**方式 1：写入全局配置文件 `~/.config/back-render/config.json`（持久生效，推荐日常默认用 DuckDB 时配置）**

```json
{
  "serverPort": 18765,
  "dataSources": {
    "stocks": {
      "type": "duckdb",
      "path": "/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb"
    },
    "indices": {
      "type": "baostock-sqlite",
      "path": "/Users/admin/WorkSpace/baostock_data/data/baostock.db"
    },
    "boards": {
      "type": "ths-sqlite",
      "path": "/Users/admin/WorkSpace/ths_data/同花顺K线数据.db"
    }
  }
}
```

注意：若后台 daemon 已经在旧配置下运行，改完 `config.json` 后执行一次 `back-render stop` 再重新 `back-render open ...`（因为已加载的驱动实例缓存在 daemon 进程内）。新生成的 run 只要不显式传 `dataSources`，在线服务就会按这份配置加载。

**方式 2：命令行 `--data-source` 临时覆盖（单次命令生效，会固化进新 run 的 manifest）**

```bash
back-render open report.json \
  --data-source 'stocks=duckdb:/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb'
```

**方式 3：离线导出 `build` 时通过 `--data-sources-file` 切换数据源（不用改原 run 的 manifest）**

把方式 1 中的 `"dataSources": { ... }` 对象保存为 `duckdb-sources.json`（文件里没写的角色会按 `manifest.dataSources` → 全局 `config.json` → 内置默认逐角色回退；建议把三个角色写全，配置意图一目了然）：

```bash
back-render build /Users/admin/.back-render/runs/demo-mb-run \
  --data-sources-file /abs/path/duckdb-sources.json \
  --out /tmp/demo-mb-offline
```

> 说明：离线 `build` 调用 `buildOfflineSite` 时把 `--data-sources-file` 读出的对象作为 `cliDs` 传入 `resolveDataSources(manifest.dataSources, cliDs, paths)`，因此**逐角色**优先级是：`--data-sources-file` 中的角色 > 源 run `manifest.dataSources` 对应角色 > 全局 `config.json` 对应角色 > 内置默认。它不会改动原 run 目录里的 `manifest.json`。

**方式 4：Python helper 传 `data_sources` 参数**

```python
res = open_backtest_replay(
    payload,
    open_browser=True,
    data_sources={
        "stocks": {
            "type": "duckdb",
            "path": "/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb",
        },
        # 不写的角色沿用原 payload / 全局配置 / 默认（这里 indices 用 baostock、boards 用 THS）
    },
)
```

若遇到 DuckDB 被同步程序占用导致打开失败，见第 9 节 FAQ。

### 5.5 `BACK_RENDER_HOME` 环境变量的作用

`BACK_RENDER_HOME` 是隔离本工具所有运行时目录的总开关（测试、脚本演示、多环境并行复盘都推荐用它隔离）：

| 路径项 | 未设置 `BACK_RENDER_HOME`（默认） | 设置了 `BACK_RENDER_HOME=/tmp/my-br` |
| --- | --- | --- |
| `home` | `~/.back-render` | `/tmp/my-br` |
| `runsDir`（默认 run 落盘目录） | `~/.back-render/runs` | `/tmp/my-br/runs` |
| `cacheDir`（缓存与后台状态目录） | `~/.cache/back-render` | `/tmp/my-br/cache` |
| `configFile`（配置文件） | `~/.config/back-render/config.json` | `/tmp/my-br/config.json` |
| 后台日志 `serverLog` | `~/.cache/back-render/server.log` | `/tmp/my-br/cache/server.log` |
| daemon 信息 `server.json` | `<cacheDir>/server.json` | `/tmp/my-br/cache/server.json` |
| 市场宽度缓存 `market_cache.sqlite` | `<cacheDir>/market_cache.sqlite` | `/tmp/my-br/cache/market_cache.sqlite` |
| run 注册索引 `runs-index.json` | `<cacheDir>/runs-index.json` | `/tmp/my-br/cache/runs-index.json` |

后台 daemon 按 `home` 隔离与认领：`ensureDaemon` 只复用 `server.json` 中 `home` 与当前 `paths.home` 完全一致且健康检查通过的服务；`stop` 也只停止当前 `BACK_RENDER_HOME` 对应的服务（并严格核对进程命令行参数中的 `--br-home`），绝不误停另一环境或主人的其它进程。

另外两个有用的环境变量：
- `BACK_RENDER_BROWSER_CMD`：自定义打开浏览器的命令（按空白拆分，最后追加 URL 参数）。设为 `true` 即可在不弹真实浏览器的前提下跑通 `open` 流程（自动化测试与演示常用）。
- `BACK_RENDER_BIN`：仅 Python helper 使用（见第 2.3、3.2 节）。

---

## 6. 盲测与遮罩说明

### 6.1 硬截止 `dataEndDate` 的确定规则

- **默认值**：所有方案 `daily` 中最大的交易日期（例如 2022–2023 回测样本的 `daily` 最后一天是 `'2023-12-29'`，则默认 `dataEndDate = '2023-12-29'`）。
- **显式指定**（`payload.dataEndDate`、CLI `--data-end-date` 或 Python `data_end_date`）：取 **`min(显式值, max(daily.date))`**。例如显式给 `'2023-12-31'`（周日）而回测最后一个交易日是 `'2023-12-29'`，实际 `manifest.dataEndDate` 为 `'2023-12-29'`。
- 若按 `dataEndDate` 截断后某个方案的 `daily` 为空（例如全部日期都晚于截止日），规范化直接报错拒绝生成空报告；只有至少能组成有效净值序列才允许落盘。

### 6.2 所有策略数据与成交字段的统一截断口径

规范化器在落盘前执行物理截断，**超期数据根本不会写进 run 目录**：

1. **序列截断**：各方案的 `daily`、`positions`、`candidates`、`events`，以及全局 `benchmarks`、`sectorScores` 全部只保留日期 `<= dataEndDate` 的部分。
2. **交易 `trades` 清洗**：
   - `buyDate > dataEndDate` 的交易完全不落盘；
   - 凡 `sellDate` 为空（`null`/空串）**或** `sellDate > dataEndDate` 的交易，一律视为「截至截止日仍持有」，把 **`sellDate`、`sellPrice`、`pnlNet`、`retNet`、`exitReason`、`divCash`、`holdDays` 七个字段全部置为 `null`**（哪怕原始行里填了脏的卖出价或盈亏也全部清掉，杜绝从盈亏倒推出未来走势）；
   - 落盘的 `trades` 严格只保留 16 个白名单字段（`id`、`type`、`code`、`name`、`buyDate`、`sellDate`、`buyPrice`、`sellPrice`、`shares`、`pnlNet`、`retNet`、`divCash`、`holdDays`、`exitReason`、`sectorCode`、`sectorName`），原始回测里的 `sell_amount`、`sell_comm`、`stamp_tax`、`sell_signal_date` 等卖出派生字段一律丢弃。
3. **行情截断**：
   - 输入自带 `klines` 中 `date > dataEndDate` 的 bar 直接剔除，并在 stderr 与 `manifest.notes` 中写 warning；
   - 前端请求 K 线时，后端/数据源驱动也只返回 `<= dataEndDate` 的 K 线（前置窗口向后延伸以支持均线等指标暖机，但绝不返回截止日之后的 bar）；离线包里的 K 线同样只到 `dataEndDate`。
   - 技术指标基于截断后的 K 线序列计算；「当时选股参考因子」也按当前回放日取当日或最近有效 bar。

### 6.3 页面「遮罩未来走势」与向右平移保护

页面提供两套文案同为 **「遮罩未来走势」** 的勾选框，分别服务两种模式，**state 完全独立、互不改写对方的勾选状态**（即便关闭遮罩，行情与交易数据本身也已被截断在 `dataEndDate`，仍不可能看到真实截止日之后的未来）：

- **按日期浏览模式**：沿用原 `maskFuture`，**默认开启**（勾选框在展开态单日时间轴底部工具行）。
- **按批次复盘模式**：使用独立的 `batchMaskFuture`，**默认关闭**，不写入 `localStorage`（刷新页面恢复默认关闭；同一次页面会话内切换「按批次复盘 / 按日期浏览」或切换方案不会重置该勾选）。勾选框在展开态批次时间轴底部。

**按日期浏览模式（`maskFuture`，默认开启）**：遮蔽当前回放游标日（`curDate`）之后的 K 线与买卖点，规则与原单日回放一致：

- **窗口右端保护**：开启遮罩时，K 线渲染窗口右端 `iEnd <= 当前游标日期对应的 bar 下标`。即使用鼠标滚轮、点 `▶` 向右平移按钮或横向平移 `shift`，窗口右端也会被钳制在游标 bar，**绝对拉不出未来 K 线**。
- **买卖点与色带保护**：开启遮罩时不渲染日期晚于当前游标日的 B（买点）/ S（卖点）标记，持仓背景色带（holding band）的右端也截断到当前游标日。
- **停牌与未上市对齐（不回退到 `n-1`）**：
  - K 线 `bars` 与 `dates` 紧凑等长且元素非 null，停牌日不在 `dates` 中；查回放日对应 K 线索引统一用 `indexAtOrBefore(dates, curDate)`（最后一个 `<= curDate` 的真实 bar），绝不回退到数组末尾 `n-1`。
  - 若回放日早于该股上市首日（`dayBarIdx < 0`）且开启遮罩：K 线窗口直接返回空 `{ s: 0, e: -1 }`，一根 K 线也不画、不画游标线、指标显示 `--`；左栏参考因子也不取未来首日数据。
  - 若回放日该股当日停牌（无当日 bar）：定位到此前最近一个有行情的 bar；游标与指标不会出现「拿最后一天的收盘价冒充今天」的错位。
- **板块打分/排名日期对齐**：`sectorScores.dates` 与 K 线日期或方案 `daily` 日期不完全重合时，副图序列 `score`/`rank` 按**日期字符串匹配**填装（缺失日为 `null`），左栏 Top5 与因子卡排名按最近一个 `<= curDate` 的打分日取值。

**按批次复盘模式（`batchMaskFuture`，默认关闭）**：开启后以**当前选中批次结束日 `F`**（`batchEndDate`，即批内所有腿最晚结束日；其交易日下标为 `FIdx`）为**观察线**，轨道上出现一条蓝色虚线观察前沿：

- **三档批次遮蔽（只按相对观察线 `F` 的建仓/结束位置分档，与数组序号无关）**：
  - **C 类（批次结束日 `<= F` 已结束，含当前选中批本身）**：完整显示真实批次收益率（含未平仓腿时标 `浮`）与真实持有子条区间，子条按真实盈亏红/绿着色（不内嵌小字标签，明细看悬停 tooltip 与左栏）；缩略鸟瞰画真实盈亏柱（涨红跌绿）。
  - **B 类（建仓日 `<= F`，但批次结束日 `> F`，跨观察线尚未全部结束）**：色块不显示收益率数字，「持有中…」显示在右上角收益率位置，使用中性底色（`#132233`）；色块背景与子条右端均截到 `F`（不越过观察线），子条画中性半透明蓝（`rgba(56,189,248,0.45)`），块内最多直接画前 4 条、不带收益标签与 `+N` 徽标；缩略鸟瞰画**固定高度（8px）的灰色 `#475569` 中性柱**。
  - **A 类（建仓日 `> F`，观察线之后才建仓）**：色块为暗灰占位（`#182132`），只显示「第 N 批」（宽度足够时）与「未揭示」，**不显示个股名单、腿数子条或收益率**；缩略鸟瞰画与 B 类**完全相同的固定高度 `#475569` 灰柱**（A/B 柱高完全一致，不泄露未来盈亏方向或幅度）。点日历格弹出的多批候选浮层中，各候选批次同样按此规则显示收益率、「持有中（已遮罩）」或「未揭示」。
- **K 线窗口右端硬封顶在 `F`**：开启批次遮罩时，个股图与板块图的 `maxVisibleDate` 都设为 `F`，窗口右端钳制在 `<= F` 的最后一根真实 bar（`indexAtOrBefore`）；滚轮缩放、横向滚轮、左键拖拽、`◀`/`▶` 平移按钮均拉不出 `F` 之后的 bar。若标的上市日晚于 `F`（对应下标 `< 0`）且开启遮罩，窗口返回空，一根未来 K 线也不画。
- **交易标记与卖出字段双保险**：开启批次遮罩时，`KlineChart` 的观察日 `curDate` 传入的就是 `F`，标记层只画 `buyDate <= F` 的 B 买点与 `sellDate <= F` 的 S 卖点（`> F` 的未来 B、S 均不渲染），持仓背景色带右端也截到 `F`。同时，传给个股 K 线的交易先经清洗（`sanitizeTradesForMask`）：凡 `sellDate` 为空或 `> F` 的交易，把 `sellDate`、`sellPrice`、`pnlNet`、`retNet`、`exitReason`、`divCash`、`holdDays` 七个字段置为 `null` 再渲染，未来卖出价、盈亏与卖出原因不会泄露（注意：传给 K 线的 `trades` 仅含**当前选中批次**内与聚焦个股匹配的腿）。
- **「隐藏卖后走势」与遮罩完全正交**：K 线外层工具栏的「隐藏卖后走势」勾选（`hidePostSell`，默认不勾选、不写 `localStorage`）与遮罩互不改写勾选状态。勾选后**只截个股 K 线**：个股图右端 `maxVisibleDate` 取「遮罩上限（开启遮罩为 `F`，否则 `dataEndDate`）」与「聚焦腿 `sellDate`（未平仓或超截止日按 `dataEndDate` 处理）」中的较早日期，默认窗口右端也收到聚焦腿结束位置；**板块 K 线不受「隐藏卖后走势」截断**，板块图右端只受 `dataEndDate` 与遮罩开启时的 `F` 约束。

---

## 7. 页面操作指南

页面有两种复盘模式：**按批次复盘（默认，有 ≥1 个个股交易批次时）** 与 **按日期浏览（原单日回放完整保留）**，可在顶栏切换（见 7.1）。整体布局从上到下为：**顶栏**（标题、`[按批次复盘 | 按日期浏览]` 切换（如有批次）、方案下拉、徽标、功能按钮）→ **顶部时间轴区**（`.br-timeline`，展开面板或收起紧凑条）→ **横条与 KPI 区**（按日模式为市场环境条 MarketStrip + 账户 KPI；批次模式为批次总账 KPI 条）→ **主体双栏**（左栏列表与因子卡 + 右栏 K 线区）。

### 7.1 顶栏：方案切换与功能入口

- **模式切换 `[按批次复盘 | 按日期浏览]`**（左上角标题旁，`Segmented` 分段控件，`data-testid="view-mode-switch"`）：
  - **显示条件**：仅当当前方案从 `trades` 派生出 **≥1 个个股交易批次**时显示（派生时排除 `type==='board'` 的交易，以及 `type == null` 但代码为 881/885 等板块码的交易，并排除 `buyDate > dataEndDate` 的交易）。
  - **默认与记忆**：用户从未手动选择过时默认 **`按批次复盘`**（`'batch'`）；手动切换后写入浏览器 `localStorage` key **`br:viewMode:v1`**（值为 `'batch'` 或 `'date'`），下次打开优先读取该偏好（隐私模式等读写失败自动忽略并回退 `'batch'`）。
  - **无个股批次的方案**（纯板块策略、纯净值策略等）：强制使用 **按日期浏览** 视图，**不显示**该切换按钮，也不会写入或覆盖 `localStorage` 中已记住的偏好。
- **方案下拉框**（模式切换右侧）：多方案（`byPlan`）时切换当前方案。切换后净值、持仓、候选、事件、成交、指标、派生批次与市场数据同步切换；按日期浏览模式下尽量保留当前回放日期（若新方案该日无交易记录则取最近不早于首日且 `<= 原日期` 的交易日），批次模式下优先保持原批次建仓日 `buyDate`（新方案无相同建仓日批次时取原批次序号并夹紧到 `[0, 批数-1]`），聚焦第 1 腿（首次进入默认第 1 批）。单方案时也可在此确认当前方案。顶栏本身吸顶（`top: 0`）。
- **徽标 badges**：展示报告与方案标签，超过 5 个自动折叠为 `+N 更多`（悬停显示全部）。
- 右上角三个按钮（两种模式共用）：
  - **收益总览**：打开收益总览弹窗（见 7.7）；
  - **成交明细**：打开成交明细抽屉（见 7.7）；
  - **数据与数据源**：弹窗展示盲测截止日 `dataEndDate` 及当前报告三个角色的数据源 `type` / `path` 摘要。

### 7.2 主时间轴：点击/拖动、`T` 键、播放、收起吸顶与遮罩

两种模式的时间轴都渲染在**顶栏下方、KPI 与主体双栏上方的 `.br-timeline` 原时间轴位置**（不是页面底部）。按 **`T`** 键（输入框聚焦或弹窗/抽屉/多批候选浮层打开时不响应）或面板上的收起/展开按钮，可在「展开完整面板」与「收起紧凑条」之间切换（两种模式共用同一个展开状态）。

**按批次复盘：批次时间轴（顶部吸顶区 `.br-timeline` 原时间轴位置，不在页面底部）**：

- **批次口径**：同一建仓日 `buyDate` 买进的一批个股交易归为「一手牌」批次（排除板块交易与 `buyDate > dataEndDate` 的交易）；按 `buyDate` 升序编号为 **第 1 批 … 第 N 批**，批内保留原交易顺序，批次结束日 `batchEndDate` 为批内各腿最晚结束日。板块交易不混入个股批次。
- **切批与换股（无自动播放，也没有空格播放定时器）**：
  - `◀ 上一批` / `下一批 ▶` 按钮（展开态与紧凑条都有，首/末批对应按钮禁用）或键盘 **`←` / `→`** 切批：到首/末批停住不循环；切批默认聚焦批内第 1 腿、保持当前个股/板块显隐模式，并重置参考行业对照态。
  - 键盘 **`↑` / `↓`** 在批内**循环**切换个股腿（越过首/末腿绕回另一端）；当前处于 `只看板块` 时自动切回 `只看个股`，`双图同屏` 保持双图。
  - **没有「播放/暂停」按钮与倍速下拉**——批次复盘靠手动切批逐批复盘。
- **展开态上层轨道（日历底尺 + 批次块与子条）**：
  - 日历格底尺（深色网格底，周一列轻微提亮；`pxPerDay >= 34` 时周一标 `MM-DD`，否则周一加粗标 `DD` 区分周界，其余交易日标 `DD`）上铺批次色块（含批号、收益率或「持有中…」「未揭示」状态）与批内个股子条（子条位置反映腿的买入→结束持有区间；非 A 类固定块高 56px，块内最多直接画前 4 条高 7px 细子条；悬停 tooltip 列出全部腿明细）。C 类超过 4 腿时收益左侧显示可点的 **`+N` 徽标**，点击弹出该批剩余腿列表供直接点选（徽标本身点击只开浮层不选批；浮层计入 OverlayContext，在收起时间轴、切换批次或遮罩开关、外部切批、点轨道其它块/子条/日历格或另一徽标、点浮层关闭或腿项、或卸载面板时关闭并归零计数）。宽度不足的窄块自动省略左侧「第 N 批」文字只保留收益避免叠字；超窄 B 块「持有中…」改左对齐不向左溢出，超窄 A 块（宽不足约 41px）省略「未揭示」小字只留暗灰块与悬停提示。日历顶尺默认 `pxPerDay=22` 下每天显示不重叠的两位日号（周一加粗标识周界，加宽到 ≥34 时周一显示 `MM-DD`）。绘制跨度超过 **45 个交易日**的长块/未平仓长持块，实色框只画前 45 个交易日宽，剩余持有期画一条不挡点击的虚线尾延伸到终点（业务收益、持有天数与观察线 `F` 不变，被截断子条的 `data-sub-end` 为绘制右端下标，真实卖出日看 tooltip）。
  - **点色块空白处**：选中该批并聚焦第 1 腿，**保持当前** `只看个股` / `只看板块` / `双图同屏` 显隐模式不变。
  - **点个股子条**：选中该批并聚焦该股对应腿；若当前为 `只看板块` 会自动切回 `只看个股`（`双图同屏` 保持双图）。
  - **点日历格（日期底尺）**：定位**覆盖该日持有区间**的批次——0 批覆盖时显示轻提示「YYYY-MM-DD 不在任何批次持有区间内」；1 批覆盖时直接选中该批；多批覆盖时弹出「该日持有区间覆盖多个批次」候选小浮层供挑选（浮层打开期间计入 OverlayContext，全局快捷键挂起）。**点日历格只会定位批次，绝不会进入「只显示某一天」的单日模式或切到按日期浏览。**
- **轨道滑动与宽度调整（展开态）**：
  - **按住轨道左右拖拽**：横向位移绝对值 **`> 5px`** 视为拖拽平移轨道并抑制紧随的 `click`（不会误选块/子条/日期）；位移 **`<= 5px`** 视为普通点选。触控板横滑、底部原生横向滚动条同样可用（纵向滚动不劫持，正常滚页面/轨道内滚动）。
  - 按钮 `◀ 向左滑` / `向右滑 ▶`：每次按当前视口宽度的约 1/3 左右滑动。
  - `－缩窄` / `＋加宽`：调整每日像素宽度 `pxPerDay`（默认 **22**，每次增减 **6**，夹紧在 **`[18, 76]`** 像素/日）。轨道滚动框 `max-height` 为 **200px**（`overflow-x/y: auto`，可完整露出前 3 条泳道，更多泳道时框内可纵向滚动）。
  - **自动滚入**：切换批次后若选中色块横向未完全落在当前可视视口内，自动滚动使其居中；纵向未完整露出时自动最小滚动至可见（已完全可见则不动对应滚动位置）。
- **下层缩略鸟瞰与联动视窗框（brush）**：下方窄条（高 48px，`preserveAspectRatio="none"` 横向铺满容器）在各批**建仓日的日历对齐位置**画窄收益缩略柱（柱宽上限 8px、窄柱形，红涨绿跌，受批次遮罩规则约束——B/A 类画统一等高灰柱 `#475569`）与蓝色联动视窗框；柱与 brush 共用同一套「轨道 X ↔ 鸟瞰 X」线性映射，brush 精确框住当前视口内的批次柱；点击或按住拖动缩略鸟瞰图按互逆映射反向移动上层轨道视口居中（拖上层滚动条也会同步更新视窗框）。
- **收起紧凑条（点 `收起时间轴` 或按 `T`）**：只保留 `◀ 上一批`、当前位置文字（如 `第 3 / 20 批 · 05-12 建仓`）、`下一批 ▶` 与 `展开时间轴` 按钮；**无播放控件、无迷你净值曲线点选**。
- **遮罩与颜色**：展开态顶部工具行内「遮罩未来走势」勾选绑定批次独立 `batchMaskFuture`（默认关闭，详见 6.3）；全站遵循 A 股习惯 **涨红（`#f04b5f`）跌绿（`#16b876`）**。

**按日期浏览：单日主时间轴（原单日回放逻辑完整保留）**：

- **点击 / 拖动跳转**：在展开时间轴主图上单击或按住左右拖动，游标立即跳到对应交易日，页面顶部的大日期、「账户回放日期」、账户 KPI、市场环境与 K 线游标同步刷新。
- **步进与播放控制**（展开态和收起吸顶态都提供）：
  - `前一天` / `后一天` 按钮；键盘 **`←` / `→`** 同样前一天 / 后一天（按方向键会自动暂停正在进行的播放）；
  - `播放` / `暂停` 按钮：按设定步长逐交易日自动推进，精确推进到对应交易日；
  - 速度下拉：`慢 · 400ms`、`中 · 150ms`（默认）、`快 · 40ms`；
  - `上一调仓` / `下一调仓`：跳到上一笔或下一笔有买卖交易标记的交易日；
  - 日期输入框（展开态，`placeholder="YYYY-MM-DD"`）：输入日期后按回车或点旁边的 `跳转` 按钮跳转到对应交易日。
- **收起、吸顶与区间 brush**：
  - 点 `收起时间轴`（或按 `T`）后变为一条紧凑迷你净值曲线带：单击迷你曲线同样能跳转日期；右侧带「吸顶」勾选框（**默认勾选吸顶**，页面向下滚动时时间轴吸附在顶部 `top: 0`，也可取消吸顶让其随页面滚走）以及 `展开时间轴` 按钮（或按 `T` 恢复）。
  - 展开态「区间」工具行：`全段`、`近1/3段`、`近1/9段`、`定位当前`（把窗口中心移到当前游标）、`◀`/`▶` 左移右移窗口；也可直接拖动下方 brush 滑窗的左缘、右缘或中段来改变可视区间与位置。
  - 展开态「副图」下拉：切换时间轴下方的小图指标为 `仓位比例`（默认）、`回撤` 或 `全市场成交额`。
- **时间轴滚轮（仅按日模式展开态且聚焦后生效）**：
  - 未聚焦时：在时间轴上滚鼠标只正常滚动页面，不缩放区间（不调用 `preventDefault`）；
  - 点击时间轴图表区域聚焦后（出现聚焦提示与描边）：`Ctrl`/`⌘` + 滚轮以鼠标位置为锚缩放可视区间；横向滚轮或 `Shift` + 纵向滚轮左右平移区间；
  - 按 `Esc` 或点击时间轴外部区域退出时间轴聚焦。
  - 批次时间轴不接管滚轮做缩放，滚动鼠标只走原生滚动，不缩放轨道区间。
- **遮罩未来走势**：按日模式勾选框默认开启，规则见第 6.3 节。

### 7.3 市场环境条与账户 KPI

**按日期浏览模式**：保留原「当时市场」横条（`MarketStrip`，按当前回放日展示，数据来自 `MarketPayload`，与方案 `daily` 日期轴对齐）与账户 KPI 卡：

- **沪深300**：收盘点位与涨跌幅（**点击该标签可弹出「沪深300 指数 K 线」大弹窗**，支持聚焦滚轮缩放平移）；
- **上证指数**：收盘点位与涨跌幅；
- **全市场成交额**：单位**亿元**（`amount` 已从元换算为亿元），并显示「较昨日」增减百分比；
- **主板成交额**：单位亿元（主板口径：`60` 或 `00` 开头代码）；
- **涨/跌家数**：按当日 `close` 对 `preclose`（前收需 `> 0`）比较统计的上涨/下跌家数；
- 若后台正在补齐市场宽度缓存，会显示 `市场数据补齐中…` 并每 1.5 秒自动轮询刷新（补齐后自动停止轮询，不会产生多余定时器）；离线包导出时已预热完成，直接全量显示。
- 账户 KPI 卡（显示当前「账户回放日期」）包括：总权益（元）、累计收益（截至当日）、当日盈亏等按当前方案 `daily` 与 `initCash` 计算的当日指标。

**按批次复盘模式**：**不渲染**单日 `MarketStrip` 市场环境条，改为展示**批次总账 KPI 条**（当前选中批次的 6 张 KPI 卡 + 下方一句话摘要）：

1. **本批整体收益**：按批内各腿买卖成交价与持仓浮动汇总的本批收益百分比（未平仓批次标 `浮` 前缀并注明「含未平仓（浮动未实现）」，全部平仓注明「按买卖成交价计算」）；
2. **建仓 → 批次结束**：`MM-DD → MM-DD` 区间（未平仓批次右端标「至今」）与「跨 N 个交易日」；
3. **主线板块同期**：本批主线板块（`mainSectorCode`）同期涨跌幅与名称（无主线板块时显示「无主线板块」）；
4. **沪深300**：本批建仓日至批末同期的沪深300 涨跌幅；
5. **超额收益**：本批整体收益 − 同期沪深300；
6. **批次前 → 批次后金额**：主行显示本批建仓前与批次后的账户总权益区间（如 `1,005,000 → 1,020,000`，单位元），副行 `账户总权益（元）`。批次前金额取建仓日前最后一个结算日的账户权益 `equity`（建仓生效前的钱；若建仓日即回测首日无更早净值则取初始资金），批次后金额取批次结束日（观察线 `F`）对应的账户权益 `equity`（未平仓批为截止日最新权益；缺失显示 `--`）。只读取观察线 `F` 及之前的净值，不泄露未来净值。

- **一句话摘要**：紧跟 KPI 卡下方，完全由真实字段拼接（本批主线板块或「组合」、批内标的名单、整批收益/浮动收益、超额收益、批内最好与最弱个股及其收益），**不编造政策、催化等原因文案**。
- **加载中占位**：沪深300 区间涨跌与主线板块同期涨跌在行情数据尚未加载完成时显示 `--`，加载完成后自动补上。

### 7.4 左栏选择列表、显隐三态与「当时选股参考因子」卡

**按批次复盘模式（左栏卡片、显隐三态与 K 线外层工具栏）**：

左栏自上而下为：**本批交易（N 笔）** → **板块选择**（有板块来源时）→ **本批贡献与过程极值** → 下方的 **「当时选股参考因子」卡（`FactorCard`）**：

1. **本批交易（N 笔）**：批内每条腿一张卡，显示名称、代码、收益率（未平仓显示 `浮` 浮动收益率）、`买 价 → 卖 价`（未平仓显示 `买 价 → 持有中`）与持有天数（按买入日至结束/截止交易日计），以及状态标签（`提前离场` / `期末离场` / `未平仓`，已平仓有 `exitReason` 时附上原因标签）。**未平仓腿严格只标「未平仓」状态，绝不读取 `sellPrice`、`pnlNet`、`exitReason` 等脏卖出字段**。点击腿卡即聚焦该股对应腿（当前处于 `只看板块` 会自动切回 `只看个股`）。
2. **板块选择（如有）**：只要方案有任意板块来源（`layers.sector`、`sectorScores`、`sectorUniverse`、腿 `sectorCode` 或持仓 `sectorCode` 等）即显示；候选顺序为本批主线板块（带 **`★主线`** 前缀）→ 批内其余腿板块 → 建仓日板块打分 Top5，按序去重。**点击板块 chip**：只切换焦点板块代码——当前在 `只看个股` 时切为 `只看板块`；已在 `只看板块` 或 `双图同屏` 时**保持原显隐模式不变**，只更换板块 K 线图代码（并退出参考行业对照态）。
3. **本批贡献与过程极值**：每腿一行收益贡献条与贡献百分比，底部显示合计 `合计 X%（按建仓金额加权 / 等权）`（标明本批汇总权重口径）以及过程极值 `峰 +X% / 谷 -Y%`。
4. **「当时选股参考因子」卡（`FactorCard`）**：放在左栏最下方，**参考日期取当前聚焦腿的建仓日 `buyDate`**（无聚焦腿而看板块时取本批建仓日）；优先展示该标的在参考日的策略自报 `factors`（持仓因子优先、候选因子次之）与 `statusNote`，未提供自报因子时回退展示按参考日及之前行情计算的通用技术指标参考值并注明口径（与按日因子卡同一组件与规则，不会混进技术指标库）。

**显隐三态与 K 线上方外层工具栏**：

- 批次模式默认 `只看个股`（`batchKViewMode` 初始为 `'stock'`）。K 线上方外层工具栏从左到右为：
  - `只看个股` / `只看板块` / `双图同屏`（**仅有板块来源时显示**；无板块来源时强制 `只看个股` 且不显示三态按钮）；选 `双图同屏` 时出现排列切换 `左右并排`（默认）/ `上下排列`。
  - `隐藏卖后走势` 勾选框（规则见 6.3，只截个股图）。
  - `复位批次视野` 按钮（`data-testid="batch-reset-window"`）：把所有批次 K 线恢复到当前批默认窗口（见 7.5/7.6）。
  - `参考行业` 开关按钮（`data-testid="btn-ref-sector"`，**仅在能解析到参考行业代码时出现**）：开启时把板块图切为该参考行业代码并切到 `双图同屏`（个股 + 参考行业）；关闭时恢复本批主线板块并切回 `只看个股`。**主图区始终最多同时 2 张 K 线图，绝不会出现第 3 张参考行业图**；切换批次、点腿卡或点板块 chip 会自动退出参考行业对照态。

**按日期浏览模式（左栏与显隐三态原逻辑完整保留）**：

**自适应层级与显隐三态**：

- 根据策略提供的数据自动识别两层：`sector`（板块层）与 `stock`（个股层）。当板块与个股两层都存在时，K 线上方出现显隐切换条：
  - **`只看个股`（默认）**：只显示焦点个股 K 线（上方标注 `当前个股：名称（代码）` 与 `持仓中` 蓝标或 `当日未持仓` 橙标）；
  - **`只看板块`**：只显示焦点板块 K 线；
  - **`双图同屏`**：同时显示个股与板块两张 K 线，并出现排列切换按钮 `左右并排`（默认）/ `上下排列`。
- 在「只看个股」模式下点击左栏板块行：只更新焦点板块选择，**不会强行把视图切成板块 K 线**（避免打断看个股节奏）；切到「只看板块」或「双图同屏」时正常显示板块。
- **纯个股策略（无板块层）**：展示个股 K 线，左栏额外提供 `+ 展开所属行业参考对照` 按钮。展开后并排显示该股 `sectorCode`/`ind_code` 对应的行业板块 K 线，并明确标注 `参考 · 所属行业（非策略选择）`；若该股未提供所属行业映射则给出说明提示。
- **纯板块策略（无个股层）**：自动按日期浏览，直接展示板块 K 线（默认视图自适应为板块）。
- **纯净值策略（无持仓/成交/候选）**：自动按日期浏览，左栏显示数据说明卡，右侧展示 `市场参考 · 沪深300（非持仓标的）` K 线，仍可拖动时间轴看各日市场环境与账户收益变化。

**左栏各卡片（按日期浏览）**：

1. **板块选择**：有 `sectorScores` 时显示「打分 Top5」（按 `<= 当日` 最近打分日的分数排名，显示 `#名次`、分数与持仓板块的 `配置` 标签），并补充未进 Top5 但当日持仓涉及的板块；无打分榜时显示持仓板块、个股所属行业与当日候选板块。
2. **个股选择**：
   - `当日持仓`：显示名称、代码、当日 `statusNote` 橙色标签（如「明日拟卖」，随日期变化显示当日最新状态），右侧显示按当前价与 `costPrice` 计算的持仓浮盈百分比（或权重）；
   - `当日候选`：显示候选排名 `#rank`、名称、代码与 `score` 分数；
   - 点击任意一行即聚焦对应个股（若该股有 `sectorCode` 也会同步焦点板块）。
3. **当日事件**：列出当天 `events`（买入红色左边条、卖出绿色、分红金色、其它蓝色），含代码的事件可点击代码按钮直接聚焦该标的。
4. **「当时选股参考因子」卡（独立于指标库）**：
   - 单独展示**当前焦点标的在回放当日**的策略自报 `factors`（持仓因子优先，候选因子次之）与 `statusNote` 标签；若标的当日无持仓但曾被选中（例如点选过的个股在卖出后），依然保留焦点并更新卡片，出现「当日未持仓」提示。
   - 若策略未提供自报因子，回退展示按回放日及之前行情计算的通用技术指标参考值，并在卡片底部注明「未提供策略自报因子，当前为按行情计算的通用技术指标参考值」。
   - 回放播到持仓不变但 `factors`/`statusNote` 发生变化的日期，卡片显示**当日最新值**而非首次持仓日的旧值。
   - **因子卡不混进技术指标库**：指标库里只有经典技术指标，不会出现选股因子条目。

### 7.5 K 线工具栏：MA/EMA/BOLL、复权与参数

两种模式的 K 线**100% 复用同一套自绘 `KlineChart` 组件**，卡内工具栏与交互完全一致（最多同时 2 张图）。每张 K 线卡片顶部工具栏（自左向右）：

- **名称与代码**：当前标的名称（代码），聚焦时左侧显示 `● 已聚焦`。
- **复权方式**（仅个股有，板块固定不复权）：`不复权`（默认 `raw`）/ `前复权`（`qfq`）。买卖点与成本线价格会同步按所选复权口径折算。
- **主图叠加开关与白名单**：主图只允许叠加 `MA`、`EMA`、`BOLL` 三个指标（直选 chip 切换，默认开启 `MA`），每个 chip 右侧有 `⚙` 按钮打开参数弹窗：
  - `MA`（均线）：默认周期 **`5, 10, 20, 60`**（`周期1`~`周期4` 均可改）；
  - `EMA`（指数均线）：默认周期 **`12, 26, 50`**；
  - `BOLL`（布林带）：默认 `周期 N = 20`、`倍数 K = 2`（中轨为 N 日均线，上下轨为中轨 ± K 倍样本标准差 ddof=1）。
  - 指标标签文字随参数自动更新（例如把 MA 周期改为 5/20 后，图例显示 `MA5`、`MA20`）。
- **平移/缩放/复位按钮**：`◀`/`▶` 向左/向右平移 10 根 bar（受遮罩与 `maxVisibleDate` 右端上限约束）、`－` 缩小（窗口扩大）、`＋` 放大（窗口缩小）、`复位视野`（按日期浏览模式恢复 `span=110, shift=0, yPan=0`；按批次复盘模式回到当前批默认窗口），右侧显示当前 `窗口 N 根`。
- **副图舞台高度下拉**：`紧凑 200px` / `标准 290px`（默认）/ `宽松 420px`（控制按日期浏览模式副图整体舞台高度；批次模式副图按显示个数自适应，见下方说明；**主图高度固定 `290px`**）。
- 指标图例上的单线开关：点击图表顶部/副图标题旁的单条指标图例标签（如 `MA60`、`DIF`）可单独隐藏/显示这一条线（隐藏时图例保留并置灰，不画对应折线）。
- 偏好记忆：各 K 线实例的主图叠加开关、单线显隐、指标参数、副图组合、舞台高度与复权方式会通过会话缓存与 `localStorage` 自动记忆，来回切换日期/标的后不丢失（隐私模式等写入失败会自动忽略）。
- **按批次复盘模式的默认窗口与区间色带**：
  - **默认窗口**：切批或点选腿/子条后自动应用当前批初始窗口——起点约为本批建仓日前 **6 根**交易日 bar（`buyIdx - 6`），终点默认到批末后 **5 根**（勾选「隐藏卖后走势」或受遮罩限制时收到聚焦腿结束位置/可视右端上限），且不超出 `maxVisibleDate` 与数据范围；手动缩放平移不会被无关刷新覆盖。
  - **区间色带与游标线**：个股主图上画出本批区间（浅蓝填充 + 蓝色虚线框，标 `本批`）、当前聚焦腿持有期（亮蓝半透明色带）以及提前卖出后至批末的「已离场」灰段（仅提前离场且间隔足够画标签时标 `已离场`）；板块图只画本批区间框。**批次模式不画按日模式的单日游标线**（`hideDayCursor`），十字线与数值读数只在鼠标悬停在可视 K 线上时出现；按日期浏览模式仍画当日游标线。
  - **副图自适应与首屏表现**：批次模式副图舞台按当前显示副图个数自适应（`20 + N × 100`px：`N=1` 时单 MACD 副图总高 120px，`N=0` 时为 56px 提示条；钉住第 2/3 个副图时自动加高保证每格清晰，不随舞台高度下拉改变）。为优先完整展示时间轴泳道，轨道 `max-height` 为 **200px**（可完整露出前 3 条泳道，KPI 第 6 卡为「批次前 → 批次后金额」）：1440×900 首屏在展开时间轴时可完整看到 **主图（290px）与副图 Tab**，MACD 副图紧随其下向下延伸，往下滚动约 100px 即可看全副图；按日期浏览模式主图与副图舞台仍为固定 290px（下拉可调）不变。
  - **个股中文名标题**：K 线标题与按日模式「当前个股」行的名称在行情源未给中文名时，依次从本方案持仓/候选/成交/事件里的名称、行情库 `stock_basic` 表（仅 `type=1` 股票）补齐；若名称仍等于代码则只显示一次代码（不会出现 `600519（600519）`）。

### 7.6 聚焦滚轮规则、键盘快捷键与副图钉住（最多 3 格）

**K 线聚焦机制、左键拖拽与滚轮规则**（两种模式通用；滚轮规则用于防止在页面上滚动鼠标时误改 K 线）：

- **聚焦方式**：点击某张 K 线卡片任意位置即聚焦该卡（标题栏出现 `● 已聚焦`、边框高亮）；在 K 线主图按下左键也会自动聚焦该卡。同一时间只聚焦一个目标（时间轴或某张 K 线卡）。
- **左键二维拖拽平移（任何时刻可用，无需预先聚焦）**：在主图上按住鼠标左键即可**上下左右同时拖拽平移**（横向改日期窗口位置，纵向改主图 `yPan`），拖拽平移同样受遮罩与 `maxVisibleDate` 右端上限保护。按下瞬间会冻结 SVG 字符串避免节点重建吞掉点击，鼠标位移超过 **`4px`** 后解除冻结实时刷新视图；未超过 `4px` 的普通点击照常触发图例、副图标题按钮等原生 `click`，不会被拖拽吞掉。
- **未聚焦时的滚轮**：鼠标悬停在未聚焦的 K 线主图上滚动滚轮（**包括 `Ctrl`/`⌘` + 滚轮**），**直接 `return`，不 `preventDefault`**——页面正常滚动/浏览器默认缩放行为不被拦截，K 线的 `span`、`shift`、`yPan` 均不改变。
- **聚焦后的滚轮**（弹窗/抽屉打开时挂起）：
  - `Ctrl`（或 `⌘`/`metaKey`）+ 滚轮：**以鼠标所在水平位置为锚**缩放 K 线窗口 `span`，范围夹紧在 **`[15, 600]` 根**，初始值 **`110`**；
  - 横向分量占主导的滚轮（`|deltaX| > |deltaY|`）或按住 `Shift` 纵向滚动（此时把 `deltaY` 作为横向位移）：**横向平移**窗口（修改 `shift`，`dBars = round(dx/10)` 至少为 ±1 根）；
  - 其余普通纵向滚轮（`deltaY`）：**只改主图纵向平移 `yPan`**（按 `deltaY * 0.005` 累加，夹紧在 **`[-3, 3]`**），不改变日期窗口、不改变副图。
- **聚焦后的键盘快捷键**（无弹窗、焦点不在输入框时）：
  - `+`（或 `=`）：放大，窗口 `span` 缩小为 `0.8` 倍；
  - `-`（或 `_`）：缩小，窗口 `span` 扩大为 `1.25` 倍；
  - `0`：一键复位视野——按日期浏览模式恢复 `span = 110, shift = 0, yPan = 0`；按批次复盘模式回到当前批初始默认窗口（与外层 `复位批次视野`、卡内 `复位视野` 一致）；
  - `Esc`：退出 K 线聚焦（不触发全局切批/切日）。
- **退出聚焦的三种方式**：按 `Esc`；点击卡片外部区域（点击弹窗内部或下拉浮层不会误触发退出）；点击其它卡片把聚焦转移过去。

**副图 Tab：单显、圆点钉住与移除（唯一显隐状态 `viewSubs`）**：

- 所有副图显隐只由一个状态 `viewSubs`（当前显示中的副图 id 列表）驱动，长度保持 **1 ~ 3**，最多同屏显示 **3 格副图**（只有已添加列表本身为空时才允许没有副图；删掉最后一个正在显示的副图时若还有其它已添加副图会自动保留第一个）：
  - **点 Tab 文字（如 `MACD`、`VOL`）= 单显**：`viewSubs` 变成仅含这一项（自动收起其它副图）；
  - **点左侧圆点 `●` / `○` = 钉住/取消钉住**：把该副图加入或移出 `viewSubs` 同屏对比。钉住新的副图时若超过 3 个，自动挤出最早加入的那个（始终最多 3 格，舞台总高度不随钉住数量膨胀，每格平分舞台高度）；当只剩 1 个显示项时，点圆点不会把它删成空白；
  - **点 `×` = 从已添加 Tab 列表中移除该副图**；
  - 副图标题栏内也提供该副图的「单显 / 参数 / 移除」快捷操作。
- **默认副图组合**：
  - 普通个股卡：已添加列表默认 `[VOL, MACD]`，默认显示 `MACD`；
  - 有板块打分的板块卡：已添加列表默认 `[板块排名(brank), VOL, MACD]`，默认显示 `板块排名`。
- **`+ 副图指标` 指标库弹窗**：支持按名称/简称/描述关键词搜索与分类筛选（`全部` / `量能与换手` / `摆动与强弱` / `波动与振幅`，板块卡且存在板块打分时多出 `板块自身指标` 分类）。点击**未添加**（标 `+ 添加`）的指标卡片＝把该指标加入已添加列表并**立即单显**（内部调 `addSubId`，`viewSubs = [id]`）；点击已标 **`✓ 已添加`** 的卡片＝调 `removeSubId` **把该指标从已添加列表与当前显示中移除（不是单显）**。想让已添加指标单显或调整多副图并存，按上方副图 Tab 文字、左侧圆点（`pin-sub-*`）或副图标题栏「单显」的既有规则操作即可。
  - **指标库共 17 项经典技术指标**：15 项通用指标 + 2 项板块专属指标。15 项通用指标包括 3 项主图叠加（`MA` 均线、`EMA` 指数均线、`BOLL` 布林带）和 12 项通用副图指标（`VOL` 成交量、`AMOUNT` 成交额、`TURN` 换手率、`MACD`、`KDJ`、`RSI`、`WR` 威廉指标、`CCI` 顺势指标、`BIAS` 乖离率、`ATR` 真实波幅、`ATR%` 波动率、`AMPLITUDE` 日振幅）；2 项板块专属副图指标为 **`板块打分`（`bscore`）** 与 **`板块排名`（`brank`）**（仅在当前为板块且报告含 `sectorScores` 时出现）。
  - 常用默认参数参考：`VOL` 均量周期 5；`TURN` 均值周期 5；`MACD` 快线 12 / 慢线 26 / 信号 9（柱值 `2*(DIF-DEA)`，正红负绿）；`KDJ` N=9、K/D 平滑 3/3；`RSI` 14（参考 30/70）；`WR` 14（参考 -20/-80）；`CCI` 14（参考 ±100）；`BIAS` 20；`ATR` 14；`ATR%` 14。均线/布林带参数见 7.5 节。
  - 指标线颜色按固定顺序使用 `#338ced`、`#e76624`、`#00a888`、`#d28e05`（色盲可辨，不循环复用）。

### 7.7 收益总览与成交明细跳转（以及弹窗快捷键隔离）

- **「收益总览」弹窗**：
  - **方案对比表**：横向对比所有方案的 `metrics`（自定义指标标签自动对齐成列；若都没给 `metrics` 则显示各方案说明）。**点击任意方案行即可切换当前激活方案并关闭弹窗**（当前方案标注「（当前）」）。表格上方明确标注盲测硬截止日 `dataEndDate`。
  - **当前方案净值走势**：蓝色折线为策略净值（`equity / initCash`），灰色折线为沪深300 归一净值（如有），下方标注全段起止日期 `startDate ~ endDate`。
  - **分年度收益表**：按自然年统计年度区间收益（年末/年初权益 - 1）与年末权益。
  - **口径备注**：列出全局 `notes`（如单位净值虚拟本金折算说明、离线候选截断说明）与当前方案 `notes`。
- **「成交明细」抽屉（右侧 Drawer）**：
  - 表格列：代码、名称、买入日、卖出日（未平仓显示 `持有中`）、买价、卖价、净盈亏（正红负绿）、原因（`exitReason` 卖出原因）；分页展示（支持按代码/名称/板块搜索、年份、卖出原因与盈亏方向筛选）。未平仓交易（含因盲测截断导致 `sellDate` 被置空的交易）的「看卖点」按钮自动禁用。
  - **「看买点」「看卖点」在按日期浏览模式**：自动关闭抽屉、暂停播放，将回放游标跳到 `buyDate` 或 `sellDate`（若该日期不在 `daily` 中则取最近一个不晚于该日期的交易日 `indexAtOrBefore`），聚焦对应个股 K 线：`只看板块` 自动切回 `只看个股`，`只看个股`/`双图同屏` 保持原显隐模式，同时同步焦点板块。
  - **「看买点」「看卖点」在按批次复盘模式**：**保持批次模式、不切回按日视图**。点击后**关闭抽屉**，定位该笔交易**所属的批次与对应腿**（优先按交易 `id` 精确匹配，找不到时依次回退 `code + buyDate + sellDate + buyPrice` 匹配、建仓日匹配），**强制切到 `只看个股`** 并聚焦对应个股与该腿，同时选中该批；若实在找不到对应批次，则关闭抽屉并在时间轴区显示「未找到对应交易批次」提示，不改变当前模式与选择。
  - **「跳转当日」按钮（事件表）**：当方案无成交记录、抽屉改展示买卖事件表（`日期`/`方向`/`代码`/`说明`/`操作`）时提供。按日期浏览模式跳到该事件日期的单日游标；**按批次复盘模式**优先定位 `buyDate` 恰好等于该日的**当天建仓批次**，其次定位**持有区间覆盖该日的批次**，选中该批第 1 腿并关闭抽屉——**不强制修改** `只看个股` / `只看板块` / `双图同屏` 显隐模式；若该日不属于任何批次持有期，显示提示「YYYY-MM-DD 不属于任何批次持有期」。
- **弹窗与浮层快捷键隔离**：当「收益总览」「成交明细」「数据与数据源」「指标库」「参数设置」「沪深300 K 线」等任何 `Modal` 或 `Drawer` 打开时（以及批次时间轴多批候选小浮层打开时，统一计入 `OverlayContext`），底层快捷键（`T`、两种模式的 `←`/`→` 切批/切日、`↑`/`↓` 批内换股、`+`/`-`/`0`、K 线滚轮手势）全部挂起；按一次 `Esc` 只关闭最上层弹窗/抽屉，不会顺手改变回放日期、批次、K 线 span 或扰乱底层 `focus` 状态，关闭后快捷键恢复正常。

---

## 8. 离线分享（zip）

### 8.1 导出命令与两种方式

离线导出的产物**始终是一个离线目录**，由你自行压缩成 **zip** 发给别人；**不提供 `--single-file` 单文件 HTML**。

**方式一（推荐，纯导出、默认不弹窗、不启动服务）**：使用 `build` 子命令

```bash
# input 可以是标准 run 目录，也可以是原始 payload JSON 文件（会自动先规范化再导出）
back-render build /Users/admin/.back-render/runs/20261229-035000-a1b2c3

# 指定离线输出目录、精简范围、额外股票等
back-render build /path/to/runDir --out /tmp/my-offline-site

# 默认输出目录是 <runDir>-offline（例如 /path/to/runDir-offline）；
# 导出完成后想直接打开看看效果，显式加 --open：
back-render build /path/to/runDir --open
```

注意 `build` 与 `open` 的 `--out` 含义不同：
- `back-render build <input> --out <dir>`：`--out` 是**离线站点目录**（默认 `<runDir>-offline`）。
- `back-render open ... --offline --offline-out <dir>`：离线站点目录由 `--offline-out` 指定（默认 `<runDir>-offline`）；`open` 的 `--out` 若使用则仍是标准 run 目录路径。`open --offline` 未加 `--no-open` 时会直接用浏览器打开 `file://.../index.html`。

**方式二：在 `open` 时顺带导出离线站点**

```bash
# 从 JSON/CSV 规范化生成 run 的同时导出离线站点（默认会打开离线页；批量场景加 --no-open 防弹窗）
back-render open report.json --offline --no-open
back-render open --nav nav.csv --trades trades.csv --offline --offline-out /tmp/offline-share --no-open
```

`build` 子命令选项：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `<input>`（位置参数） | 必填 | 标准 run 目录或原始 payload JSON 文件（也兼容传入已注册的 runId，查找规则同 `open`） |
| `--out <dir>` | `<runDir>-offline` | 离线站点目录精确路径（须不存在或带本工具离线标记的目录） |
| `--open` | 不打开 | 导出完成后用浏览器打开 `index.html`（默认只输出路径不弹窗） |
| `--positions-only` | 关闭 | 精简包：只导持仓与成交个股（板块也仅保留持仓/成交涉及的板块） |
| `--max-offline-stocks <n>` | `1500` | 个股导出数量上限（正整数，持仓/成交个股不受此上限挤掉） |
| `--include-codes <codes>` | 无 | 额外强制包含的个股代码，逗号分隔（如 `600519,000001`） |
| `--data-sources-file <json>` | 无 | 本次离线导出临时使用的数据源配置 JSON（不改原 run manifest） |
| `--json` | 关闭 | stdout 输出 `{"siteDir","indexHtmlPath","exportedStocks"}` |

离线导出过程**需要本机数据源可读**（用于拉取各标的 K 线与全市场/主板市场宽度并同步预热写入 `data/market_<fileKey>.js`），**不会启动常驻 HTTP daemon**。若首次针对某段日期冷算 baostock 市场宽度缓存，可能需要几十秒，终端 stderr 会打印 `离线市场数据预热 <方案>: 200/484` 之类的进度；如果配置了 DuckDB `stocks`，这段全段聚合会快很多。缺失行情的标的会跳过并在 stderr 打印 warning，不会中断整个导出。

### 8.2 默认打包内容与统一日期窗口

**默认（全量）离线包包含**：

- **个股 K 线**：全部持仓与成交个股（一定保留）+ 各方案候选与事件中出现过的个股（按在候选/事件中出现的频次从高到低补入，直到达到 `--max-offline-stocks` 默认 `1500` 只的总上限；触发上限时低频候选被截断，stderr 给出提示并写入 `manifest.notes`）+ `--include-codes` 指定的个股。
- **板块 K 线**：`sectorScores.codes` 中的全部板块 ∪ 持仓、候选、事件里出现的板块代码。
- **指数 K 线**：始终包含 **沪深300（`sh.000300`）** 与 **上证（`sh.000001`）** 两个指数。
- **`--positions-only` 精简包**：个股只包含持仓与成交个股（不导未持仓候选股、忽略 `--max-offline-stocks` 限额逻辑）；板块只保留持仓与成交涉及的板块（不含 `sectorScores.codes` 里未涉及的全部打分板块）；上证与沪深300 两个指数依然保留，保证复盘主图与收益对比不缺基准。

**统一日期窗口与文件格式**：

- 所有标的共享同一条全局交易日轴：**`[startDate - 320 日历日, dataEndDate]`** 区间内的交易日（以沪深300 交易日序列并上自带覆盖 K 线日期生成，再过滤 `<= dataEndDate`）。往前多带 320 个日历日是为了让回放首日之前的均线、MACD 等指标也有足够预热数据，同时严格不越过 `dataEndDate`。
- 每标的存为一个紧凑 `data/kline/<kind>_<code>.js` 普通脚本（`<script>` 动态插入加载，非 module），把 7 个字段四舍五入到 4 位小数存成固定顺序的 7 元组：
  `[open, high, low, close, volume, amount, preclose]`
  放入 `rows` 数组，与全局 `window.__BR_KLINE_DATES__`（在 `data/kline_dates.js` 中）**严格等长对齐**（该标的停牌或无行情的交易日槽位为 `null`）。板块若带打分序列，另附按日期对齐后的 `extra.score` / `extra.rank`。
- 离线索引 `klineIndex` 写在 `data/meta.js` 的 manifest 中。前端想看某只标的时**先查 `meta.klineIndex`** 确认存在再插入 `<script src="./data/kline/...">`：包里没导出的候选股显示友好空态提示，**绝不发出 404 的 script 请求**。
- 离线目录完整结构（除 `index.html` 和 `data/` 外无其它外部依赖）：

```text
<离线目录>/
  index.html                     # 内联 IIFE JS + 内联 CSS，含 <meta name="back-render-site" content="1">
  data/
    meta.js                      # window.__BR_META__（含 klineIndex）
    kline_dates.js               # window.__BR_KLINE_DATES__（全局交易日轴）
    daily_<fileKey>.js           # 各方案净值序列（window.__BR_DATA__）
    positions_<fileKey>.js
    candidates_<fileKey>.js
    events_<fileKey>.js
    trades_<fileKey>.js
    market_<fileKey>.js          # 各方案完整市场宽度数据（已预热）
    kline/
      stock_<code>.js            # 个股 7 元组 K 线
      board_<code>.js            # 板块 7 元组 K 线（含打分/排名 extra）
      index_sh.000300.js         # 沪深300 / 上证等指数 K 线
      ...
```

### 8.3 压缩成 zip 分享与体积参考

导出完成后压缩成 **zip** 发给同事/朋友，对方**完整解压后双击目录里的 `index.html`** 即可用浏览器复盘（`file://` 打开，无需任何本地服务）。

macOS 推荐命令行压缩方式（保留顶层文件夹、避免带 `__MACOSX` 资源叉垃圾文件）：

```bash
# <siteDir> 为 build 输出的离线目录路径，例如 /tmp/demo-mb-site
ditto -c -k --sequesterRsrc --keepParent /tmp/demo-mb-site /tmp/demo-mb-site.zip
```

也可以使用系统自带右键「压缩」或 `zip -r share.zip <siteDir>`。提醒对方**一定要完整解压整个文件夹**，不要只把 `index.html` 单独拖出来双击（它依赖同级的 `data/` 目录）。

**体积与标的数量、时间跨度的关系**：

紧凑 7 元组格式下单标的体积与「交易日槽位数」近似成正比。下面把**本仓库真实实测数据**与**更长跨度的估算量级**分开列出（估算部分不是本次实测结果，仅供评估分享大包时参考）：

**（A）本仓库真实样例实测（2026-12-29 实测，`examples/export_mb_replay.py` 导出的 mb 2022–2023 双方案复盘）**

- 回测区间：`2022-01-04` ~ `2023-12-29`（484 个交易日），脚本默认 `--data-end-date 2023-12-31` 经 `min` 截断后实际 `dataEndDate = 2023-12-29`，初始资金 2 万元，含 `P3`/`P1` 两个方案。
- 离线 K 线全局日期轴：`2021-02-18` ~ `2023-12-29`（`startDate - 320` 日历日起算的首个交易日到 `dataEndDate`，共 699 个交易日槽位）。
- 实测体积（`du -sh`）：

| 产物 | 内容规模 | 未压缩目录 `du -sh` | `ditto -c -k` zip `du -sh` |
| --- | --- | --- | --- |
| 标准 run 目录 `demo-mb-run` | manifest + P3/P1 五类数据 JSON | **1.3M** | — |
| 默认全量离线目录 `demo-mb-site` | 共 453 个非空 K 线文件：362 只个股 + 89 个板块 + 2 个指数；`data/kline` 未压缩约 16.6 MB（个股 `.js` 平均约 34 KB/只），另含约 1.0 MB 自包含 `index.html` | **19M** | **7.4M**（约 7.41 MB） |
| `--positions-only` 轻量目录 `demo-mb-site-light` | 共 364 个 K 线文件（该策略两年持仓+成交个股本身就有 362 只，精简主要省掉未持仓候选与额外打分板块） | **15M** | **5.7M** |

**（B）跨更长年份（如 9 年）与全市场候选大包的量级估算（参考值，非本次实测）**

- 单标的紧凑 7 元组文件随交易日数近似线性增长：按上面 2.9 年（699 个槽位）平均约 34 KB 外推到 9 年（约 2200–2400 个交易日槽位），单标的未压缩大致在**数十至一百多 KB（百 KB 量级）**。
- 因此一个 **9 年跨度、接近 `--max-offline-stocks` 默认上限（1500 只）候选的全量大包**，未压缩通常是**几十 MB**量级（典型如 **50MB 上下**，标的越多、上市越久越大），zip 压缩后通常是**十几到二十几 MB**量级（典型约 **18MB** 上下）。这远小于早期非紧凑原型常见的 164MB 量级。
- 实际体积随你的回测年份跨度、持仓+成交个股总数、候选股丰富度及 `sectorScores.codes` 板块数变化。想压小包最直接的手段：
  1. 调低 `--max-offline-stocks`（如 `300` 或 `500`，持仓/成交个股依然全保留，只裁低频候选）；
  2. 用 `--positions-only` 做只复盘持仓操作的精简小包；
  3. 缩短回测起止跨度（前置 320 日历日固定，跨度越长每个标的行数越多）。

---

## 9. 运维命令与 FAQ

### 9.1 常用运维命令

| 命令 | 作用与行为说明 |
| --- | --- |
| `back-render runs [--json]` | 列出可发现的全部回测记录：扫描当前 `runsDir` 下所有一级子目录，并合并注册表 `<cacheDir>/runs-index.json` 中记录的目录（按最近打开时间排序）。文本模式一行一个，依次输出 `runId`、`title`、`N个方案`、起止日期、`截止<dataEndDate>`、`runDir`；没有记录时输出 `（暂无回测记录）` |
| `back-render open <runId>` | 按 runId 查找并打开已注册（或位于默认 `<runsDir>/<runId>`）的回测记录：先查 `<runsDir>/<runId>`，再查注册表索引。找到后确保 daemon 运行、刷新服务端缓存并打开浏览器。它**直接复用已落盘数据**，不会重新规范化，也不接受 `--col-map` 重新映射 |
| `back-render open-run <runId>` | 与按 runId 打开类似，但**强制只按 runId 查找**（绝不会把参数当成本地文件路径）。支持 `--no-open`（只查找/注册不打开）、`--no-browser`（不弹浏览器）、`--json` |
| `back-render build <input>` | 导出可 zip 分享的离线静态站点目录（详见第 8 节） |
| `back-render serve [--port <n>]` | **前台**启动本地 HTTP 服务（一般不用手动跑，`open` 会自动拉起后台 daemon）。只监听 `127.0.0.1`；起始端口取 `--port` > `config.json` 的 `serverPort` > 默认 `18765`，被占自动顺延最多 20 个端口。`Ctrl+C` 停止 |
| `back-render stop [--json]` | 停止**当前 `BACK_RENDER_HOME` 环境**的后台常驻 daemon。会先核对 PID 命令行确为 `dist/cli.js ... --daemon-child --br-home <本home>`，再发带 token 的 `/api/shutdown` 请求并最多等待 5 秒退出，超时才补 `SIGTERM`；绝不误杀身份不明的进程。支持幂等重复执行（见下） |

`stop` 幂等行为实测：没有运行中的后台服务时执行 `back-render stop`，退出码为 `0`，输出 `没有运行中的 back-render 后台服务（或已清理陈旧状态）`（加 `--json` 则输出 `{"stopped":false,"ok":true}`），可以安全地在脚本清理步骤里反复调用。

后台日志与状态文件位置（都在 `cacheDir` 下）：

- **后台日志**：`<cacheDir>/server.log`——默认环境为 `~/.cache/back-render/server.log`；设了 `BACK_RENDER_HOME=<dir>` 时为 `<dir>/cache/server.log`。daemon 启动失败或超时时，CLI 抛出的中文错误信息会自动附带 `server.log` 末尾 20 行方便定位。
- **daemon 元信息**：`<cacheDir>/server.json`（记录 `pid`、`port`、`token`、`home`、`startedAt`）。后台服务正常启动/停止时自动维护，异常退出留下的陈旧 `server.json` 会在下次 `open`/`stop` 时自动识别清理。
- **其它文件**：`<cacheDir>/runs-index.json`（run 注册表）、`<cacheDir>/market_cache.sqlite`（共享市场宽度缓存库）、`<cacheDir>/server.lock`（多进程并发拉起 daemon 时的短时启动锁，超过 30 秒的陈旧锁会自动回收）。

### 9.2 常见问题 FAQ

**Q1：DuckDB 文件锁被 `hithink-finance` 同步占用，报 lock / database is locked 怎么办？**

- **原因**：`hithink-finance` 在后台同步行情时会持有 DuckDB 文件的写锁。即使 `back-render` 使用 `access_mode: 'READ_ONLY'` 只读打开，DuckDB 单写者文件锁机制仍会阻止并发打开。
- **工具内置的自动处理**：DuckDB 驱动识别到锁冲突类错误（`lock`/`conflict`/`in use`/`locked` 等）时会自动做有限退避重试（最多额外重试 3 次，间隔约 200ms / 500ms / 1000ms），短暂瞬时占用通常能自动恢复。
- **重试仍失败时的处理办法**（此时报错为明确中文提示：`DuckDB 正在被 hithink-finance 同步写入占用，请稍后重试，或在配置中切回 baostock-sqlite`）：
  1. **稍后重试**：等 `hithink-finance` 的同步任务结束后再执行 `open` 或 `build`。
  2. **临时切回 baostock SQLite 个股源**（离线导出推荐，用 `--data-sources-file` 不影响原 run 已固化的配置）：
     ```bash
     cat > /tmp/use-baostock.json <<'EOF'
     {
       "stocks": { "type": "baostock-sqlite", "path": "/Users/admin/WorkSpace/baostock_data/data/baostock.db" }
     }
     EOF
     back-render build /path/to/runDir --data-sources-file /tmp/use-baostock.json
     ```
     在线 `open` 重新规范化时也可用 `--data-source 'stocks=baostock-sqlite:/Users/admin/WorkSpace/baostock_data/data/baostock.db'` 覆盖。切回 baostock 源后的市场宽度预热差异：**在线模式**下 baostock 源在后台分块预热（`partial` 期间页面先显示已算好的部分并每 1.5 秒自动刷新补齐，市场条短暂显示「市场数据补齐中…」）；**离线 `build`** 则是同步预热，等全部市场宽度算完写入 `data/market_*.js` 后才输出完整离线包（所以 `build` 耗时会比 DuckDB 源长一些）。
  3. **分享给别人时用离线 zip**：离线包已经把行情和市场宽度全部预取到 `data/*.js` 里，对方打开时完全不需要碰你的 DuckDB 或 SQLite。
- 顺带说明：如果是个股 SQLite 源在其它进程短暂写 WAL 时返回 `SQLITE_BUSY`/`database is locked`，离线导出器内置了最多 5 次的有限退避重试（间隔 `200ms * 第几次`）。

**Q2：默认 SQLite 路径不存在，启动或打开时报错怎么办？**

- **报错形态**：`数据源文件不存在（baostock-sqlite）：/Users/admin/WorkSpace/baostock_data/data/baostock.db，请在配置文件 dataSources 中修改路径`（板块库或 DuckDB 路径不存在时提示对应角色与路径）。
- **设计原则**：工具检测到配置路径不存在会直接报中文错误提示你改配置，**不会静默乱猜其它同名数据库文件**，以免串库出错。
- **修改方式（按场景三选一）**：
  1. **持久改默认配置（推荐）**：编辑全局配置文件 `~/.config/back-render/config.json`（如果设置了 `BACK_RENDER_HOME`，则编辑 `<BACK_RENDER_HOME>/config.json`）里的 `dataSources` 路径（格式见第 5.3 节）。若 daemon 已在运行，先 `back-render stop` 再重新 `open`，让它加载新配置。
  2. **单次命令临时指定**：传 `--data-source 'stocks=baostock-sqlite:/你的实际路径/baostock.db'` 或 `--data-sources-file /path/sources.json`。
  3. **已生成 run 打开时改路径**：如果该 run 的 `manifest.json` 里已经写入了 `dataSources`（固化优先级高于全局 `config.json`），在线打开时你可以直接编辑该 run 目录下 `manifest.json` 的 `dataSources.path` 为你机器上的实际路径（保持 `type` 与路径匹配），然后**必须先执行 `back-render stop` 停止后台服务，再重新 `open`**，新的数据源配置才会生效（后端 `httpServer.ts` 的 `driversCache` 按 `runDir` 缓存驱动连接，刷新 run 列表的接口不会清空驱动缓存，只重新 `open` 复用旧 daemon 时仍会用旧驱动）。或者重新用原始 JSON/CSV 指定正确 `--data-source` 生成新 run（已运行的 daemon 对该新目录尚无缓存驱动，但若改的是已有 runDir 仍需先 `stop`）。

**Q3：端口被占用怎么办？打开的页面端口和我预期不一样？**

- **自动顺延机制**：本工具从起始端口（`--port` 参数 > `config.json` 的 `serverPort` > 默认 `18765`）开始监听，遇到 `EADDRINUSE`（端口被其它程序占用）自动尝试下一个端口，最多连续尝试 **起始端口到起始端口 + 20**（例如默认最多尝试 `18765..18785` 共 21 个端口），全部占用才会报错。
- **看 URL 端口即可**：CLI 输出的地址、Python 返回字典里的 `url` 以及浏览器地址栏里的 `http://127.0.0.1:<实际端口>/?run=...` 就是本次真实监听的端口，以它为准即可，不需要手工对齐 18765。
- **为什么重开没换端口**：同一个 `BACK_RENDER_HOME` 下已经有一个健康的 daemon 在运行时，`open` 会**直接复用**这个后台进程和它的端口（不会重复起进程），实现秒级热启动。如果你刚改了 `config.json` 的 `serverPort` 想让它生效，请先执行 `back-render stop` 停止旧 daemon，再重新 `open`。
- **彻底清理重启**：`back-render stop` 只停当前 `BACK_RENDER_HOME` 的 daemon；如果你之前用默认环境跑过、现在用了临时 `BACK_RENDER_HOME`，要分别对各自环境执行 `stop`。

**Q4：页面报错或怀疑白屏怎么办？**

- 页面顶层有 React `ErrorBoundary` 与 `window` `error` / `unhandledrejection` 监听，出错时会显示中文错误面板（可点「重试」重新渲染）或右下角固定悬浮的 `运行异常 (N)` 折叠角标（点开可查看具体错误堆栈信息），而不是一片空白。
- 若提示「回测数据加载失败」：点击「重新加载」按钮重试；若是刚重建过 `dist/web/index.html`，建议 `back-render stop` 后重新 `back-render open <runId>` 确保后台服务加载了新构建产物。
- 离线文件务必通过完整解压后的 `index.html` 打开，并确认 `data/` 文件夹与它在一起。

**Q5：如何彻底卸载或清理本工具的运行数据？**

```bash
back-render stop                      # 停后台 daemon（若用了自定义 BACK_RENDER_HOME 也对它执行一次）
pnpm unlink --global back-render      # 仅在你执行过 pnpm link --global 时需要
# 按需手动删除以下目录（删除前确认 run 记录不再需要）：
#   ~/.back-render/runs            （默认标准 run 落盘目录）
#   ~/.cache/back-render           （市场宽度缓存、server.log、runs-index.json）
#   ~/.config/back-render          （全局 config.json）
```

清理项目本身只需删除 `/Users/admin/WorkSpace/back_render` 目录（如果做过全局 link 请先 `pnpm unlink --global back-render`）。

---

## 10. 附录：项目脚本与目录结构

### 10.1 `package.json` 脚本与验证

| 脚本 | 实际命令 | 说明 |
| --- | --- | --- |
| `pnpm build` | `tsup && node scripts/build-web.mjs` | 构建 `dist/cli.js`、`dist/prewarm-worker.js` 与自包含内联 `dist/web/index.html` |
| `pnpm typecheck` | `tsc --noEmit` | 全量 TypeScript 类型检查（0 error 通过） |
| `pnpm test` | `vitest run` | 运行 Vitest 单元测试（当前 15 个测试文件、187 个用例） |
| `pnpm test:e2e` | `playwright test` | 运行 Playwright 端到端测试（12 条用例，覆盖在线生命周期、K 线交互、层级显隐、盲测遮罩、离线 `file://` 与弹窗隔离） |

关于 E2E 隔离与浏览器：
- `playwright.config.ts` 会自动创建临时目录设为 `BACK_RENDER_HOME`、设置 `BACK_RENDER_BROWSER_CMD=true`（不弹真实桌面浏览器）与独立的 `serverPort`（默认起始 18871），并在 `globalTeardown` 中关闭测试 daemon、清理临时目录。
- E2E 默认使用本机 Chrome 可执行文件 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`（headless 模式，`workers: 1`）；若你的 Chrome 装在其他位置，设 `BACK_RENDER_CHROME_PATH="/path/to/chrome"` 即可，也可以用 `BACK_RENDER_CHROME_PATH` 指向 Playwright 自带浏览器。
- `e2e/globalSetup.ts` 会在跑 E2E 前自动执行一次构建（无需手工先 `pnpm build`）。

依赖版本说明：`antd` 与 `@ant-design/icons` 使用 `~6.7.5` / `~6.3.4`（锁定在 6.7.x / 6.3.x 次版本内，避免 antd 6 次版本变动带来的样式/组件行为漂移）；`@duckdb/node-api` 固定在 `optionalDependencies` 的 `1.5.4-r.1`。

### 10.2 目录结构一览

```text
back_render/
├── bin/back-render.mjs          # 可执行入口包装器（调用 dist/cli.js）
├── python/replay_helper.py      # Python 零依赖 helper（stdin JSON -> back-render open）
├── examples/
│   ├── export_mb_replay.py      # 真实板块轮动 mb_2w 回测导出示例（只读 pkl）
│   └── generate_fixtures.py     # 合成测试夹具生成（多层 / 纯个股 / 纯板块 / 纯净值 CSV/JSON）
├── scripts/
│   └── build-web.mjs            # Vite 构建 + JS/CSS 内联为单个 IIFE index.html 的自检脚本
├── src/
│   ├── cli/                     # commander CLI 参数、命令分发、stdio/浏览器打开
│   ├── normalize/               # 字段别名/col-map 规范化、单位净值折算、持仓推导、盲测截断落盘
│   ├── datasources/             # baostock SQLite / THS 板块 SQLite / DuckDB 只读驱动与配置优先级
│   ├── market/                  # 市场宽度共享缓存、后台预热 worker 与查询服务
│   ├── server/                  # 本地 HTTP 服务、detached daemon 生命周期、run 注册表、离线站点导出
│   ├── indicators/              # 17 项经典技术指标计算与注册表定义
│   ├── shared/                  # 共享类型、路径解析（BACK_RENDER_HOME）、日期/代码工具
│   └── web/                     # React + antd v6 暗色前端、自绘 SVG K 线、主时间轴、各卡片与弹窗
├── tests/                       # Vitest 单元测试
└── e2e/                         # Playwright E2E 测试与隔离环境配置
```

小提示：如果手头暂时没有真实回测结果，又想先点一点页面看看效果，可以在默认 baostock 数据库存在的前提下生成合成夹具：

```bash
python3 -B examples/generate_fixtures.py --out /tmp/br-fixtures
# 生成 two_layer.json（个股+板块双层）、stock_only_nav.csv / stock_only_trades.csv、
# sector_only.json（纯板块）、nav_only.csv（纯单位净值）等测试输入
back-render open /tmp/br-fixtures/two_layer.json
back-render open --nav /tmp/br-fixtures/stock_only_nav.csv --trades /tmp/br-fixtures/stock_only_trades.csv
```

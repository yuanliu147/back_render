#!/usr/bin/env python3
"""导出真实板块轮动回测（mb_2w_backtest）为 back-render 标准复盘 run。

只读加载 backtest_results.pkl（绝不写主仓任何文件），截取 2022-01-01 至截止日数据，
通过 replay_helper.open_backtest_replay 调用 CLI 规范化落盘。
"""

import sys

sys.dont_write_bytecode = True

import argparse
import json
import pickle
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))

from replay_helper import open_backtest_replay  # noqa: E402

DEFAULT_PKL = (
    "/Users/admin/WorkSpace/quant-trading/sector_rotation_research/"
    "outputs/mb_2w_backtest/backtest_results.pkl"
)
START_DATE = "2022-01-01"


def _clean_dict(d: dict) -> dict:
    return {k: v for k, v in d.items() if v is not None}


def _build_position(p: dict) -> dict:
    factors = {}
    if p.get("peak_pnl_pct") is not None:
        factors["峰值浮盈%"] = round(p["peak_pnl_pct"] * 100, 2)
    if p.get("entry_atr_pct") is not None:
        factors["入场ATR%"] = round(p["entry_atr_pct"] * 100, 2)
    item = _clean_dict({
        "code": p.get("code"),
        "name": p.get("disp_name") or p.get("name"),
        "shares": p.get("shares"),
        "costPrice": p.get("buy_price"),
        "sectorCode": p.get("ind_code"),
        "sectorName": p.get("ind_name"),
        "statusNote": p.get("status_note"),
    })
    item["factors"] = factors
    return item


def _build_event(e: dict, date_str: str) -> dict:
    return _clean_dict({
        "date": date_str,
        "side": e.get("side") or e.get("type"),
        "code": e.get("code"),
        "name": e.get("name"),
        "msg": e.get("msg") if e.get("msg") is not None else "",
    })


def _build_candidate(t: dict) -> dict:
    return _clean_dict({
        "ind_code": t.get("ind_code") or t.get("code"),
        "ind_name": t.get("ind_name") or t.get("name"),
        "rank": t.get("rank"),
        "score": t.get("score"),
    })


def _build_metrics(bt: dict, pid: str) -> list:
    try:
        summ = (bt.get("meta", {}).get("summary", {}) or {}).get(pid, {}) or {}
        perf = (summ.get("perf") or {}).get("全段_2015_2023") or {}
        out = []
        if perf.get("ann_return") is not None:
            out.append({"label": "全段年化(2015-2023)", "value": f"{perf['ann_return'] * 100:.2f}%"})
        if perf.get("max_dd") is not None:
            out.append({"label": "最大回撤(2015-2023)", "value": f"{perf['max_dd'] * 100:.2f}%"})
        if perf.get("calmar") is not None:
            out.append({"label": "卡玛(2015-2023)", "value": f"{perf['calmar']:.2f}"})
        if summ.get("final_equity") is not None:
            out.append({"label": "全段期末资金", "value": f"{summ['final_equity']:,.2f} 元"})
        return out[:4]
    except Exception:
        return []


def _build_plan(bt: dict, pid: str, end_date: str) -> dict:
    res = bt["results"][pid]
    summ = (bt.get("meta", {}).get("summary", {}) or {}).get(pid, {}) or {}
    sub_label = summ.get("label")
    label = f"{pid} {sub_label}" if sub_label else pid

    daily = []
    for s in res.get("daily_snapshots") or []:
        d = str(s.get("date") or "")[:10]
        if not (START_DATE <= d <= end_date):
            continue
        daily.append(_clean_dict({
            "date": d,
            "equity": s.get("equity"),
            "cash": s.get("cash"),
            "mkt_value": s.get("mkt_value"),
            "pos_ratio": s.get("pos_ratio"),
        }) | {
            "positions": [_build_position(p) for p in (s.get("positions") or [])],
            "events": [_build_event(e, d) for e in (s.get("events") or [])],
            "top_ind": [_build_candidate(t) for t in (s.get("top_ind") or [])],
        })

    trades = [
        dict(t)
        for t in (res.get("closed_trades") or [])
        if t.get("buy_date") and str(t["buy_date"])[:10] <= end_date
    ]

    plan = {"label": label, "daily": daily, "trades": trades}
    metrics = _build_metrics(bt, pid)
    if metrics:
        plan["metrics"] = metrics
    return plan


def main() -> None:
    parser = argparse.ArgumentParser(description="导出 mb_2w 板块轮动回测复盘 run（盲测截断）")
    parser.add_argument("--out", required=True, help="精确 run 目录输出路径（传给 back-render --out）")
    parser.add_argument("--open", action="store_true", help="生成后自动打开浏览器（默认只生成文件不弹窗）")
    parser.add_argument("--data-end-date", default="2023-12-31", help="盲测数据截止日，默认 2023-12-31")
    args = parser.parse_args()

    with open(DEFAULT_PKL, "rb") as f:  # 只读二进制打开，绝不写源目录
        bt = pickle.load(f)

    payload = {
        "title": "板块轮动 2 万主板实盘复盘（导出示例）",
        "initCash": 20000,
        "dataEndDate": args.data_end_date,
        "defaultPlan": "P3",
        "badges": ["本金 2 万元", "仅沪深主板", "T+1 开盘成交", "零 2024+ 盲测数据"],
        "byPlan": {
            "P3": _build_plan(bt, "P3", args.data_end_date),
            "P1": _build_plan(bt, "P1", args.data_end_date),
        },
    }

    # --out 与 --run-id 互斥，这里只传 --out 不传 run_id
    res = open_backtest_replay(payload, open_browser=args.open, extra_args=["--out", args.out])
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""生成 Task 12/13 测试与 E2E 验收夹具（仅标准库，日期轴取自真实 baostock 交易日）。"""

import sys

sys.dont_write_bytecode = True

import argparse
import csv
import json
import math
import os
import sqlite3

BAOSTOCK_DB = "/Users/admin/WorkSpace/baostock_data/data/baostock.db"


def load_trade_dates() -> list[str]:
    uri = f"file:{BAOSTOCK_DB}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        conn.execute("PRAGMA query_only=ON")
        rows = conn.execute(
            "SELECT date FROM index_kline_d "
            "WHERE code='sh.000300' AND date BETWEEN '2022-01-01' AND '2023-12-31' "
            "ORDER BY date ASC"
        ).fetchall()
    finally:
        conn.close()
    dates = [str(r[0])[:10] for r in rows]
    if len(dates) <= 400:
        raise RuntimeError(f"baostock 交易日数量异常（仅 {len(dates)} 天）")
    return dates


def build_sector_scores(codes: list[str], dates: list[str]) -> dict:
    # 基准分依次递减且振幅小于分差，保证 881101 始终为 Top1（该板块真实有 K 线）
    values = []
    for k in range(len(codes)):
        base = 90.0 - 10.0 * k
        row = [round(base + 3.0 * math.sin(i / 9.0 + k) + 1.5 * math.cos(i / 4.0 + k * 0.7), 2) for i in range(len(dates))]
        values.append(row)
    return {"label": "板块强度", "dates": list(dates), "codes": list(codes), "values": values}


def _pos(date_str: str, code: str, name: str, shares: int, cost: float,
         sector_code: str, sector_name: str, status: str, factors: dict) -> dict:
    return {
        "date": date_str,
        "type": "stock",
        "code": code,
        "name": name,
        "shares": shares,
        "costPrice": cost,
        "sectorCode": sector_code,
        "sectorName": sector_name,
        "statusNote": status,
        "factors": factors,
    }


def build_two_layer(dates: list[str]) -> dict:
    n = len(dates)
    cross_buy = max(d for d in dates if d <= "2022-12-15")
    cross_sell = min(d for d in dates if d >= "2023-01-05")

    def make_plan(pid: str) -> dict:
        is_p1 = pid == "P1"
        daily = []
        positions = []
        trades = []
        candidates = []
        events = []

        for i, d in enumerate(dates):
            if is_p1:
                eq = round(1_000_000 * (1 + 0.0006 * i) + 12000 * math.sin(i / 8.0), 2)
            else:
                eq = round(1_000_000 * (1 + 0.00095 * i) + 18000 * math.cos(i / 10.0), 2)
            mkt = round(eq * 0.62, 2)
            daily.append({
                "date": d,
                "equity": eq,
                "cash": round(eq - mkt, 2),
                "mkt_value": mkt,
                "pos_ratio": 0.62,
            })

            if is_p1:
                # 600000 从 dates[0] 持到 dates[30]，dates[31] 卖出；第 24 索引因子与状态跳变
                if i <= 30:
                    positions.append(_pos(
                        d, "600000", "浦发银行", 1000, 7.5, "881101", "种植业与林业",
                        "持有" if i < 24 else "明日拟卖",
                        {"强度": 10 if i < 24 else 99},
                    ))
                positions.append(_pos(d, "601318", "中国平安", 500, 45.0, "881157", "证券", "持有", {"强度": 20}))
                if 40 <= i <= 70:
                    positions.append(_pos(d, "002371", "北方华创", 200, 260.0, "881121", "半导体", "持有", {"强度": 55}))
            else:
                # P3 首日第一只持仓为 000001（补零排序后最小），与 P1 的 600000 不同
                positions.append(_pos(d, "000001", "平安银行", 2000, 12.0, "881157", "证券", "持有", {"强度": 30}))
                if i <= 15:
                    positions.append(_pos(d, "600036", "招商银行", 300, 34.0, "881101", "种植业与林业", "持有", {"强度": 25}))
                if 50 <= i <= 90:
                    positions.append(_pos(d, "002371", "北方华创", 100, 270.0, "881121", "半导体", "持有", {"强度": 60}))

            # 候选每天包含 600519（全程只候选从未持仓）及另外两只非持仓股
            candidates.append({"date": d, "type": "stock", "code": "600519", "name": "贵州茅台",
                               "score": round(92.0 + 2.5 * math.sin(i / 6.0), 2), "rank": 1,
                               "factors": {"动量20": round(8.5 + math.sin(i / 7.0), 2)}})
            candidates.append({"date": d, "type": "stock", "code": "000858", "name": "五粮液",
                               "score": round(86.0 + 2.0 * math.cos(i / 6.0), 2), "rank": 2,
                               "factors": {"动量20": round(6.1 + math.cos(i / 7.0), 2)}})
            candidates.append({"date": d, "type": "stock", "code": "600887", "name": "伊利股份",
                               "score": round(82.0 + 1.8 * math.sin(i / 5.0 + 1), 2), "rank": 3,
                               "factors": {"动量20": round(4.2 + math.sin(i / 8.0), 2)}})

        # 跨 2022-12-30 截止线的交易：截断到 2022-12-30 时 7 个卖出字段全部清洗为 null
        cross_trade = {
            "id": "cross-cut-1",
            "type": "stock",
            "code": "600036",
            "name": "招商银行",
            "buyDate": cross_buy,
            "buyPrice": 35.0,
            "sellDate": cross_sell,
            "sellPrice": 38.5,
            "shares": 100,
            "pnlNet": 350,
            "retNet": 0.1,
            "exitReason": "止损",
            "divCash": 66,
            "holdDays": 30,
            "sectorCode": "881121",
            "sectorName": "半导体",
        }
        trades.append(cross_trade)

        if is_p1:
            trades.append({
                "id": "p1-600000", "type": "stock", "code": "600000", "name": "浦发银行",
                "buyDate": dates[0], "buyPrice": 7.5, "sellDate": dates[31], "sellPrice": 8.1,
                "shares": 1000, "pnlNet": 600, "retNet": 0.08, "exitReason": "止盈", "divCash": 0,
                "holdDays": 31, "sectorCode": "881101", "sectorName": "种植业与林业",
            })
            trades.append({
                "id": "p1-601318-open", "type": "stock", "code": "601318", "name": "中国平安",
                "buyDate": dates[5], "buyPrice": 45.0, "sellDate": None,
                "shares": 500, "sectorCode": "881157", "sectorName": "证券",
            })
            trades.append({
                "id": "p1-002371", "type": "stock", "code": "002371", "name": "北方华创",
                "buyDate": dates[40], "buyPrice": 260.0, "sellDate": dates[70], "sellPrice": 285.0,
                "shares": 200, "pnlNet": 5000, "retNet": 0.096, "exitReason": "轮动", "divCash": 0,
                "holdDays": 30, "sectorCode": "881121", "sectorName": "半导体",
            })
            events = [
                {"date": dates[0], "side": "buy", "code": "600000", "msg": "建仓买入 浦发银行"},
                {"date": dates[31], "side": "sell", "code": "600000", "msg": "明日拟卖执行：卖出浦发银行"},
                {"date": cross_buy, "side": "buy", "code": "600036", "msg": "跨期建仓 招商银行"},
                {"date": cross_sell, "side": "sell", "code": "600036", "msg": "跨期平仓 止损离场"},
            ]
        else:
            trades.append({
                "id": "p3-600036-early", "type": "stock", "code": "600036", "name": "招商银行",
                "buyDate": dates[0], "buyPrice": 34.0, "sellDate": dates[16], "sellPrice": 35.2,
                "shares": 300, "pnlNet": 360, "retNet": 0.035, "exitReason": "轮动", "divCash": 0,
                "holdDays": 16, "sectorCode": "881101", "sectorName": "种植业与林业",
            })
            trades.append({
                "id": "p3-000001-open", "type": "stock", "code": "000001", "name": "平安银行",
                "buyDate": dates[0], "buyPrice": 12.0, "sellDate": None,
                "shares": 2000, "sectorCode": "881157", "sectorName": "证券",
            })
            trades.append({
                "id": "p3-002371", "type": "stock", "code": "002371", "name": "北方华创",
                "buyDate": dates[50], "buyPrice": 270.0, "sellDate": dates[90], "sellPrice": 292.0,
                "shares": 100, "pnlNet": 2200, "retNet": 0.081, "exitReason": "止盈", "divCash": 0,
                "holdDays": 40, "sectorCode": "881121", "sectorName": "半导体",
            })
            events = [
                {"date": dates[0], "side": "buy", "code": "000001", "msg": "P3 建仓平安银行"},
                {"date": cross_buy, "side": "buy", "code": "600036", "msg": "P3 跨期建仓 招商银行"},
                {"date": cross_sell, "side": "sell", "code": "600036", "msg": "P3 跨期平仓 止损"},
            ]

        return {
            "label": "P1 板块轮动" if is_p1 else "P3 趋势轮动",
            "daily": daily,
            "positions": positions,
            "trades": trades,
            "candidates": candidates,
            "events": events,
        }

    return {
        "title": "两层策略演示",
        "defaultPlan": "P1",
        "initCash": 1_000_000,
        "sectorUniverse": [
            {"code": "881101", "name": "种植业与林业"},
            {"code": "881157", "name": "证券"},
            {"code": "881127", "name": "881127"},
            {"code": "881121", "name": "半导体"},
        ],
        "sectorScores": build_sector_scores(["881101", "881157", "881127", "881121"], dates),
        "byPlan": {
            "P1": make_plan("P1"),
            "P3": make_plan("P3"),
        },
    }


def write_csv(path: str, header: list, rows: list) -> None:
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def build_stock_only(dates: list[str]) -> tuple[list, list]:
    nav_rows = []
    for i, d in enumerate(dates):
        eq = round(500_000 + i * 120 + 3000 * math.sin(i / 8.0), 2)
        nav_rows.append([d, eq, round(eq * 0.4, 2), 0.6])

    open_buy = next(d for d in dates if d >= "2022-06-01")
    # 裸数字 1 与字符串 000001 混写；未平仓的 1 在 000001 平仓之后买入，避免重叠负股数
    trade_rows = [
        ["000001", "平安银行", dates[0], 15.0, dates[20], 16.2, 500, "881101"],
        ["600000", "浦发银行", dates[5], 8.0, dates[50], 8.5, 800, "881101"],
        [1, "平安银行", open_buy, 15.5, "", "", 1000, "881101"],
    ]
    return nav_rows, trade_rows


SECTOR_TRADES = [
    # 故意不写 type 字段，测 881xxx 号段自动推断为 board
    {"code": "881101", "name": "种植业与林业", "buyDate_offset": 0, "buyPrice": 1000.0,
     "sellDate_offset": 30, "sellPrice": 1080.0, "shares": 500, "exitReason": "轮动调出"},
    {"code": "881157", "name": "证券", "buyDate_offset": 31, "buyPrice": 1200.0,
     "sellDate_offset": 80, "sellPrice": 1260.0, "shares": 400, "exitReason": "轮动调出"},
    {"code": "881127", "name": "", "buyDate_offset": 81, "buyPrice": 900.0,
     "sellDate_offset": 140, "sellPrice": 870.0, "shares": 600, "exitReason": "止损"},
    {"code": "881101", "name": "种植业与林业", "buyDate_offset": 141, "buyPrice": 1050.0,
     "sellDate_offset": None, "sellPrice": None, "shares": 500, "exitReason": ""},
]


def build_sector_only(dates: list[str]) -> dict:
    daily = []
    for i, d in enumerate(dates):
        daily.append({
            "date": d,
            "equity": round(1_000_000 * (1 + 0.0005 * i) + 9000 * math.sin(i / 7.0), 2),
            "pos_ratio": 0.8,
        })
    trades = []
    for st in SECTOR_TRADES:
        t = {
            "code": st["code"],
            "buyDate": dates[st["buyDate_offset"]],
            "buyPrice": st["buyPrice"],
            "sellDate": dates[st["sellDate_offset"]] if st["sellDate_offset"] is not None else None,
            "shares": st["shares"],
        }
        if st["name"]:
            t["name"] = st["name"]
        if st["sellPrice"] is not None:
            t["sellPrice"] = st["sellPrice"]
        if st["exitReason"]:
            t["exitReason"] = st["exitReason"]
        trades.append(t)

    return {
        "title": "纯板块轮动样例",
        "dataEndDate": "2023-12-31",
        "initCash": 1_000_000,
        "daily": daily,
        "trades": trades,
        "sectorScores": build_sector_scores(["881101", "881157", "881127", "881121"], dates),
    }


def write_json(path: str, obj: dict) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2, allow_nan=False)


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 back-render 测试/E2E 夹具")
    parser.add_argument("--out", required=True, help="输出目录路径")
    args = parser.parse_args()

    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    dates = load_trade_dates()

    write_json(os.path.join(out_dir, "two_layer.json"), build_two_layer(dates))

    s_nav, s_trades = build_stock_only(dates)
    write_csv(
        os.path.join(out_dir, "stock_only_nav.csv"),
        ["date", "equity", "cash", "pos_ratio"],
        s_nav,
    )
    write_csv(
        os.path.join(out_dir, "stock_only_trades.csv"),
        ["code", "name", "buy_date", "buy_price", "sell_date", "sell_price", "shares", "ind_code"],
        s_trades,
    )

    sec_obj = build_sector_only(dates)
    write_json(os.path.join(out_dir, "sector_only.json"), sec_obj)
    sec_nav = [[r["date"], r["equity"], r["pos_ratio"]] for r in sec_obj["daily"]]
    write_csv(os.path.join(out_dir, "sector_only_nav.csv"), ["date", "equity", "pos_ratio"], sec_nav)
    sec_trade_rows = [
        [
            st["code"], st["name"], dates[st["buyDate_offset"]], st["buyPrice"],
            dates[st["sellDate_offset"]] if st["sellDate_offset"] is not None else "",
            st["sellPrice"] if st["sellPrice"] is not None else "",
            st["shares"], st["exitReason"],
        ]
        for st in SECTOR_TRADES
    ]
    write_csv(
        os.path.join(out_dir, "sector_only_trades.csv"),
        ["code", "name", "buy_date", "buy_price", "sell_date", "sell_price", "shares", "exit_reason"],
        sec_trade_rows,
    )

    nav_rows = [
        [d, 1.0 if i == 0 else round(1.0 + 0.0004 * i + 0.02 * math.sin(i / 10.0), 4)]
        for i, d in enumerate(dates)
    ]
    write_csv(os.path.join(out_dir, "nav_only.csv"), ["date", "nav"], nav_rows)

    meta = {
        "dates": dates,
        "changeStockCode": "600000",
        "prevDate": dates[23],
        "changeDate": dates[24],
        "newStatusNote": "明日拟卖",
        "newFactorKey": "强度",
        "newFactorValue": 99,
    }
    write_json(os.path.join(out_dir, "fixtures_meta.json"), meta)


if __name__ == "__main__":
    main()

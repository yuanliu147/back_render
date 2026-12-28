#!/usr/bin/env python3
"""Task 2 指标黄金值对拍脚本（只读主仓 tech_indicators，不修改任何主仓文件）。

运行方式（-B 禁止写 __pycache__，-I 隔离环境）：
    python3 -B -I scripts/verify-indicators.py
"""
from __future__ import annotations

import math
import sys

sys.path.insert(0, "/Users/admin/WorkSpace/quant-trading")
from sector_rotation_research import tech_indicators as ti  # noqa: E402


def main() -> None:
    pd = ti.pd
    np = ti.np

    # 1. Wilder null 语义（种子前 null，种子后 null 延续前值）
    arr = [None if i in (0, 15, 22) else 10.0 + i * 0.3 for i in range(35)]
    w = ti._wilder_series(np.array([np.nan if v is None else v for v in arr], dtype=float), 5)
    idx_w = [5, 14, 15, 16, 22, 23, 34]
    print("wilder(5) idx:", idx_w)
    print("wilder(5) val:", [round(float(w[i]), 6) for i in idx_w])

    # 2. BOLL 等差序列 [1..30] 的样本标准差（ddof=1）
    seq = pd.Series([float(i) for i in range(1, 31)])
    mid = seq.rolling(20).mean()
    sd = seq.rolling(20).std(ddof=1)
    up = mid + 2 * sd
    dn = mid - 2 * sd
    print("boll mid @19,20,29:", [float(mid.iloc[i]) for i in (19, 20, 29)])
    print("boll sd @19:", repr(float(sd.iloc[19])), "sqrt(35)=", repr(math.sqrt(35)))
    print("boll (up-dn) @19,20,29:", [float(up.iloc[i] - dn.iloc[i]) for i in (19, 20, 29)])

    # 3. 40 根固定序列的 RSI14 / ATR14 / CCI14
    n = 40
    close = [10 + 0.18 * i + math.sin(i * 0.7) * 0.6 for i in range(n)]
    high = [c + 0.3 for c in close]
    low = [c - 0.3 for c in close]
    c_s = pd.Series(close)
    h_s = pd.Series(high)
    l_s = pd.Series(low)

    rsi = ti.wilder_rsi(c_s, 14)
    print("rsi idx [14,15,25,39]:", [round(float(rsi.iloc[i]), 4) for i in (14, 15, 25, 39)])
    print("rsi 0..13 all nan:", bool(np.isnan(rsi.iloc[:14].to_numpy(dtype=float)).all()))

    atr = ti.wilder_atr(h_s, l_s, c_s, 14)
    print("atr idx [13,14,25,39]:", [round(float(atr.iloc[i]), 4) for i in (13, 14, 25, 39)])
    print("atr 0..12 all nan:", bool(np.isnan(atr.iloc[:13].to_numpy(dtype=float)).all()))

    # 与 tech_indicators.py L171-174 完全一致的 CCI 口径
    tp = (h_s + l_s + c_s) / 3
    ma_tp = tp.rolling(14).mean()
    md = (tp - ma_tp).abs().rolling(14).mean()
    cci = ((tp - ma_tp) / (0.015 * md)).replace([np.inf, -np.inf], np.nan)
    print("cci 13,14,25 isna:", [bool(pd.isna(cci.iloc[i])) for i in (13, 14, 25)])
    print("cci idx [26,27,39]:", [round(float(cci.iloc[i]), 4) for i in (26, 27, 39)])


if __name__ == "__main__":
    main()

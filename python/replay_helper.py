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

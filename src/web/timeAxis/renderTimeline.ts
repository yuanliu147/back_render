export const TIMELINE_PAD_L = 58;
export const TIMELINE_PAD_R = 22;

const BG = '#0b1220';
const CARD = '#131c2e';
const BORDER = '#263350';
const TEXT = '#e5ecf6';
const MUTED = '#8fa1bd';
const ACCENT = '#38bdf8';
const HS300 = '#f59e0b';
const UP = '#f04b5f';
const DOWN = '#16b876';
const MIN_SPAN = 0.005;
const MIN_MARK_GAP_PX = 10;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function isNum(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v);
}

function f2(v: number): string {
  const n = Math.abs(v) < 1e-9 ? 0 : v;
  return n.toFixed(2);
}

function esc(v: unknown): string {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linePath(
  arr: (number | null)[],
  from: number,
  to: number,
  fx: (i: number) => number,
  fy: (v: number) => number,
): string {
  let d = '';
  let pen = false;
  const start = Math.max(0, from);
  const end = Math.min(arr.length - 1, to);
  for (let i = start; i <= end; i++) {
    const v = arr[i];
    if (!isNum(v)) {
      pen = false;
      continue;
    }
    const px = f2(fx(i));
    const py = f2(fy(v));
    d += pen ? `L${px} ${py}` : `M${px} ${py}`;
    pen = true;
  }
  return d;
}

function minMaxInRange(
  arrs: (number | null)[][],
  from: number,
  to: number,
): { lo: number; hi: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const arr of arrs) {
    const s = Math.max(0, from);
    const e = Math.min(arr.length - 1, to);
    for (let i = s; i <= e; i++) {
      const v = arr[i];
      if (!isNum(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : null;
}

function renderSubStrip(
  subValues: (number | null)[],
  subKind: 'pos' | 'dd' | 'amt',
  sIdx: number,
  eIdx: number,
  padL: number,
  pw: number,
  subTop: number,
  subBottom: number,
  xOf: (i: number) => number,
): string[] {
  const out: string[] = [];
  const subH = Math.max(1, subBottom - subTop);
  const label =
    subKind === 'pos' ? '仓位比例' : subKind === 'dd' ? '回撤' : '全市场成交额(亿)';

  if (subKind === 'amt') {
    const mm = minMaxInRange([subValues], sIdx, eIdx);
    const maxV = mm ? Math.max(1e-9, mm.hi, 0) : 1;
    const barSlot = pw / Math.max(1, eIdx - sIdx + 1);
    const barW = Math.max(0.8, barSlot * 0.8);
    const s = Math.max(0, sIdx);
    const e = Math.min(subValues.length - 1, eIdx);
    for (let i = s; i <= e; i++) {
      const v = subValues[i];
      if (!isNum(v) || v <= 0) continue;
      const bh = clamp((v / maxV) * (subH - 2), 0.5, subH - 1);
      const bx = clamp(xOf(i) - barW / 2, padL, padL + pw - barW);
      out.push(
        `<rect class="tl-sub-bar" x="${f2(bx)}" y="${f2(subBottom - bh)}" width="${f2(barW)}" height="${f2(bh)}" fill="${ACCENT}" fill-opacity="0.62"/>`,
      );
    }
  } else {
    const mm = minMaxInRange([subValues], sIdx, eIdx);
    let lo = 0;
    let hi = 1;
    if (subKind === 'pos') {
      lo = 0;
      hi = mm ? Math.max(1, mm.hi) : 1;
    } else if (mm) {
      lo = Math.min(0, mm.lo);
      hi = Math.max(0, mm.hi);
      if (hi - lo < 1e-6) hi = lo + 0.05;
    }
    const yOf = (v: number) => subBottom - ((clamp(v, lo, hi) - lo) / (hi - lo)) * subH;
    const yBase = yOf(subKind === 'dd' && hi <= 0 ? 0 : subKind === 'dd' ? 0 : lo);

    // 阶梯折线 + 面积（回撤按折线面积，仓位按阶梯面积）
    let lineD = '';
    let areaD = '';
    let pen = false;
    let prevX: number | null = null;
    const s = Math.max(0, sIdx);
    const e = Math.min(subValues.length - 1, eIdx);
    for (let i = s; i <= e; i++) {
      const v = subValues[i];
      if (!isNum(v)) {
        if (pen && prevX !== null) {
          areaD += `L${f2(prevX)} ${f2(yBase)}Z`;
        }
        pen = false;
        prevX = null;
        continue;
      }
      const px = xOf(i);
      const py = yOf(v);
      if (!pen) {
        lineD += `M${f2(px)} ${f2(py)}`;
        areaD += `M${f2(px)} ${f2(yBase)}L${f2(px)} ${f2(py)}`;
        pen = true;
      } else if (subKind === 'pos' && prevX !== null) {
        lineD += `H${f2(px)}V${f2(py)}`;
        areaD += `H${f2(px)}V${f2(py)}`;
      } else {
        lineD += `L${f2(px)} ${f2(py)}`;
        areaD += `L${f2(px)} ${f2(py)}`;
      }
      prevX = px;
    }
    if (pen && prevX !== null) {
      areaD += `L${f2(prevX)} ${f2(yBase)}Z`;
    }
    const strokeColor = subKind === 'pos' ? ACCENT : DOWN;
    if (areaD) {
      out.push(
        `<path class="tl-sub-area" d="${areaD}" fill="${strokeColor}" fill-opacity="0.2" stroke="none"/>`,
      );
    }
    if (lineD) {
      out.push(
        `<path class="tl-sub-line" d="${lineD}" fill="none" stroke="${strokeColor}" stroke-width="1.2"/>`,
      );
    }
    out.push(
      `<line x1="${f2(padL)}" y1="${f2(yBase)}" x2="${f2(padL + pw)}" y2="${f2(yBase)}" stroke="${BORDER}" stroke-width="0.8"/>`,
    );
  }

  out.push(
    `<text x="${f2(padL + 4)}" y="${f2(subTop + 10)}" fill="${MUTED}" font-size="10" pointer-events="none">${label}</text>`,
  );
  return out;
}

export function renderTimelineSvg(args: {
  width: number;
  height?: number;
  dates: string[];
  equityNavs: (number | null)[];
  hs300Navs: (number | null)[];
  extraBenchmarks?: { label: string; nav: (number | null)[] }[];
  subValues: (number | null)[];
  subKind: 'pos' | 'dd' | 'amt';
  viewS: number;
  viewE: number;
  dayIdx: number;
  maskFuture: boolean;
  tradeMarkers: { dayIdx: number; side: 'buy' | 'sell' }[];
}): string {
  const W = Number.isFinite(args.width) && args.width > 0 ? args.width : 1000;
  const H = args.height !== undefined && Number.isFinite(args.height) && args.height > 0 ? args.height : 240;
  const padL = TIMELINE_PAD_L;
  const padR = TIMELINE_PAD_R;
  const pw = Math.max(1, W - padL - padR);

  const mainTop = 26;
  const mainBottom = Math.max(mainTop + 20, Math.round(H * 0.56));
  const mainH = mainBottom - mainTop;
  const subTop = mainBottom + 8;
  const subBottom = Math.max(subTop + 14, Math.round(H * 0.73));
  const subH = subBottom - subTop;
  const axisTextY = subBottom + 12;
  const brushTop = subBottom + 18;
  const brushH = Math.max(14, H - brushTop - 8);

  const total = args.dates.length;
  const lastIdx = Math.max(0, total - 1);

  let vs = clamp(Number.isFinite(args.viewS) ? args.viewS : 0, 0, 1);
  let ve = clamp(Number.isFinite(args.viewE) ? args.viewE : 1, 0, 1);
  if (ve - vs < MIN_SPAN) {
    vs = clamp(vs, 0, Math.max(0, 1 - MIN_SPAN));
    ve = Math.min(1, vs + MIN_SPAN);
    if (ve - vs < MIN_SPAN) {
      vs = Math.max(0, 1 - MIN_SPAN);
      ve = 1;
    }
  }

  const xOf = (i: number) => padL + ((i / Math.max(1, lastIdx) - vs) / (ve - vs)) * pw;
  const xFull = (i: number) => padL + (i / Math.max(1, lastIdx)) * pw;

  const sIdx = clamp(Math.floor(vs * lastIdx), 0, lastIdx);
  const eIdx = clamp(Math.ceil(ve * lastIdx), 0, lastIdx);
  const ci = clamp(Math.round(Number.isFinite(args.dayIdx) ? args.dayIdx : 0), 0, lastIdx);
  const extraBenchmarks = (args.extraBenchmarks ?? []).filter(
    (b) => Array.isArray(b.nav) && b.nav.some(isNum),
  );

  const mm = minMaxInRange(
    [args.equityNavs, args.hs300Navs, ...extraBenchmarks.map((b) => b.nav)],
    sIdx,
    eIdx,
  );
  let lo = mm ? mm.lo : 0.9;
  let hi = mm ? mm.hi : 1.1;
  if (hi - lo < 1e-9) {
    lo = lo - 0.05;
    hi = hi + 0.05;
  } else {
    const pad = (hi - lo) * 0.06;
    lo -= pad;
    hi += pad;
  }
  const yOf = (v: number) => mainBottom - ((v - lo) / (hi - lo)) * mainH;

  const parts: string[] = [];
  parts.push(`<rect x="0" y="0" width="${f2(W)}" height="${f2(H)}" fill="${BG}"/>`);
  parts.push(
    `<rect x="${padL}" y="${mainTop}" width="${f2(pw)}" height="${mainH}" fill="${CARD}" stroke="${BORDER}" stroke-width="1"/>`,
  );
  parts.push(
    `<rect x="${padL}" y="${subTop}" width="${f2(pw)}" height="${subH}" fill="${CARD}" stroke="${BORDER}" stroke-width="1"/>`,
  );

  // 主图网格与左侧净值刻度
  for (let k = 0; k <= 3; k++) {
    const gy = mainTop + (mainH * k) / 3;
    const gv = hi - ((hi - lo) * k) / 3;
    if (k > 0 && k < 3) {
      parts.push(
        `<line x1="${padL}" y1="${f2(gy)}" x2="${f2(padL + pw)}" y2="${f2(gy)}" stroke="${BORDER}" stroke-width="0.7" stroke-dasharray="3 4"/>`,
      );
    }
    parts.push(
      `<text x="${padL - 6}" y="${f2(gy + 3)}" text-anchor="end" fill="${MUTED}" font-size="10" pointer-events="none">${gv.toFixed(2)}</text>`,
    );
  }

  // 副图条
  parts.push(...renderSubStrip(args.subValues, args.subKind, sIdx, eIdx, padL, pw, subTop, subBottom, xOf));

  // 主图净值曲线：沪深300 虚线在下，策略净值实线在上
  const hsD = linePath(args.hs300Navs, sIdx, eIdx, xOf, yOf);
  if (hsD) {
    parts.push(
      `<path class="tl-hs300-line" d="${hsD}" fill="none" stroke="${HS300}" stroke-width="1.4" stroke-dasharray="5 4" stroke-linejoin="round"/>`,
    );
  }
  const extraColors = ['#00a888', '#d28e05'];
  extraBenchmarks.forEach((benchmark, i) => {
    const d = linePath(benchmark.nav, sIdx, eIdx, xOf, yOf);
    const color = extraColors[i] ?? MUTED;
    if (d) {
      parts.push(
        `<path class="tl-benchmark-line" d="${d}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
      );
    }
    parts.push(
      `<text class="tl-benchmark-label" x="${f2(padL + 6 + i * 110)}" y="${f2(mainTop + 13)}" fill="${color}" font-size="10" pointer-events="none">${esc(benchmark.label)}</text>`,
    );
  });
  const eqD = linePath(args.equityNavs, sIdx, eIdx, xOf, yOf);
  if (eqD) {
    parts.push(
      `<path class="tl-equity-line" d="${eqD}" fill="none" stroke="${ACCENT}" stroke-width="1.8" stroke-linejoin="round"/>`,
    );
  }

  // 未来遮罩：曲线之后绘制、半透明深色盖住游标右侧
  const cx = clamp(xOf(ci), padL, padL + pw);
  if (args.maskFuture) {
    const maskW = Math.max(0, padL + pw - cx);
    if (maskW > 0.2) {
      parts.push(
        `<rect class="future-mask" x="${f2(cx)}" y="${mainTop}" width="${f2(maskW)}" height="${f2(subBottom - mainTop)}" fill="${BG}" fill-opacity="0.74" pointer-events="none"/>`,
      );
    }
  }

  // 底部 brush：全览迷你曲线 + 窗口外压暗 + 选中框 + 手柄热区（互不重叠）
  parts.push(
    `<rect x="${padL}" y="${f2(brushTop)}" width="${f2(pw)}" height="${f2(brushH)}" fill="${CARD}" stroke="${BORDER}" stroke-width="1"/>`,
  );
  const brushEnd = args.maskFuture ? ci : lastIdx;
  const brushMm = minMaxInRange([args.equityNavs], 0, brushEnd) ?? { lo: 0.9, hi: 1.1 };
  const bLo = brushMm.hi - brushMm.lo < 1e-9 ? brushMm.lo - 0.05 : brushMm.lo;
  const bHi = brushMm.hi - brushMm.lo < 1e-9 ? brushMm.hi + 0.05 : brushMm.hi;
  const brushY = (v: number) => brushTop + brushH - ((v - bLo) / (bHi - bLo)) * brushH;
  const miniD = linePath(args.equityNavs, 0, brushEnd, xFull, brushY);
  if (miniD) {
    parts.push(
      `<path class="tl-brush-overview" d="${miniD}" fill="none" stroke="${MUTED}" stroke-width="1" stroke-opacity="0.7"/>`,
    );
  }
  const x0 = clamp(padL + vs * pw, padL, padL + pw);
  const x1 = clamp(padL + ve * pw, x0, padL + pw);
  const leftDimW = Math.max(0, x0 - padL);
  const rightDimW = Math.max(0, padL + pw - x1);
  if (leftDimW > 0) {
    parts.push(
      `<rect x="${padL}" y="${f2(brushTop)}" width="${f2(leftDimW)}" height="${f2(brushH)}" fill="${BG}" fill-opacity="0.72"/>`,
    );
  }
  if (rightDimW > 0) {
    parts.push(
      `<rect x="${f2(x1)}" y="${f2(brushTop)}" width="${f2(rightDimW)}" height="${f2(brushH)}" fill="${BG}" fill-opacity="0.72"/>`,
    );
  }
  parts.push(
    `<rect x="${f2(x0)}" y="${f2(brushTop)}" width="${f2(Math.max(0.5, x1 - x0))}" height="${f2(brushH)}" fill="${ACCENT}" fill-opacity="0.1" stroke="${ACCENT}" stroke-width="1" pointer-events="none"/>`,
  );
  const half = Math.max(0.4, Math.min(5, (x1 - x0) / 4));
  parts.push(
    `<rect x="${f2(x0 - 1.5)}" y="${f2(brushTop + 3)}" width="3" height="${f2(Math.max(2, brushH - 6))}" fill="${ACCENT}" pointer-events="none"/>`,
  );
  parts.push(
    `<rect x="${f2(x1 - 1.5)}" y="${f2(brushTop + 3)}" width="3" height="${f2(Math.max(2, brushH - 6))}" fill="${ACCENT}" pointer-events="none"/>`,
  );
  parts.push(
    `<rect data-brush-part="l" x="${f2(x0 - half)}" y="${f2(brushTop)}" width="${f2(2 * half)}" height="${f2(brushH)}" fill="transparent" style="cursor:ew-resize"/>`,
  );
  parts.push(
    `<rect data-brush-part="mid" x="${f2(x0 + half)}" y="${f2(brushTop)}" width="${f2(Math.max(0.1, x1 - x0 - 2 * half))}" height="${f2(brushH)}" fill="transparent" style="cursor:grab"/>`,
  );
  parts.push(
    `<rect data-brush-part="r" x="${f2(x1 - half)}" y="${f2(brushTop)}" width="${f2(2 * half)}" height="${f2(brushH)}" fill="transparent" style="cursor:ew-resize"/>`,
  );

  // 底部可见窗口起止/中间日期标签（首尾内对齐不裁切）
  const midDateIdx = Math.round((sIdx + eIdx) / 2);
  parts.push(
    `<text x="${padL}" y="${axisTextY}" text-anchor="start" fill="${MUTED}" font-size="10" pointer-events="none">${esc(args.dates[sIdx] ?? '')}</text>`,
  );
  if (pw >= 260) {
    parts.push(
      `<text x="${f2(padL + pw / 2)}" y="${axisTextY}" text-anchor="middle" fill="${MUTED}" font-size="10" pointer-events="none">${esc(args.dates[midDateIdx] ?? '')}</text>`,
    );
  }
  parts.push(
    `<text x="${f2(padL + pw)}" y="${axisTextY}" text-anchor="end" fill="${MUTED}" font-size="10" pointer-events="none">${esc(args.dates[eIdx] ?? '')}</text>`,
  );

  // 买卖三角标记：过滤可见窗口与遮罩未来，按横向间距 >= 10px 抽稀
  const sortedMarkers = args.tradeMarkers
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => {
      if (!Number.isFinite(m.dayIdx) || m.dayIdx < 0 || m.dayIdx > lastIdx) return false;
      if (args.maskFuture && m.dayIdx > args.dayIdx) return false;
      return true;
    })
    .sort((a, b) => (a.m.dayIdx === b.m.dayIdx ? a.idx - b.idx : a.m.dayIdx - b.m.dayIdx));

  let lastBuyX = -Infinity;
  let lastSellX = -Infinity;
  for (const { m } of sortedMarkers) {
    const mx = xOf(m.dayIdx);
    if (mx < padL - 1 || mx > padL + pw + 1) continue;
    const rawY = isNum(args.equityNavs[m.dayIdx]) ? yOf(args.equityNavs[m.dayIdx]!) : mainBottom - mainH / 2;
    if (m.side === 'buy') {
      if (mx - lastBuyX < MIN_MARK_GAP_PX) continue;
      lastBuyX = mx;
      const ty = clamp(rawY + 4, mainTop + 4, mainBottom - 13);
      parts.push(
        `<path class="tl-buy-mark" data-day-idx="${m.dayIdx}" d="M${f2(mx)} ${f2(ty)}L${f2(mx - 4.5)} ${f2(ty + 8)}L${f2(mx + 4.5)} ${f2(ty + 8)}Z" fill="${UP}"/>`,
      );
    } else {
      if (mx - lastSellX < MIN_MARK_GAP_PX) continue;
      lastSellX = mx;
      const ty = clamp(rawY - 4, mainTop + 13, mainBottom - 4);
      parts.push(
        `<path class="tl-sell-mark" data-day-idx="${m.dayIdx}" d="M${f2(mx - 4.5)} ${f2(ty - 8)}L${f2(mx + 4.5)} ${f2(ty - 8)}L${f2(mx)} ${f2(ty)}Z" fill="${DOWN}"/>`,
      );
    }
  }

  // 当前游标白竖线 + 蓝圆点 + 顶部日期标签（画在遮罩之后保持清晰）
  parts.push(
    `<line class="tl-cursor" x1="${f2(cx)}" y1="${mainTop}" x2="${f2(cx)}" y2="${subBottom}" stroke="#ffffff" stroke-width="1.2" data-cursor-idx="${ci}" pointer-events="none"/>`,
  );
  if (isNum(args.equityNavs[ci])) {
    parts.push(
      `<circle class="tl-cursor-dot" cx="${f2(cx)}" cy="${f2(yOf(args.equityNavs[ci]!))}" r="3.2" fill="${ACCENT}" stroke="${BG}" stroke-width="1.2" pointer-events="none"/>`,
    );
  }
  const labelX = clamp(cx, padL + 36, padL + pw - 36);
  parts.push(
    `<text class="tl-cursor-date" x="${f2(labelX)}" y="16" text-anchor="middle" fill="${TEXT}" font-size="11" font-weight="600" pointer-events="none">${esc(args.dates[ci] ?? '')}</text>`,
  );

  return `<svg class="timeline-svg" data-testid="timeline-main-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" style="display:block;width:100%;height:auto;background:${BG}">${parts.join('')}</svg>`;
}

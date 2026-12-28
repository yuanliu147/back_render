export interface BrushWindow {
  viewS: number;
  viewE: number;
}

const MIN_BRUSH_WIDTH = 0.005;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function idxFromClientX(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  padL: number,
  padR: number,
  s: number,
  e: number,
): number {
  const w = Math.max(1, rectWidth - padL - padR);
  const frac = clamp((clientX - rectLeft - padL) / w, 0, 1);
  return clamp(Math.round(s + frac * (e - s)), s, e);
}

export function clampBrushWindow(viewS: number, viewE: number): BrushWindow {
  const s = clamp(Number.isFinite(viewS) ? viewS : 0, 0, 1);
  const e = clamp(Number.isFinite(viewE) ? viewE : 1, 0, 1);
  if (e - s >= MIN_BRUSH_WIDTH) return { viewS: s, viewE: e };

  const mid = (s + e) / 2;
  const nS = clamp(mid - MIN_BRUSH_WIDTH / 2, 0, 1 - MIN_BRUSH_WIDTH);
  const nE = Math.min(1, nS + MIN_BRUSH_WIDTH);
  return { viewS: Math.max(0, nE - MIN_BRUSH_WIDTH), viewE: nE };
}

/** 在 [0, 1] 内放置给定起点与宽度的窗口：平移撞边不压缩宽度，总宽不超过 1。 */
function placeWindow(start: number, width: number): BrushWindow {
  const safeW = Number.isFinite(width) ? clamp(width, 0, 1) : MIN_BRUSH_WIDTH;
  const maxS = Math.max(0, 1 - safeW);
  const nS = clamp(Number.isFinite(start) ? start : 0, 0, maxS);
  return clampBrushWindow(nS, nS + safeW);
}

export function stepBrushView(
  viewS: number,
  viewE: number,
  action: { type: 'left' | 'right' | 'zoomIn' | 'zoomOut' | 'center'; value?: number },
): BrushWindow {
  const base = clampBrushWindow(viewS, viewE);
  const w = base.viewE - base.viewS;
  const val = action.value !== undefined && Number.isFinite(action.value) ? action.value : undefined;

  switch (action.type) {
    case 'left':
      return placeWindow(base.viewS - (val ?? 0.1), w);
    case 'right':
      return placeWindow(base.viewS + (val ?? 0.1), w);
    case 'zoomIn': {
      const mult = val !== undefined && val > 0 ? val : 0.8;
      const nextW = w * mult;
      return placeWindow((base.viewS + base.viewE) / 2 - nextW / 2, nextW);
    }
    case 'zoomOut': {
      const mult = val !== undefined && val > 0 ? val : 1.25;
      const nextW = w * mult;
      return placeWindow((base.viewS + base.viewE) / 2 - nextW / 2, nextW);
    }
    case 'center': {
      const center = val !== undefined ? clamp(val, 0, 1) : 0.5;
      return placeWindow(center - w / 2, w);
    }
  }
}

export function findTradeStepIndex(
  flags: boolean[],
  fromIdx: number,
  dir: 1 | -1,
): number {
  if (dir !== 1 && dir !== -1) return fromIdx;
  for (let i = fromIdx + dir; i >= 0 && i < flags.length; i += dir) {
    if (flags[i] === true) return i;
  }
  return fromIdx;
}

export function ensureCursorInBrush(
  viewS: number,
  viewE: number,
  dayIdx: number,
  totalDays: number,
): BrushWindow {
  const u = dayIdx / Math.max(1, totalDays - 1);
  const w = viewE - viewS;
  if (u >= viewS && u <= viewE) return { viewS, viewE };

  const rawStart = u > viewE ? u - 0.8 * w : u - 0.2 * w;
  const nS = clamp(rawStart, 0, Math.max(0, 1 - w));
  return { viewS: nS, viewE: nS + w };
}

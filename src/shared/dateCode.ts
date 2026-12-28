function isValidYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || y < 1 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d <= daysInMonth;
}

function formatYmd(y: number, m: number, d: number): string | null {
  if (!isValidYmd(y, m, d)) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 统一输出 'YYYY-MM-DD'，无法解析返回 null */
export function normalizeDate(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number') {
    if (!Number.isInteger(v) || v < 10000101 || v > 99991231) return null;
    const s = String(v);
    return formatYmd(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6, 8)));
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const sep = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (sep) return formatYmd(Number(sep[1]), Number(sep[2]), Number(sep[3]));
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return formatYmd(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  return null;
}

/** 提取数字部分并补零到 6 位（如 'sz.000001' / '600000.SH' / 1 -> '000001' / '600000'） */
export function normalizeCode6(v: unknown): string {
  if (v == null) return '';
  const s = typeof v === 'string' ? v.trim() : String(v);
  const m = s.match(/\d+/);
  if (!m) return s;
  return m[0].padStart(6, '0');
}

/** 同花顺行业 881xxx / 概念 885xxx 板块代码 */
export function isBoardCode(code: string): boolean {
  return /^(881|885)\d{3}$/.test(code);
}

/** 在升序日期数组中二分找最后一个 dates[i] <= date 的下标，全大于则返回 -1 */
export function indexAtOrBefore(dates: string[], date: string): number {
  let lo = 0;
  let hi = dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (dates[mid] <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 按日期字符串把 values 对齐到 targetDates，缺失位置填 null */
export function alignSeriesByDate(
  targetDates: string[],
  sourceDates: string[],
  values: (number | null)[],
): (number | null)[] {
  const map = new Map<string, number | null>();
  for (let i = 0; i < sourceDates.length; i++) {
    map.set(sourceDates[i], values[i] ?? null);
  }
  return targetDates.map((d) => map.get(d) ?? null);
}

/** 纯 UTC 加减日历日（'YYYY-MM-DD'），避免本地时区偏移 */
export function addDays(dateStr: string, delta: number): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

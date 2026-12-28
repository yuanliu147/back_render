import type { CandidateItem, CandidateSnapshot, PositionItem, PositionSnapshot } from './types';

/**
 * 二分找最后一个 date <= target 的下标（snapshots 需按 date 升序排列），全大于 target 返回 -1。
 * 纯 TS 零 Node 依赖，浏览器与 Node 共用。
 */
function lastIndexAtOrBefore(snapshots: { date: string }[], date: string): number {
  let lo = 0;
  let hi = snapshots.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (snapshots[mid].date <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 二分还原指定日期收盘持仓（取最后一个 snapshot.date <= date 的完整列表；早于首日或空数组返回 []） */
export function positionsAtDate(snapshots: PositionSnapshot[], date: string): PositionItem[] {
  if (!snapshots || snapshots.length === 0) return [];
  const idx = lastIndexAtOrBefore(snapshots, date);
  return idx < 0 ? [] : snapshots[idx].items;
}

/** 二分还原指定日期候选列表（语义同 positionsAtDate） */
export function candidatesAtDate(snapshots: CandidateSnapshot[], date: string): CandidateItem[] {
  if (!snapshots || snapshots.length === 0) return [];
  const idx = lastIndexAtOrBefore(snapshots, date);
  return idx < 0 ? [] : snapshots[idx].items;
}

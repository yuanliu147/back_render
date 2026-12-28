import type { Manifest } from './types';
import { alignSeriesByDate, indexAtOrBefore } from './dateCode';

type Scores = NonNullable<Manifest['sectorScores']>;

interface ScoredRankEntry {
  code: string;
  codeIdx: number;
  score: number;
}

/** 当日非 null 板块按分数降序、同分按 codes 原顺序排序（等价 rank method='first' 的排序基准） */
function sortedEntriesAt(scores: Scores, di: number): ScoredRankEntry[] {
  const list: ScoredRankEntry[] = [];
  for (let c = 0; c < scores.codes.length; c++) {
    const v = scores.values[c]?.[di];
    if (typeof v === 'number') list.push({ code: scores.codes[c], codeIdx: c, score: v });
  }
  list.sort((a, b) => b.score - a.score || a.codeIdx - b.codeIdx);
  return list;
}

/** 当日不晚于 date 的最近打分日下标，找不到返回 -1 */
export function scoreDateIndexAt(scores: Scores, date: string): number {
  return indexAtOrBefore(scores.dates, date);
}

/** 当日全部非 null 板块的 1..N 名次（同分按 codes 原顺序）；早于首个打分日返回空 Map */
export function boardRanksForDate(scores: Scores, date: string): Map<string, number> {
  const out = new Map<string, number>();
  const di = scoreDateIndexAt(scores, date);
  if (di < 0) return out;
  sortedEntriesAt(scores, di).forEach((e, i) => out.set(e.code, i + 1));
  return out;
}

/** 最近打分日（<= date）的前 n 名板块，rank 为在当日全部非 null 板块中的真实名次 */
export function topBoardsAt(
  scores: Scores,
  date: string,
  n: number,
  nameOf?: (code: string) => string,
): { code: string; name: string; score: number; rank: number }[] {
  const di = scoreDateIndexAt(scores, date);
  if (di < 0 || n <= 0) return [];
  return sortedEntriesAt(scores, di)
    .slice(0, n)
    .map((e, i) => ({
      code: e.code,
      name: nameOf ? nameOf(e.code) : e.code,
      score: e.score,
      rank: i + 1,
    }));
}

/** 预计算各打分日该板块名次后按日期字符串对齐到 targetDates（缺失日或非当日打分标的为 null） */
export function boardRankAlignedSeries(
  scores: Scores,
  code: string,
  targetDates: string[],
): (number | null)[] {
  const codeIdx = scores.codes.indexOf(code);
  if (codeIdx < 0) return targetDates.map(() => null);
  const ranks: (number | null)[] = scores.dates.map((_d, di) => {
    const v = scores.values[codeIdx]?.[di];
    if (typeof v !== 'number') return null;
    let rank = 1;
    for (let j = 0; j < scores.codes.length; j++) {
      if (j === codeIdx) continue;
      const o = scores.values[j]?.[di];
      if (typeof o === 'number' && (o > v || (o === v && j < codeIdx))) rank++;
    }
    return rank;
  });
  return alignSeriesByDate(targetDates, scores.dates, ranks);
}

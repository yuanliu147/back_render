import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ResolvedPaths } from '../shared/paths';
import type { Manifest } from '../shared/types';

export interface RunSummary {
  runId: string;
  runDir: string;
  title: string;
  dataEndDate: string;
  startDate: string;
  endDate: string;
  planCount: number;
  lastOpenedAt?: string;
}

interface RunIndexEntry {
  runDir: string;
  title: string;
  lastOpenedAt: string;
}

export type PlanDataKind = 'daily' | 'positions' | 'candidates' | 'events' | 'trades';

export function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // 忽略清理失败
    }
    throw err;
  }
}

function isValidManifest(v: unknown): v is Manifest {
  return (
    !!v &&
    typeof v === 'object' &&
    (v as Manifest).generator === 'back-render' &&
    (v as Manifest).schemaVersion === 1 &&
    Array.isArray((v as Manifest).plans)
  );
}

export function readValidManifest(runDir: string): Manifest | null {
  try {
    if (!fs.statSync(runDir).isDirectory()) return null;
    const raw = fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return isValidManifest(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isSafeIdSegment(s: string): boolean {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    !s.includes('/') &&
    !s.includes('\\') &&
    !s.includes('\0') &&
    !s.includes('..') &&
    s !== '.'
  );
}

export function readRunsIndex(paths: ResolvedPaths): Record<string, { runDir: string; title: string; lastOpenedAt: string }> {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.runsIndexFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, RunIndexEntry> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, any>)) {
      if (v && typeof v === 'object' && typeof v.runDir === 'string') {
        out[k] = {
          runDir: path.resolve(v.runDir),
          title: typeof v.title === 'string' ? v.title : '',
          lastOpenedAt: typeof v.lastOpenedAt === 'string' ? v.lastOpenedAt : '',
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeRunsIndex(
  paths: ResolvedPaths,
  data: Record<string, { runDir: string; title: string; lastOpenedAt: string }>,
): void {
  writeJsonAtomic(paths.runsIndexFile, data);
}

export function registerRun(paths: ResolvedPaths, manifest: Manifest, runDir: string, runId: string): void {
  const idx = readRunsIndex(paths);
  idx[runId] = {
    runDir: path.resolve(runDir),
    title: manifest.title || runId,
    lastOpenedAt: new Date().toISOString(),
  };
  writeRunsIndex(paths, idx);
}

export function resolveRunDir(runId: string, paths: ResolvedPaths): string | null {
  if (!isSafeIdSegment(runId)) return null;
  const defaultCandidate = path.join(paths.runsDir, runId);
  if (readValidManifest(defaultCandidate)) return path.resolve(defaultCandidate);
  const idx = readRunsIndex(paths);
  const entry = idx[runId];
  if (entry && readValidManifest(entry.runDir)) return path.resolve(entry.runDir);
  return null;
}

export async function listRuns(paths: ResolvedPaths): Promise<RunSummary[]> {
  const byDir = new Map<string, RunSummary>();
  const idx = readRunsIndex(paths);
  const indexKeyByDir = new Map<string, { key: string; lastOpenedAt: string }>();

  for (const [key, entry] of Object.entries(idx)) {
    const cur = indexKeyByDir.get(entry.runDir);
    if (!cur || entry.lastOpenedAt >= cur.lastOpenedAt) {
      indexKeyByDir.set(entry.runDir, { key, lastOpenedAt: entry.lastOpenedAt });
    }
  }

  const candidateDirs = new Map<string, string | undefined>();
  try {
    for (const ent of fs.readdirSync(paths.runsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const full = path.resolve(path.join(paths.runsDir, ent.name));
      candidateDirs.set(full, undefined);
    }
  } catch {
    // runsDir 不存在视为空
  }
  for (const entry of Object.values(idx)) {
    candidateDirs.set(path.resolve(entry.runDir), undefined);
  }

  for (const [dir] of candidateDirs) {
    const manifest = readValidManifest(dir);
    if (!manifest) continue;
    const fromIdx = indexKeyByDir.get(dir);
    const runId = fromIdx?.key ?? path.basename(dir);
    const summary: RunSummary = {
      runId,
      runDir: dir,
      title: manifest.title ?? runId,
      dataEndDate: manifest.dataEndDate ?? manifest.endDate ?? '',
      startDate: manifest.startDate ?? '',
      endDate: manifest.endDate ?? '',
      planCount: Array.isArray(manifest.plans) ? manifest.plans.length : 0,
      lastOpenedAt: fromIdx?.lastOpenedAt,
    };
    byDir.set(dir, summary);
  }

  return Array.from(byDir.values()).sort((a, b) => {
    const ta = a.lastOpenedAt ?? '';
    const tb = b.lastOpenedAt ?? '';
    if (ta !== tb) return ta < tb ? 1 : -1;
    return a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0;
  });
}

export async function readPlanDataFile(
  runDir: string,
  manifest: Manifest,
  kind: PlanDataKind,
  planId: string,
): Promise<unknown[] | null> {
  const plan = manifest.plans?.find((p) => p.id === planId);
  if (!plan || typeof plan.fileKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(plan.fileKey)) {
    return null;
  }
  const base = path.resolve(runDir);
  const file = path.resolve(base, kind, plan.fileKey + '.json');
  if (!file.startsWith(base + path.sep)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw err;
  }
}

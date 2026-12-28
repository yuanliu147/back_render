import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CandidateItem,
  CandidateSnapshot,
  DailyRow,
  Manifest,
  PositionItem,
  PositionSnapshot,
  Trade,
} from '../src/shared/types';
import { ensureBuilt } from './helpers/ensureBuilt';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_BIN = path.join(ROOT, 'bin', 'back-render.mjs');
const PY_DIR = path.join(ROOT, 'python');
const GEN_SCRIPT = path.join(ROOT, 'examples', 'generate_fixtures.py');
const EXPORT_SCRIPT = path.join(ROOT, 'examples', 'export_mb_replay.py');
const REAL_PKL =
  '/Users/admin/WorkSpace/quant-trading/sector_rotation_research/outputs/mb_2w_backtest/backtest_results.pkl';

const TRUNC_FIELDS = [
  'sellDate',
  'sellPrice',
  'pnlNet',
  'retNet',
  'exitReason',
  'divCash',
  'holdDays',
] as const;

interface CliOpenResult {
  runId: string;
  runDir: string;
  url: string | null;
  offlineHtml: string | null;
}

let tmpRoot = '';
let fixturesDir = '';
let env: NodeJS.ProcessEnv = {};
let py = 'python3';

function runPy(code: string, extraEnv: Record<string, string> = {}): string {
  return execFileSync(py, ['-B', '-c', code], {
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function runPyFile(script: string, args: string[], timeout = 120_000): string {
  return execFileSync(py, ['-B', script, ...args], {
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function runCliOpen(args: string[]): CliOpenResult {
  const stdout = execFileSync(process.execPath, [CLI_BIN, 'open', ...args, '--no-open', '--json'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout) as CliOpenResult;
}

function readJson<T>(absPath: string): T {
  return JSON.parse(fs.readFileSync(absPath, 'utf8')) as T;
}

function readRunManifest(runDir: string): Manifest {
  return readJson<Manifest>(path.join(runDir, 'manifest.json'));
}

function itemsAt<T extends { date: string; items: U[] }, U>(snaps: T[], date: string): U[] {
  let out: U[] = [];
  for (const s of snaps) {
    if (s.date <= date) out = s.items;
    else break;
  }
  return out;
}

function collectJsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...collectJsonFiles(p));
    else if (ent.isFile() && ent.name.endsWith('.json')) out.push(p);
  }
  return out;
}

function detectPython(): string {
  const candidates = [process.env.PYTHON, 'python3', 'python3.13'].filter((v): v is string => !!v);
  for (const c of candidates) {
    try {
      execFileSync(c, ['-B', '-c', 'import sys; assert sys.version_info >= (3, 10)'], {
        env,
        stdio: 'ignore',
        timeout: 10_000,
      });
      return c;
    } catch {
      // 尝试下一个候选解释器
    }
  }
  throw new Error('未找到可用的 Python >= 3.10 解释器');
}

beforeAll(async () => {
  await ensureBuilt();
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'br-py-test-'));
  env = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: '1',
    BACK_RENDER_HOME: path.join(tmpRoot, 'home'),
    BACK_RENDER_BROWSER_CMD: 'true',
    BACK_RENDER_BIN: `${process.execPath} ${CLI_BIN}`,
  };
  delete env.FAKE_BR_FAIL;
  delete env.FAKE_BR_SLEEP;
  py = detectPython();
}, 120_000);

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  for (const sub of ['python', 'examples']) {
    if (fs.existsSync(path.join(ROOT, sub, '__pycache__'))) {
      throw new Error(`发现违规生成的字节码目录: ${sub}/__pycache__`);
    }
  }
});

describe('python/replay_helper.py（零依赖清洗与 CLI 封装）', () => {
  it('clean_value 判别顺序：FakeDF、同时有 to_dict/tolist 的 FakeSeries 等鸭式对象转换正确且不依赖第三方库', () => {
    const script = `
import sys, json
class BlockThirdParty:
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in ('pandas', 'numpy'):
            raise ImportError('replay_helper 禁止依赖第三方库: ' + fullname)
        return None
sys.meta_path.insert(0, BlockThirdParty())
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
assert replay_helper.clean_value is replay_helper._clean
assert 'pandas' not in sys.modules

class FakeDF:
    columns = ['a', 'b']
    def to_dict(self, orient=None):
        assert orient == 'records', orient
        return [{'a': 1, 'b': float('nan')}, {'a': float('inf'), 'b': -float('inf')}]

class FakeSeries:
    def __init__(self):
        self.index = [0, 1]
    def to_dict(self):
        return {0: 1.5, 1: 2.5}
    def tolist(self):
        return [1.5, 2.5]

class FakeArr:
    def tolist(self):
        return [[1, 2], [3, 4]]

class FakeItem:
    def item(self):
        return float('nan')

class FakeDay:
    def strftime(self, fmt):
        assert fmt == '%Y-%m-%d'
        return '2023-05-06'

class FakeToDictOnly:
    def to_dict(self):
        return {'x': float('nan')}

s_res = replay_helper.clean_value(FakeSeries())
assert isinstance(s_res, list) and s_res == [1.5, 2.5]
out = {
    'df': replay_helper.clean_value(FakeDF()),
    's': s_res,
    'arr': replay_helper.clean_value(FakeArr()),
    'item': replay_helper.clean_value(FakeItem()),
    'day': replay_helper.clean_value(FakeDay()),
    'toDictOnly': replay_helper.clean_value(FakeToDictOnly()),
    'nested': replay_helper.clean_value({'t': (1, 2), 'f': [float('nan'), float('inf'), 0]}),
}
print(json.dumps(out, ensure_ascii=False, allow_nan=False))
`;
    const out = JSON.parse(runPy(script));
    expect(out).toEqual({
      df: [
        { a: 1, b: null },
        { a: null, b: null },
      ],
      s: [1.5, 2.5],
      arr: [
        [1, 2],
        [3, 4],
      ],
      item: null,
      day: '2023-05-06',
      toDictOnly: { x: null },
      nested: { t: [1, 2], f: [null, null, 0] },
    });
  });

  it('真实 pandas DataFrame/Series/numpy 数组/np.int64/np.float64(nan)/Timestamp 自动转换（不 skip）', () => {
    const script = `
import sys, json
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
assert 'pandas' not in sys.modules, 'replay_helper 自身不得 import pandas'
import pandas as pd, numpy as np
payload = {
    'df': pd.DataFrame({'code': [1], 'dt': [pd.Timestamp('2023-01-05')]}),
    's': pd.Series([1.5, float('nan')], index=['a', 'b']),
    'arr': np.array([[1, 2], [3, 4]]),
    'n': np.int64(5),
    'fn': np.float64('nan'),
}
print(json.dumps(replay_helper.clean_value(payload), ensure_ascii=False, allow_nan=False))
`;
    const out = runPy(script);
    expect(JSON.parse(out)).toEqual({
      df: [{ code: 1, dt: '2023-01-05' }],
      s: [1.5, null],
      arr: [
        [1, 2],
        [3, 4],
      ],
      n: 5,
      fn: null,
    });
  });

  it('open_backtest_replay 深拷贝不改原 payload、合并参数、shlex 拆 BACK_RENDER_BIN、timeout_s 与非零码报错', () => {
    const fakeBin = path.join(tmpRoot, 'fake-br.mjs');
    const captureFile = path.join(tmpRoot, 'fake-br-capture.json');
    fs.writeFileSync(
      fakeBin,
      `
import fs from 'node:fs';
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const text = Buffer.concat(chunks).toString('utf8');
if (process.env.FAKE_BR_SLEEP) {
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_BR_SLEEP)));
}
if (process.env.FAKE_BR_FAIL === '1') {
  process.stderr.write('模拟失败 stderr 详情');
  process.exit(3);
}
const cap = process.env.FAKE_BR_CAPTURE;
const prev = cap && fs.existsSync(cap) ? JSON.parse(fs.readFileSync(cap, 'utf8')) : [];
prev.push({ argv: process.argv.slice(2), stdin: JSON.parse(text), home: process.env.BACK_RENDER_HOME });
if (cap) fs.writeFileSync(cap, JSON.stringify(prev));
process.stdout.write(JSON.stringify({ runId: 'fake-run', runDir: '/fake/run', url: null, offlineHtml: null }));
`,
    );
    const fakeEnv = {
      BACK_RENDER_BIN: `${process.execPath} ${fakeBin}`,
      FAKE_BR_CAPTURE: captureFile,
    };

    const script1 = `
import sys, json, math
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
payload = {
    'title': '原 payload',
    'dataSources': {'stocks': {'type': 'baostock-sqlite', 'path': '/db/a.db'}},
    'daily': [{'date': '2023-01-05', 'equity': float('nan')}],
}
r1 = replay_helper.open_backtest_replay(
    payload, open_browser=False, data_end_date='2023-06-30', run_id='run-甲',
    data_sources={'boards': {'type': 'ths-sqlite', 'path': '/db/b.db'}},
    extra_args=['--title', '中文 标题'], timeout_s=20,
)
assert isinstance(r1, dict) and r1['runId'] == 'fake-run'
assert 'dataEndDate' not in payload
assert list(payload['dataSources'].keys()) == ['stocks']
assert math.isnan(payload['daily'][0]['equity'])

r2 = replay_helper.open_backtest_replay({'daily': []}, open_browser=True)
assert isinstance(r2, dict)
print(json.dumps({'ok': True}))
`;
    expect(JSON.parse(runPy(script1, fakeEnv))).toEqual({ ok: true });
    const calls = readJson<Array<{ argv: string[]; stdin: Record<string, any>; home: string }>>(captureFile);
    expect(calls).toHaveLength(2);
    expect(calls[0].argv).toEqual([
      'open',
      '--stdin-json',
      '--json',
      '--no-open',
      '--run-id',
      'run-甲',
      '--title',
      '中文 标题',
    ]);
    expect(calls[0].stdin.dataEndDate).toBe('2023-06-30');
    expect(calls[0].stdin.daily[0].equity).toBeNull();
    expect(calls[0].stdin.dataSources).toEqual({
      stocks: { type: 'baostock-sqlite', path: '/db/a.db' },
      boards: { type: 'ths-sqlite', path: '/db/b.db' },
    });
    expect(calls[0].home).toBe(env.BACK_RENDER_HOME);
    expect(calls[1].argv).toEqual(['open', '--stdin-json', '--json']);
    expect(calls[1].stdin).not.toHaveProperty('dataEndDate');

    // 非 0 退出码抛 RuntimeError
    const failScript = `
import sys, json
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
try:
    replay_helper.open_backtest_replay({'daily': []}, open_browser=False)
except RuntimeError as e:
    print(json.dumps({'err': str(e)}, ensure_ascii=False))
else:
    raise AssertionError('预期抛出 RuntimeError')
`;
    const failRes = JSON.parse(runPy(failScript, { ...fakeEnv, FAKE_BR_FAIL: '1' })) as { err: string };
    expect(failRes.err).toContain('back-render 调用失败 (code=3)');
    expect(failRes.err).toContain('模拟失败 stderr 详情');

    // timeout_s 确实传给 subprocess.run(timeout=...)
    const timeoutScript = `
import sys, json, subprocess
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
try:
    replay_helper.open_backtest_replay({'daily': []}, open_browser=False, timeout_s=0.5)
except subprocess.TimeoutExpired:
    print(json.dumps({'timeout': True}))
else:
    raise AssertionError('预期触发 subprocess.TimeoutExpired')
`;
    expect(
      JSON.parse(runPy(timeoutScript, { ...fakeEnv, FAKE_BR_SLEEP: '3000' })),
    ).toEqual({ timeout: true });
  });

  it('open_backtest_replay 通过 BACK_RENDER_BIN 真实调用本仓库 CLI stdin 通路（隔离 HOME、不拉服务）', () => {
    const script = `
import sys, json
sys.path.insert(0, ${JSON.stringify(PY_DIR)})
import replay_helper
payload = {
    'title': 'stdin 中文标题验证',
    'initCash': 20000,
    'daily': [
        {'date': '2023-01-04', 'equity': 20000, 'cash': 20000},
        {'date': '2023-01-05', 'equity': 20500, 'cash': 20000},
    ],
}
res = replay_helper.open_backtest_replay(
    payload, open_browser=False, run_id='py-helper-stdin-1',
    data_sources={'stocks': {'type': 'baostock-sqlite', 'path': '/tmp/nonexistent-stocks.db'}},
    timeout_s=30,
)
print(json.dumps(res, ensure_ascii=False))
`;
    const res = JSON.parse(runPy(script)) as CliOpenResult;
    expect(res.runId).toBe('py-helper-stdin-1');
    expect(res.url).toBeNull();
    expect(fs.existsSync(path.join(res.runDir, 'manifest.json'))).toBe(true);
    // 确保 runDir 在隔离 BACK_RENDER_HOME 下，未触碰默认目录
    expect(res.runDir.startsWith(String(env.BACK_RENDER_HOME))).toBe(true);
    const manifest = readRunManifest(res.runDir);
    expect(manifest.title).toBe('stdin 中文标题验证');
    expect(manifest.initCash).toBe(20000);
    expect(manifest.dataSources?.stocks?.path).toBe('/tmp/nonexistent-stocks.db');
  });
});

describe('examples/generate_fixtures.py 夹具生成与 CLI 规范化', () => {
  beforeAll(() => {
    fixturesDir = path.join(tmpRoot, 'fixtures');
    runPyFile(GEN_SCRIPT, ['--out', fixturesDir], 60_000);
  }, 60_000);

  it('生成全部约定文件（含 fixtures_meta.json），不生成孤立 sector_scores.json，CSV 含裸 1 与 000001', () => {
    const expectedFiles = [
      'two_layer.json',
      'stock_only_nav.csv',
      'stock_only_trades.csv',
      'sector_only.json',
      'sector_only_nav.csv',
      'sector_only_trades.csv',
      'nav_only.csv',
      'fixtures_meta.json',
    ];
    for (const f of expectedFiles) {
      expect(fs.existsSync(path.join(fixturesDir, f)), `缺少 ${f}`).toBe(true);
    }
    expect(fs.existsSync(path.join(fixturesDir, 'sector_scores.json'))).toBe(false);

    const meta = readJson<{
      dates: string[];
      changeStockCode: string;
      prevDate: string;
      changeDate: string;
      newStatusNote: string;
      newFactorKey: string;
      newFactorValue: number;
    }>(path.join(fixturesDir, 'fixtures_meta.json'));
    expect(meta.dates.length).toBeGreaterThan(400);
    expect(meta.dates[0] >= '2022-01-01').toBe(true);
    expect(meta.dates[meta.dates.length - 1] <= '2023-12-31').toBe(true);
    expect(meta.changeStockCode).toBe('600000');
    expect(meta.prevDate).toBe(meta.dates[23]);
    expect(meta.changeDate).toBe(meta.dates[24]);
    expect(meta.newStatusNote).toBe('明日拟卖');
    expect(meta.newFactorKey).toBe('强度');
    expect(meta.newFactorValue).toBe(99);

    const rawCsv = fs.readFileSync(path.join(fixturesDir, 'stock_only_trades.csv'), 'utf8');
    const lines = rawCsv.trim().split(/\r?\n/);
    expect(lines[0].split(',')).toEqual([
      'code',
      'name',
      'buy_date',
      'buy_price',
      'sell_date',
      'sell_price',
      'shares',
      'ind_code',
    ]);
    expect(lines.slice(1).some((l) => l.startsWith('1,'))).toBe(true);
    expect(lines.slice(1).some((l) => l.startsWith('000001,'))).toBe(true);
  });

  it('two_layer 原始结构满足首日持仓差异、600000 第 24 索引跳变、600519 纯候选与跨期交易要求', () => {
    const meta = readJson<{ dates: string[] }>(path.join(fixturesDir, 'fixtures_meta.json'));
    const raw = readJson<{
      defaultPlan: string;
      sectorScores: { dates: string[]; codes: string[]; values: number[][] };
      byPlan: Record<
        string,
        {
          label: string;
          daily: { date: string }[];
          positions: { date: string; code: string; shares: number; statusNote?: string; factors?: Record<string, number> }[];
          candidates: { date: string; code: string }[];
          trades: Record<string, any>[];
        }
      >;
    }>(path.join(fixturesDir, 'two_layer.json'));

    expect(raw.defaultPlan).toBe('P1');
    expect(Object.keys(raw.byPlan)).toEqual(expect.arrayContaining(['P1', 'P3']));
    for (const ssRow of raw.sectorScores.values) {
      expect(ssRow.length).toBe(raw.sectorScores.dates.length);
    }
    expect(raw.sectorScores.codes).toEqual(expect.arrayContaining(['881101', '881157', '881127']));

    const p1 = raw.byPlan.P1;
    const p3 = raw.byPlan.P3;
    expect(p1.label).toContain('P1');
    expect(p3.label).toContain('P3');
    expect(p1.daily.map((d) => d.date)).toEqual(meta.dates);
    expect(p3.daily.map((d) => d.date)).toEqual(meta.dates);

    // 600519 在 P1/P3 中只候选从未持仓
    for (const plan of [p1, p3]) {
      expect(plan.positions.every((p) => p.code !== '600519')).toBe(true);
      for (const d of meta.dates) {
        expect(plan.candidates.some((c) => c.date === d && c.code === '600519')).toBe(true);
      }
    }

    // 第 20..28 索引 shares 不变，第 24 索引 statusNote/factors 跳变
    const sharesAt = (idx: number) =>
      p1.positions.filter((p) => p.date === meta.dates[idx] && p.code === '600000');
    const baseShares = sharesAt(23)[0].shares;
    for (let i = 20; i <= 28; i++) {
      const list = sharesAt(i);
      expect(list).toHaveLength(1);
      expect(list[0].shares).toBe(baseShares);
      if (i < 24) {
        expect(list[0].statusNote).toBe('持有');
        expect(list[0].factors?.['强度']).toBe(10);
      } else {
        expect(list[0].statusNote).toBe('明日拟卖');
        expect(list[0].factors?.['强度']).toBe(99);
      }
    }
    // dates[30] 仍持有，dates[31] 起不再持有
    expect(sharesAt(30)).toHaveLength(1);
    expect(sharesAt(31)).toHaveLength(0);

    // 每个方案均含跨 2022-12-30 平仓且原字段完整的交易
    for (const plan of [p1, p3]) {
      const cross = plan.trades.find(
        (t) => String(t.buyDate) <= '2022-12-15' && String(t.sellDate) >= '2023-01-05',
      );
      expect(cross).toBeTruthy();
      expect(cross!.sellPrice).not.toBeNull();
      expect(cross!.exitReason).toBe('止损');
      expect(cross!.divCash).toBe(66);
      expect(cross!.holdDays).toBe(30);
      expect(cross!).not.toHaveProperty('sellPriceNote');
    }
  });

  it('CLI 默认打开 two_layer.json：双层为 true、P1/P3 方案、因子卡跳变与默认未截断跨期交易', () => {
    const meta = readJson<{ dates: string[]; prevDate: string; changeDate: string }>(
      path.join(fixturesDir, 'fixtures_meta.json'),
    );
    const res = runCliOpen([path.join(fixturesDir, 'two_layer.json')]);
    const m = readRunManifest(res.runDir);
    const planIds = m.plans.map((p) => p.id);
    expect(planIds).toEqual(expect.arrayContaining(['P1', 'P3']));
    expect(m.defaultPlan).toBe('P1');
    expect(m.layers?.sector).toBe(true);
    expect(m.layers?.stock).toBe(true);

    const dP1 = readJson<DailyRow[]>(path.join(res.runDir, 'daily', `${m.plans.find((p) => p.id === 'P1')!.fileKey}.json`));
    const dP3 = readJson<DailyRow[]>(path.join(res.runDir, 'daily', `${m.plans.find((p) => p.id === 'P3')!.fileKey}.json`));
    const maxDailyDate = [...dP1, ...dP3].map((r) => r.date).sort().slice(-1)[0];
    expect(m.dataEndDate).toBe(maxDailyDate);
    expect(m.dataEndDate <= '2023-12-31').toBe(true);
    expect(dP1.length).toBeGreaterThan(400);
    expect(dP3.length).toBeGreaterThan(400);
    expect(dP1[0].equity).not.toBe(dP3[0].equity);

    expect(m.sectorScores).toBeTruthy();
    expect(m.sectorScores!.dates.length).toBeGreaterThan(400);
    for (const row of m.sectorScores!.values) {
      expect(row.length).toBe(m.sectorScores!.dates.length);
    }

    const p1Meta = m.plans.find((p) => p.id === 'P1')!;
    const p3Meta = m.plans.find((p) => p.id === 'P3')!;
    const posP1 = readJson<PositionSnapshot[]>(path.join(res.runDir, 'positions', `${p1Meta.fileKey}.json`));
    const posP3 = readJson<PositionSnapshot[]>(path.join(res.runDir, 'positions', `${p3Meta.fileKey}.json`));
    expect(posP1.length).toBeGreaterThan(0);
    expect(posP3.length).toBeGreaterThan(0);

    const day0P1 = itemsAt<PositionSnapshot, PositionItem>(posP1, meta.dates[0]);
    const day0P3 = itemsAt<PositionSnapshot, PositionItem>(posP3, meta.dates[0]);
    expect(day0P1[0]?.code).toBe('600000');
    expect(day0P3[0]?.code).toBe('000001');
    expect(day0P1[0]?.code).not.toBe(day0P3[0]?.code);

    // 因子卡当日性：prevDate(23) 与 changeDate(24) 还原后的 statusNote/factors/shares
    const prev600000 = itemsAt<PositionSnapshot, PositionItem>(posP1, meta.prevDate).find(
      (it) => it.code === '600000',
    )!;
    const chg600000 = itemsAt<PositionSnapshot, PositionItem>(posP1, meta.changeDate).find(
      (it) => it.code === '600000',
    )!;
    expect(prev600000.statusNote).toBe('持有');
    expect(prev600000.factors?.['强度']).toBe(10);
    expect(chg600000.statusNote).toBe('明日拟卖');
    expect(chg600000.factors?.['强度']).toBe(99);
    expect(chg600000.shares).toBe(prev600000.shares);
    expect(posP1.some((s) => s.date === meta.changeDate)).toBe(true);
    // dates[31] 600000 已不在持仓（卖出日），供「当日未持仓」E2E
    expect(
      itemsAt<PositionSnapshot, PositionItem>(posP1, meta.dates[31]).some((it) => it.code === '600000'),
    ).toBe(false);

    // 600519 只在候选从未持仓
    const candP1 = readJson<CandidateSnapshot[]>(
      path.join(res.runDir, 'candidates', `${p1Meta.fileKey}.json`),
    );
    expect(candP1.length).toBeGreaterThan(0);
    expect(
      itemsAt<CandidateSnapshot, CandidateItem>(candP1, meta.dates[0]).some((it) => it.code === '600519'),
    ).toBe(true);
    expect(
      posP1.every((s) => s.items.every((it) => it.code !== '600519')) &&
        posP3.every((s) => s.items.every((it) => it.code !== '600519')),
    ).toBe(true);

    // 默认截止（max daily）下跨期交易保持完整卖出字段，未平仓交易为 null
    for (const pm of [p1Meta, p3Meta]) {
      const trades = readJson<Trade[]>(path.join(res.runDir, 'trades', `${pm.fileKey}.json`));
      const cross = trades.find((t) => t.id === 'cross-cut-1' || (t.buyDate <= '2022-12-15' && t.sellDate && t.sellDate >= '2023-01-05'));
      expect(cross).toBeTruthy();
      expect(cross!.sellDate).toBeTruthy();
      expect(cross!.sellPrice).not.toBeNull();
      expect(cross!.pnlNet).not.toBeNull();
      expect(cross!.retNet).not.toBeNull();
      expect(cross!.exitReason).toBe('止损');
      expect(cross!.divCash).toBe(66);
      expect(cross!.holdDays).toBe(30);
      const unclosed = trades.filter((t) => t.sellDate === null);
      expect(unclosed.length).toBeGreaterThan(0);
      for (const t of unclosed) {
        expect(t.sellPrice).toBeNull();
        expect(t.exitReason).toBeNull();
      }
    }

    const eventsP1 = readJson<{ date: string }[]>(path.join(res.runDir, 'events', `${p1Meta.fileKey}.json`));
    expect(eventsP1.length).toBeGreaterThan(0);
  });

  it('CLI 指定 --data-end-date 2022-12-30：全实体物理截断且跨期交易 7 字段全 null（sellDate==null 数 > 0）', () => {
    const res = runCliOpen([
      path.join(fixturesDir, 'two_layer.json'),
      '--data-end-date',
      '2022-12-30',
    ]);
    const m = readRunManifest(res.runDir);
    expect(m.dataEndDate).toBe('2022-12-30');
    expect(m.sectorScores).toBeTruthy();
    expect(m.sectorScores!.dates.every((d) => d <= '2022-12-30')).toBe(true);
    expect(m.sectorScores!.values.every((r) => r.length === m.sectorScores!.dates.length)).toBe(true);

    for (const pm of m.plans) {
      const daily = readJson<DailyRow[]>(path.join(res.runDir, 'daily', `${pm.fileKey}.json`));
      expect(daily.every((r) => r.date <= '2022-12-30')).toBe(true);
      expect(daily.length).toBeGreaterThan(0);

      const pos = readJson<PositionSnapshot[]>(path.join(res.runDir, 'positions', `${pm.fileKey}.json`));
      expect(pos.every((s) => s.date <= '2022-12-30')).toBe(true);
      const cand = readJson<CandidateSnapshot[]>(path.join(res.runDir, 'candidates', `${pm.fileKey}.json`));
      expect(cand.every((s) => s.date <= '2022-12-30')).toBe(true);
      const ev = readJson<{ date: string }[]>(path.join(res.runDir, 'events', `${pm.fileKey}.json`));
      expect(ev.every((e) => e.date <= '2022-12-30')).toBe(true);

      const trades = readJson<Trade[]>(path.join(res.runDir, 'trades', `${pm.fileKey}.json`));
      expect(trades.every((t) => t.buyDate <= '2022-12-30')).toBe(true);
      const nullSells = trades.filter((t) => t.sellDate === null);
      expect(nullSells.length).toBeGreaterThan(0);
      for (const t of trades) {
        if (t.sellDate == null) {
          for (const k of TRUNC_FIELDS) expect(t[k]).toBeNull();
        } else {
          expect(t.sellDate <= '2022-12-30').toBe(true);
        }
        expect(t).not.toHaveProperty('sell_amount');
        expect(t).not.toHaveProperty('stamp_tax');
      }
      const cross = trades.find((t) => t.id === 'cross-cut-1' || (t.code === '600036' && t.buyDate >= '2022-12-01' && t.buyDate <= '2022-12-15'));
      expect(cross).toBeTruthy();
      for (const k of TRUNC_FIELDS) expect(cross![k]).toBeNull();
    }
  });

  it('CLI CSV 纯个股：裸 1 补零为 000001、推导持仓持有到最后一天、ind_code 映射 sectorCode、无板块层', () => {
    const res = runCliOpen([
      '--nav',
      path.join(fixturesDir, 'stock_only_nav.csv'),
      '--trades',
      path.join(fixturesDir, 'stock_only_trades.csv'),
    ]);
    const m = readRunManifest(res.runDir);
    expect(m.layers?.stock).toBe(true);
    expect(m.layers?.sector).not.toBe(true);
    const pm = m.plans[0];
    const daily = readJson<DailyRow[]>(path.join(res.runDir, 'daily', `${pm.fileKey}.json`));
    const lastDate = daily[daily.length - 1].date;
    const pos = readJson<PositionSnapshot[]>(path.join(res.runDir, 'positions', `${pm.fileKey}.json`));
    expect(pos.length).toBeGreaterThan(0);

    const lastItems = itemsAt<PositionSnapshot, PositionItem>(pos, lastDate);
    const held000001 = lastItems.find((it) => it.code === '000001');
    expect(held000001).toBeTruthy();
    expect(held000001!.shares).toBe(1000);
    expect(held000001!.sectorCode).toBe('881101');
    expect(lastItems.some((it) => it.code === '1')).toBe(false);

    const trades = readJson<Trade[]>(path.join(res.runDir, 'trades', `${pm.fileKey}.json`));
    const openTrade = trades.find((t) => t.sellDate === null && t.code === '000001');
    expect(openTrade).toBeTruthy();
    expect(openTrade!.sectorCode).toBe('881101');
  });

  it('CLI 纯板块（JSON 与 CSV 两种入口）：自动推断 board、layers.sector=true 且 stock=false、sectorScores 存在', () => {
    const resJson = runCliOpen([path.join(fixturesDir, 'sector_only.json')]);
    const mJson = readRunManifest(resJson.runDir);
    expect(mJson.layers?.sector).toBe(true);
    expect(mJson.layers?.stock).toBe(false);
    expect(mJson.sectorScores).toBeTruthy();
    expect(mJson.sectorScores!.dates.length).toBeGreaterThan(0);

    const pmJ = mJson.plans[0];
    const tradesJ = readJson<Trade[]>(path.join(resJson.runDir, 'trades', `${pmJ.fileKey}.json`));
    expect(tradesJ.length).toBeGreaterThan(0);
    expect(tradesJ.every((t) => t.type === 'board')).toBe(true);
    const codesJ = new Set(tradesJ.map((t) => t.code));
    for (const c of ['881101', '881157', '881127']) expect(codesJ.has(c)).toBe(true);
    const posJ = readJson<PositionSnapshot[]>(
      path.join(resJson.runDir, 'positions', `${pmJ.fileKey}.json`),
    );
    expect(posJ.length).toBeGreaterThan(0);
    expect(posJ.every((s) => s.items.every((it) => it.type === 'board'))).toBe(true);

    const resCsv = runCliOpen([
      '--nav',
      path.join(fixturesDir, 'sector_only_nav.csv'),
      '--trades',
      path.join(fixturesDir, 'sector_only_trades.csv'),
    ]);
    const mCsv = readRunManifest(resCsv.runDir);
    expect(mCsv.layers?.sector).toBe(true);
    expect(mCsv.layers?.stock).toBe(false);
    const tradesC = readJson<Trade[]>(
      path.join(resCsv.runDir, 'trades', `${mCsv.plans[0].fileKey}.json`),
    );
    expect(tradesC.every((t) => t.type === 'board')).toBe(true);
  });

  it('CLI 纯净值 nav_only.csv：单位净值折算且无板块/个股层', () => {
    const res = runCliOpen(['--nav', path.join(fixturesDir, 'nav_only.csv')]);
    const m = readRunManifest(res.runDir);
    expect(m.layers?.sector).toBe(false);
    expect(m.layers?.stock).toBe(false);
    const daily = readJson<DailyRow[]>(
      path.join(res.runDir, 'daily', `${m.plans[0].fileKey}.json`),
    );
    expect(daily.length).toBeGreaterThan(400);
    expect(daily[0].equity).not.toBeNull();
    expect(Math.abs(daily[0].equity! - 1_000_000)).toBeLessThan(1);
  });
});

describe('examples/export_mb_replay.py 真实回测导出与盲测红线', () => {
  it.runIf(fs.existsSync(REAL_PKL))(
    '导出真实 backtest_results.pkl（默认 --data-end-date 2023-12-31）：无 2024+ 数据、白名单与跨期清洗、可原子覆盖重跑',
    () => {
      const runDir = path.join(tmpRoot, 'mb-real-run');
      const stdout = runPyFile(EXPORT_SCRIPT, ['--out', runDir], 120_000);
      expect(stdout.trim().length).toBeGreaterThan(0);

      const m = readRunManifest(runDir);
      expect(m.dataEndDate <= '2023-12-31').toBe(true);
      expect(m.startDate).toBeTruthy();
      expect(m.startDate >= '2022-01-01').toBe(true);
      expect(m.initCash).toBe(20000);
      expect(m.title).toBeTruthy();
      expect(m.badges ?? []).toEqual(
        expect.arrayContaining(['本金 2 万元', '仅沪深主板', 'T+1 开盘成交', '零 2024+ 盲测数据']),
      );
      const planIds = m.plans.map((p) => p.id);
      expect(planIds).toHaveLength(2);
      expect(planIds).toEqual(expect.arrayContaining(['P3', 'P1']));

      const maxDates: string[] = [];
      for (const pm of m.plans) {
        const daily = readJson<DailyRow[]>(
          path.join(runDir, 'daily', `${pm.fileKey}.json`),
        );
        expect(daily.length).toBeGreaterThan(300);
        expect(daily.every((r) => r.date >= '2022-01-01' && r.date <= '2023-12-31')).toBe(true);
        const lastDate = daily[daily.length - 1].date;
        expect(lastDate <= '2023-12-31').toBe(true);
        maxDates.push(lastDate);

        const trades = readJson<Trade[]>(
          path.join(runDir, 'trades', `${pm.fileKey}.json`),
        );
        expect(trades.length).toBeGreaterThan(0);
        for (const t of trades) {
          expect(t.buyDate <= '2023-12-31').toBe(true);
          expect(t).not.toHaveProperty('sell_amount');
          expect(t).not.toHaveProperty('sell_comm');
          expect(t).not.toHaveProperty('stamp_tax');
          expect(t).not.toHaveProperty('sell_signal_date');
          if (t.sellDate == null) {
            for (const k of TRUNC_FIELDS) expect(t[k]).toBeNull();
          } else {
            expect(t.sellDate <= '2023-12-31').toBe(true);
            expect(t.sellPrice).not.toBeNull();
            expect(t.exitReason).not.toBeNull();
          }
        }

        const pos = readJson<PositionSnapshot[]>(
          path.join(runDir, 'positions', `${pm.fileKey}.json`),
        );
        expect(pos.length).toBeGreaterThan(0);
        expect(pos.every((s) => s.date <= '2023-12-31')).toBe(true);
        // 真实 factors 来自 peak_pnl_pct / entry_atr_pct（不编造 entry_ind_rank）
        const sampleItems = pos.flatMap((s) => s.items);
        expect(
          sampleItems.some((it) => it.factors && it.factors['峰值浮盈%'] !== undefined),
        ).toBe(true);
        expect(
          sampleItems.every((it) => !it.factors || !('买入时板块排名' in it.factors) || it.factors['买入时板块排名'] === null),
        ).toBe(true);

        if (pm.metrics) {
          expect(pm.metrics.length).toBeGreaterThanOrEqual(3);
          for (const mt of pm.metrics) {
            expect(typeof mt.label).toBe('string');
            expect(mt.label.length).toBeGreaterThan(0);
            expect(typeof mt.value).toBe('string');
          }
        }
      }
      maxDates.sort();
      expect(m.dataEndDate).toBe(maxDates[maxDates.length - 1]);

      const jsonFiles = collectJsonFiles(runDir);
      expect(jsonFiles.length).toBeGreaterThan(5);
      const allText = jsonFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      expect(allText.includes('2024-')).toBe(false);

      // 重跑到同一 --out（已存在的合法 back-render 目录）原子覆盖成功
      runPyFile(EXPORT_SCRIPT, ['--out', runDir], 120_000);
      expect(readRunManifest(runDir).dataEndDate).toBe(m.dataEndDate);
    },
    120_000,
  );

  it.runIf(fs.existsSync(REAL_PKL))(
    '真实导出指定 --data-end-date 2022-12-30：真实跨期交易触发非空 sellDate==null 清洗（7 字段全 null）',
    () => {
      const runDir = path.join(tmpRoot, 'mb-real-cut-run');
      runPyFile(EXPORT_SCRIPT, ['--out', runDir, '--data-end-date', '2022-12-30'], 120_000);
      const m = readRunManifest(runDir);
      expect(m.dataEndDate).toBe('2022-12-30');
      let nullSellCount = 0;
      for (const pm of m.plans) {
        const trades = readJson<Trade[]>(
          path.join(runDir, 'trades', `${pm.fileKey}.json`),
        );
        for (const t of trades) {
          expect(t.buyDate <= '2022-12-30').toBe(true);
          if (t.sellDate == null) {
            nullSellCount++;
            for (const k of TRUNC_FIELDS) expect(t[k]).toBeNull();
          } else {
            expect(t.sellDate <= '2022-12-30').toBe(true);
          }
        }
        const daily = readJson<DailyRow[]>(
          path.join(runDir, 'daily', `${pm.fileKey}.json`),
        );
        expect(daily.every((r) => r.date <= '2022-12-30')).toBe(true);
      }
      expect(nullSellCount).toBeGreaterThan(0);
    },
    120_000,
  );
});

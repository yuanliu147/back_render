import { Command, Option } from 'commander';

export interface CliActions {
  open: (input: string | undefined, opts: Record<string, any>) => Promise<void>;
  build: (input: string, opts: Record<string, any>) => Promise<void>;
  serve: (opts: Record<string, any>) => Promise<void>;
  stop: (opts: Record<string, any>) => Promise<void>;
  runs: (opts: Record<string, any>) => Promise<void>;
  openRun: (runId: string, opts: Record<string, any>) => Promise<void>;
}

const KNOWN_COMMANDS = new Set(['open', 'build', 'serve', 'stop', 'runs', 'open-run', 'help']);

/** 默认子命令省略：首个参数非已知子命令且非帮助/版本参数时自动插入 'open' */
export function normalizeArgv(argv: string[]): string[] {
  if (argv.length === 0) return argv;
  const first = argv[0];
  if (KNOWN_COMMANDS.has(first)) return argv;
  if (first === '-h' || first === '--help' || first === '-V' || first === '--version') return argv;
  return ['open', ...argv];
}

function collectRepeat(val: string, prev: string[]): string[] {
  return prev.concat(val);
}

export function createProgram(actions: CliActions): Command {
  const program = new Command();
  program
    .name('back-render')
    .description('回测复盘可视化 CLI：规范化回测数据并在浏览器中回放')
    .version('0.1.0')
    .exitOverride()
    .action(() => {
      program.outputHelp();
    });

  program
    .command('open')
    .description('规范化并打开回测记录（默认主命令，可直接 back-render <input>）')
    .argument('[input]', 'payload JSON 路径、标准 run 目录或已注册的 runId')
    .option('--stdin-json', '从标准输入读取 JSON payload')
    .option('--nav <path>', '净值 CSV 或 JSON 路径')
    .option('--trades <path>', '成交 CSV/JSON 路径')
    .option('--positions <path>', '持仓 CSV/JSON 路径')
    .option('--events <path>', '事件 CSV/JSON 路径')
    .option('--candidates <path>', '候选股 CSV/JSON 路径')
    .option('--col-map <json>', '列名映射 JSON（{规范字段: 原始列名}）')
    .option('--nav-is-unit', '输入为单位净值')
    .option('--out <dir>', 'run 目录精确输出路径（不可与 --run-id 同用）')
    .option('--run-id <id>', '指定 runId（默认目录名）')
    .option('--title <str>', '报告标题')
    .option('--init-cash <num>', '初始资金')
    .option('--data-end-date <date>', '盲测硬截止日 YYYY-MM-DD')
    .option('--default-plan <id>', '默认展示方案 id')
    .option('--plan <id>', '单文件输入的方案 id（默认 main）')
    .option('--plan-label <str>', '方案显示名称')
    .option('--data-source <role=type:path>', '数据源覆盖（可重复）', collectRepeat, [])
    .option('--data-sources-file <json>', 'dataSources JSON 配置文件路径')
    .option('--no-open', '只生成并注册 run，不启动服务、不打开浏览器')
    .option('--no-browser', '启动/复用服务但不弹出浏览器')
    .option('--offline', '生成离线静态站点（file:// 直接打开）')
    .option('--offline-out <dir>', '离线站点输出目录（默认 <runDir>-offline）')
    .option('--positions-only', '离线导出仅包含持仓与成交个股')
    .option('--max-offline-stocks <n>', '离线导出个股数量上限（默认 1500）')
    .option('--include-codes <codes>', '离线额外包含的代码（逗号分隔）')
    .option('--json', 'stdout 仅输出 JSON 结果')
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.open(args[0] as string | undefined, cmd.opts());
    });

  program
    .command('build')
    .description('导出可 zip 分享的离线静态站点目录')
    .argument('<input>', '标准 run 目录或原始 payload JSON 文件')
    .option('--out <dir>', '离线站点目录精确路径（默认 <runDir>-offline）')
    .option('--open', '导出完成后用浏览器打开 index.html（默认不弹窗）')
    .option('--positions-only', '只导持仓与成交个股')
    .option('--max-offline-stocks <n>', '个股导出数量上限（默认 1500）')
    .option('--include-codes <codes>', '额外指定包含的代码（逗号分隔）')
    .option('--data-sources-file <json>', 'dataSources JSON 文件路径')
    .option('--json', 'stdout 仅输出 JSON 结果')
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.build(args[0] as string, cmd.opts());
    });

  program
    .command('serve')
    .description('启动本地 HTTP 服务（仅监听 127.0.0.1）')
    .option('--port <n>', '起始监听端口（默认读配置 serverPort 或 18765，被占自动顺延）')
    .option('--host <h>', '监听地址（仅允许 127.0.0.1，默认 127.0.0.1）')
    .addOption(new Option('--daemon-child', '内部参数：后台守护子进程').hideHelp())
    .addOption(new Option('--br-home <path>', '内部参数：home 目录').hideHelp())
    .addOption(new Option('--br-runs-dir <path>', '内部参数：runs 目录').hideHelp())
    .addOption(new Option('--br-cache-dir <path>', '内部参数：cache 目录').hideHelp())
    .addOption(new Option('--br-config-file <path>', '内部参数：config 文件路径').hideHelp())
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.serve(cmd.opts());
    });

  program
    .command('stop')
    .description('停止当前环境的后台常驻服务')
    .option('--json', 'stdout 仅输出 JSON 结果')
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.stop(cmd.opts());
    });

  program
    .command('runs')
    .description('列出可发现的全部回测记录')
    .option('--json', 'stdout 仅输出 JSON 数组')
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.runs(cmd.opts());
    });

  program
    .command('open-run')
    .description('打开已注册的 run（按 runId 查找）')
    .argument('<runId>', '已注册或默认 runs 目录下的 runId')
    .option('--no-open', '只查找不打开')
    .option('--no-browser', '不弹出浏览器')
    .option('--json', 'stdout 仅输出 JSON 结果')
    .exitOverride()
    .action(async (...args: unknown[]) => {
      const cmd = args[args.length - 1] as Command;
      await actions.openRun(args[0] as string, cmd.opts());
    });

  return program;
}

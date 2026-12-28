import { spawn } from 'node:child_process';

/** 按 Buffer 收集 stdin 全部字节后一次性 UTF-8 解码，避免多字节汉字跨 chunk 出现 U+FFFD */
export async function readStdinUtf8(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 打开浏览器：BACK_RENDER_BROWSER_CMD 非空时按空白拆分命令与前置参数，全部 detached + stdio ignore + unref */
export function openBrowser(url: string): void {
  const custom = process.env.BACK_RENDER_BROWSER_CMD?.trim();
  let child;
  if (custom) {
    const parts = custom.split(/\s+/).filter(Boolean);
    child = spawn(parts[0], [...parts.slice(1), url], { detached: true, stdio: 'ignore' });
  } else if (process.platform === 'darwin') {
    child = spawn('open', [url], { detached: true, stdio: 'ignore' });
  } else if (process.platform === 'win32') {
    child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
  } else {
    child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  }
  child.on('error', (err) => {
    console.error('[back-render] 打开浏览器失败: ' + err.message);
  });
  child.unref();
}

/** 单行输出：--json 时 stdout 只输出一个合法 JSON 对象，否则输出一行人类可读地址/路径 */
export function emitResult(asJson: boolean | undefined, payload: Record<string, unknown>, humanText: string): void {
  if (asJson) {
    process.stdout.write(JSON.stringify(payload) + '\n');
  } else {
    process.stdout.write(humanText + '\n');
  }
}

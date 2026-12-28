import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'dist', 'web');

function resolveLocalAsset(webDir, ref, label) {
  const clean = String(ref).replace(/^\.?\//, '');
  const abs = path.resolve(webDir, clean);
  if (!abs.startsWith(webDir + path.sep)) {
    throw new Error(`非法的${label}引用路径: ${ref}`);
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到待内联的${label}文件: ${abs}`);
  }
  return abs;
}

function assertLocalRef(ref, label) {
  if (/^(?:[a-z]+:)?\/\//i.test(ref) || /^https?:/i.test(ref)) {
    throw new Error(`自包含构建禁止外链${label}: ${ref}`);
  }
}

/** 剥离 <script>...</script> 的 JS 文本体（JS 内已转义 </script，故闭合标签定位精确），只保留纯 HTML 标签供自检 */
function stripInlineScriptBodies(htmlText) {
  let out = '';
  let pos = 0;
  const lower = htmlText.toLowerCase();
  while (pos < htmlText.length) {
    const openIdx = lower.indexOf('<script', pos);
    if (openIdx === -1) {
      out += htmlText.slice(pos);
      break;
    }
    const gtIdx = htmlText.indexOf('>', openIdx);
    if (gtIdx === -1) break;
    const closeIdx = lower.indexOf('</script', gtIdx + 1);
    if (closeIdx === -1) throw new Error('存在未闭合的 <script> 标签');
    const closeEnd = htmlText.indexOf('>', closeIdx);
    if (closeEnd === -1) throw new Error('非法的 </script> 闭合标签');
    out += htmlText.slice(pos, gtIdx + 1) + htmlText.slice(closeIdx, closeEnd + 1);
    pos = closeEnd + 1;
  }
  return out;
}

async function main() {
  await build({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.ts'),
  });

  const appJsPath = path.join(WEB_DIR, 'assets', 'app.js');
  if (!fs.existsSync(appJsPath)) {
    throw new Error(`Vite 构建后未找到入口文件: ${appJsPath}`);
  }

  const htmlPath = path.join(WEB_DIR, 'index.html');
  let html = fs.readFileSync(htmlPath, 'utf8');

  // 1. 先内联本地样式表（此时 HTML 中尚未内联 JS，避免 <link> 正则误匹配 JS 字符串里的示例标签）
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) {
      return tag.replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
    }
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch) throw new Error(`解析 stylesheet href 失败: ${tag}`);
    const href = hrefMatch[1];
    assertLocalRef(href, '样式');
    const cssFile = resolveLocalAsset(WEB_DIR, href, '样式');
    const css = fs.readFileSync(cssFile, 'utf8');
    return `<style>${css}</style>`;
  });

  // 2. 再内联所有带本地 src 的 <script> 为无属性普通 <script>，并放到 </body> 末尾执行：
  //    原 Vite module script 在 <head> 依赖 module 天然 defer，内联成同步脚本后若留在 <head> 会在 #root 解析前执行导致 createRoot(null)。
  //    replace 只扫描原串，不会匹配刚插入的 JS 内文本；回调返回字符串避免 JS 内 "$&" 等被当作替换模式。
  const inlineBundles = [];
  html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>[\s\S]*?<\/script\s*>/gi, (whole) => {
    const srcMatch = whole.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch) throw new Error(`解析 script src 失败: ${whole}`);
    const src = srcMatch[1];
    assertLocalRef(src, '脚本');
    const jsFile = resolveLocalAsset(WEB_DIR, src, '脚本');
    const js = fs.readFileSync(jsFile, 'utf8').replace(/<\/script/gi, '<\\/script');
    inlineBundles.push(`<script>${js}</script>`);
    return '';
  });
  if (inlineBundles.length === 0) {
    throw new Error('未在 index.html 中找到需要内联的本地 <script src> 入口标签');
  }
  const bundleHtml = inlineBundles.join('\n');
  if (/<\/body\s*>/i.test(html)) {
    html = html.replace(/<\/body\s*>/i, () => `${bundleHtml}\n</body>`);
  } else {
    html += `\n${bundleHtml}\n`;
  }

  // 3. 自检（剥离内联 JS 文本体后检查纯 HTML 标记，不受 React DOM 字符串中的 "crossorigin" 干扰）
  const markupOnly = stripInlineScriptBodies(html);
  if (/type\s*=\s*["']module["']/i.test(markupOnly)) {
    throw new Error('内联后的 index.html 仍包含 type="module"，拒绝写出');
  }
  if (/crossorigin/i.test(markupOnly)) {
    throw new Error('内联后的 index.html 标签中仍包含 crossorigin 属性，拒绝写出');
  }
  if (/<script\b[^>]*\bsrc\s*=/i.test(markupOnly)) {
    throw new Error('内联后的 index.html 仍包含带 src 的外链脚本标签，拒绝写出');
  }
  if (/<link\b[^>]*rel\s*=\s*["']?stylesheet/i.test(markupOnly)) {
    throw new Error('内联后的 index.html 仍包含外链样式表 <link>，拒绝写出');
  }

  fs.writeFileSync(htmlPath, html, 'utf8');
  process.stdout.write(`[build-web] 自包含前端壳已生成: ${htmlPath} (${Buffer.byteLength(html)} bytes)\n`);
}

main().catch((err) => {
  process.stderr.write(`[build-web] 构建失败: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  process.exitCode = 1;
});

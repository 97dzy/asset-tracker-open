// 桌面版启动器。
//
// 为什么不用 `electron desktop` 直接跑：
//   ① WorkBuddy / 某些集成终端会把 ELECTRON_RUN_AS_NODE=1 传下去，
//      electron.exe 会降级成普通 Node 进程秒退；NODE_OPTIONS 也可能让应用直接报错。
//   ② 虚拟机 / 远程桌面 / 沙箱里 GPU 进程常常起不来（"GPU process isn't usable. Goodbye."）。
// 处理办法：先摘掉污染的环境变量正常启动；若进程很快异常退出，仅关闭 GPU 重试。
// 特殊环境必须显式设置 TRACKER_ALLOW_NO_SANDBOX=1 才允许重试时关闭沙箱。
//
// 用法：
//   node desktop/launch.mjs            前台等待（Ctrl+C 连同应用一起退出）
//   node desktop/launch.mjs --detach   后台拉起，自检 5 秒确认活着就撒手（快捷方式用这个）
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let electronBin;
try {
  electronBin = require('electron');   // 普通 Node 进程里返回二进制路径字符串
} catch {
  electronBin = null;
}
if (typeof electronBin !== 'string' || !electronBin) {
  console.error('找不到 Electron。请先在项目根目录执行：npm install');
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
delete env.ELECTRON_ENABLE_LOGGING;

const argv = process.argv.slice(2);
const detach = argv.includes('--detach');
const passthrough = argv.filter((a) => a !== '--detach');

function runForeground(extra) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(electronBin, [HERE, ...extra, ...passthrough], { env, stdio: 'inherit', windowsHide: false });
    child.on('exit', (code, signal) => resolve({ ok: !signal && code === 0, code: code ?? 0, signal, ms: Date.now() - startedAt }));
    child.on('error', (e) => resolve({ ok: false, code: 1, signal: null, ms: Date.now() - startedAt, msg: e.message }));
  });
}

async function runDetached(extra) {
  const child = spawn(electronBin, [HERE, ...extra, ...passthrough], {
    env, detached: true, stdio: 'ignore', windowsHide: false,
  });
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code: code ?? 0, signal }; });
  child.on('error', (e) => { exited = { code: 1, signal: null, msg: e.message }; });
  await sleep(5000);                    // 撑住事件循环，看它会不会秒退
  if (!exited) { child.unref(); return { ok: true }; }
  return { ok: false, ...exited };
}

const base = [];
const recovery = ['--disable-gpu'];
if (env.TRACKER_ALLOW_NO_SANDBOX === '1') recovery.push('--no-sandbox');

if (detach) {
  let r = await runDetached(base);
  if (!r.ok) {
    console.warn('[启动器] 首次启动很快退出，关闭 GPU 重试' + (recovery.includes('--no-sandbox') ? '（已显式允许关闭沙箱）' : '（保留沙箱）'));
    r = await runDetached([...base, ...recovery]);
  }
  if (!r.ok && r.msg) console.error('启动失败：' + r.msg);
  process.exit(r.ok ? 0 : 1);
} else {
  let r = await runForeground(base);
  // 启动即挂（<6 秒且非正常退出）→ 多半是 GPU/沙箱不可用，降级重试
  if (!r.ok && !r.signal && r.ms < 6000) {
    console.warn('[启动器] 首次启动失败，关闭 GPU 重试' + (recovery.includes('--no-sandbox') ? '（已显式允许关闭沙箱）' : '（保留沙箱）'));
    r = await runForeground([...base, ...recovery]);
  }
  if (r.msg) console.error('启动失败：' + r.msg);
  process.exit(r.signal ? 0 : (r.code ?? 0));
}

// ============================================================
//  pkg-desktop.mjs —— 把桌面版打成「免安装单文件 exe」
//
//  为什么要包一层：
//    ① electron-builder 会从 GitHub 拉 electron / nsis / winCodeSign，
//       国内经常卡住甚至超时；这里默认指向 npmmirror 的镜像。
//    ② 需要以 desktop/ 为「应用目录」运行（读它的 package.json 与 build 配置）。
//    ③ 打完之后还要把产物搬回 build-desktop/，并额外留一份**稳定文件名**。
//
//  为什么要有「稳定文件名」（资产追踪站.exe）：
//    Windows 记托盘图标的显示设置是按**可执行文件路径**记的。以前每出一版就换个
//    文件名（资产追踪站-1.7.12-便携版.exe → 1.7.13 …），系统每次都当成新应用，
//    把托盘图标默认折叠进「隐藏的图标」区 —— 用户看不到图标，就会以为「托盘没了」。
//    另外桌面快捷方式也得跟着改，用户自己固定的任务栏项更是直接失效。
//    固定成 资产追踪站.exe 之后，快捷方式永久有效、托盘设置也只认一次。
//
//  用法：
//    npm run pkg:desktop                # 出便携版 exe
//    npm run pkg:desktop -- --dir       # 只解包成目录（调试用，不生成单文件）
// ============================================================
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = path.join(ROOT, 'desktop');
const CLI = path.join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');

/** 快捷方式固定指向这个文件名，换版本不用改 */
const STABLE_NAME = '资产追踪站.exe';
const DEST_DIR = path.join(ROOT, 'build-desktop');

if (!existsSync(CLI)) {
  console.error('未找到 electron-builder。请先在项目根目录执行：npm install');
  process.exit(1);
}

const appPkg = JSON.parse(readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
const OUT_DIR = path.resolve(APP_DIR, appPkg.build?.directories?.output || '../build-desktop');

const env = { ...process.env };
// 两个都指向 npmmirror：electron 本体 158MB，electron-builder 的资源（nsis /
// winCodeSign / 7zip）也从 GitHub 拉，国内这股流量经常卡在 downloading 不动。
// 注意镜像的目录结构是 <名字>-<版本>/<文件>（和 GitHub release 一致），
// npmmirror 上确实有，别再写成扁平路径 —— 那样会 404 然后一直重试。
env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://registry.npmmirror.com/-/binary/electron/';
env.ELECTRON_BUILDER_BINARIES_MIRROR = env.ELECTRON_BUILDER_BINARIES_MIRROR
  || 'https://registry.npmmirror.com/-/binary/electron-builder-binaries/';

const passthrough = process.argv.slice(2);
const replaceStable = passthrough.includes('--update-stable');
const args = [CLI, '--win', 'portable', ...passthrough.filter(x=>x!=='--update-stable')];

console.log(`打包目录：${APP_DIR}`);
console.log(`输出目录：${OUT_DIR}`);
console.log(`electron 镜像：${env.ELECTRON_MIRROR}`);
console.log('');

/** 把产物搬回 build-desktop/：版本化副本留档 + 稳定名副本给快捷方式 */
function collectArtifacts() {
  const exeName = readdirSync(OUT_DIR).find((f) => f.endsWith('.exe') && f.includes(`-${appPkg.version}-便携版`));
  if (!exeName) throw new Error(`在 ${OUT_DIR} 里没找到便携版 exe`);
  const src = path.join(OUT_DIR, exeName);
  mkdirSync(DEST_DIR, { recursive: true });

  const versioned = path.join(DEST_DIR, exeName);
  copyFileSync(src, versioned);
  console.log(`   ✓ 版本化副本：${versioned}`);

  const stable = path.join(DEST_DIR, STABLE_NAME);
  if (!replaceStable) {
    console.log('   · 保留现有稳定版和快捷方式；需要手动更新时使用 --update-stable');
    return;
  }
  try {
    if (existsSync(stable)) {
      const backup = path.join(DEST_DIR, `资产追踪站-更新前-${Date.now()}.exe`);
      copyFileSync(stable, backup);
      console.log(`   ✓ 旧版回滚副本：${backup}`);
    }
    // Leave the old executable intact if Windows reports that it is in use.
    copyFileSync(src, stable);
    console.log(`   ✓ 稳定名副本：${stable}`);
  } catch (e) {
    console.error(`   ✗ 稳定名副本没写成：${e.message}`);
    console.error('     （桌面版可能正在运行 —— 先退出它，再单独执行一次复制即可）');
  }
}

const child = spawn(process.execPath, args, { cwd: APP_DIR, env, stdio: 'inherit' });
child.on('error', (e) => { console.error('启动打包失败：' + e.message); process.exit(1); });
child.on('exit', (code) => {
  if (code !== 0) { console.error(`\n✗ 打包失败（退出码 ${code}）`); process.exit(code ?? 1); }
  console.log('\n✓ 打包完成');
  try {
    collectArtifacts();
    console.log(replaceStable?`\n稳定入口已更新：${path.join(DEST_DIR, STABLE_NAME)}`:'\n新版已另存，现有稳定入口与快捷方式未修改。');
  } catch (e) {
    console.error(`\n打包成功，但搬运产物失败：${e.message}`);
  }
  process.exit(0);
});

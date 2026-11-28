// ============================================================
//  资产追踪站 · PC 桌面版（Electron 主进程）
//
//  数据源只有一个：云端（默认 http://127.0.0.1:8787）。
//  桌面端**不再**在本地起服务、也不再读本地 SQLite ——
//  手机、网页、桌面共用同一份账本和同一批行情，任何一端看到的数字都一致。
//  这是「桌面端价格和网页不一样」的根因：以前桌面会复用本机 8787 上的
//  本地服务，于是两边各拿一份行情。
//
//  窗口：主窗口 + 悬浮小窗（置顶、可拖动、只显示关键数据）
//  其它：托盘常驻、窗口位置记忆、单实例
// ============================================================
'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, screen, globalShortcut, dialog, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { attachEdgeDock } = require('./edge-dock.cjs');

// 默认由 Chromium 选择 GPU，加速图表和窗口合成。故障环境可显式回退软件渲染。
if (process.env.TRACKER_SOFTWARE_RENDERING === '1' || process.argv.includes('--disable-gpu')) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
}

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
// Windows 上窗口 / 快捷方式图标用 .ico（tools/make-ico.mjs 由现有 PNG 合成）；缺了就退回 PNG
const ICO = path.join(__dirname, 'icon.ico');
const ICON_WIN = fs.existsSync(ICO) ? ICO : path.join(PUBLIC_DIR, 'icon-512.png');
// 托盘图标：打包后 public/ 并不在包里（build.files 只有 4 个文件），
// 所以优先用包内的 icon.ico；只有开发态才去 public 找更小的 32px 图。
const TRAY_PNG = path.join(PUBLIC_DIR, 'favicon-32.png');
const ICON_TRAY = fs.existsSync(TRAY_PNG) ? TRAY_PNG : ICON_WIN;

/** 云端地址：唯一数据源。设 TRACKER_CLOUD_URL 可指向自建部署。 */
const CLOUD_URL = String(process.env.TRACKER_CLOUD_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

let mainWin = null;
let miniWin = null;
let miniDock = null;
let tray = null;
let miniMenuItem = null;   // 托盘菜单里的「悬浮小窗」勾选项，用来同步状态
let baseUrl = '';
let miniAlwaysTop = true;
let quitting = false;

// ------------------------------------------------------------
//  窗口位置记忆
// ------------------------------------------------------------
const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');
let state = { main: null, mini: null };

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const s = JSON.parse(raw);
    // 除窗口位置外还存着「提示过没」这类标记，别在读取时丢掉
    if (s && typeof s === 'object') {
      state = { ...s, main: s.main || null, mini: s.mini || null };
      miniAlwaysTop = typeof s.miniAlwaysTop === 'boolean' ? s.miniAlwaysTop : true;
    }
  } catch { /* 首次运行没有状态文件，正常 */ }
}
function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch { /* 忽略：位置记忆失败不该影响使用 */ }
}
function track(win, key) {
  const save = () => {
    if (!win || win.isDestroyed()) return;
    const b = key === 'mini' && miniDock ? miniDock.visibleBounds() : win.getBounds();
    state[key] = { x: b.x, y: b.y, width: b.width, height: b.height };
    saveState();
  };
  win.on('resize', save);
  win.on('move', save);
  win.on('close', save);
}

/** 把记忆里的位置夹回「当前存在的屏幕」内，避免换显示器后窗口跑到屏幕外 */
function clampToScreen(b, fallback) {
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return fallback;
  const displays = screen.getAllDisplays();
  const inside = displays.some((d) => {
    const w = d.workArea;
    return b.x + 60 > w.x && b.x < w.x + w.width - 60 && b.y + 40 > w.y && b.y < w.y + w.height - 40;
  });
  return inside ? b : fallback;
}

// ------------------------------------------------------------
//  云端连通性
// ------------------------------------------------------------
async function pingCloud(timeout = 6000) {
  try {
    const r = await fetch(`${CLOUD_URL}/api/health`, { signal: AbortSignal.timeout(timeout) });
    return r.ok;
  } catch { return false; }
}

/**
 * 启动前确认云端可达。连不上时给「重试 / 退出」，而不是直接崩掉 ——
 * 断网、5G 切换、Cloudflare 抖动都很常见，用户点一下重试就好。
 */
async function ensureCloud() {
  for (;;) {
    for (let i = 0; i < 2; i += 1) {
      if (await pingCloud()) { baseUrl = CLOUD_URL; return true; }
      await new Promise((r) => setTimeout(r, 700));
    }
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: '连不上云端',
      message: `暂时连不上 ${CLOUD_URL}`,
      detail: '桌面端、手机、网页共用这一份云端账本，所以桌面版也需要联网。\n请检查网络后重试。',
      buttons: ['重试', '退出'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return false;
  }
}

// ------------------------------------------------------------
//  窗口
// ------------------------------------------------------------
function allowedWebUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function protectWindowNavigation(contents, siteUrl, openExternal) {
  const site = allowedWebUrl(siteUrl);
  const open = value => {
    const url = allowedWebUrl(value);
    if (url) Promise.resolve(openExternal(url.href)).catch(() => {});
  };
  contents.setWindowOpenHandler(({ url }) => { open(url); return { action: 'deny' }; });
  const navigate = (event, value) => {
    const url = allowedWebUrl(value);
    if (site && url && url.origin === site.origin) return;
    event.preventDefault();
    open(value);
  };
  contents.on('will-navigate', navigate);
  contents.on('will-redirect', (event, value, _inPlace, isMainFrame) => {
    if (isMainFrame) navigate(event, value);
  });
}

function createMainWindow() {
  const def = { width: 1280, height: 860 };
  const b = clampToScreen(state.main, def);
  mainWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || def.width, height: b.height || def.height,
    minWidth: 960, minHeight: 640,
    title: '资产追踪站',
    icon: ICON_WIN,
    backgroundColor: '#090909',
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  mainWin.removeMenu();
  protectWindowNavigation(mainWin.webContents, baseUrl, url => shell.openExternal(url));
  mainWin.loadURL(baseUrl + '/');
  mainWin.once('ready-to-show', () => mainWin.show());
  // 兜底：GPU 异常 / 远程桌面等环境里 ready-to-show 可能不触发，窗口会一直藏着看不见
  setTimeout(() => { if (mainWin && !mainWin.isDestroyed() && !mainWin.isVisible()) mainWin.show(); }, 1500);
  mainWin.on('close', (e) => {
    // 关主窗不退出：悬浮小窗还在跑，缩到托盘
    if (!quitting) {
      e.preventDefault();
      mainWin.hide();
      tipMinimizedToTray();
    }
  });
  track(mainWin, 'main');
}

function defaultMiniBounds() {
  const d = screen.getPrimaryDisplay().workArea;
  const w = 340; const h = state.miniChartExpanded === false ? 166 : 380;
  return { x: d.x + d.width - w - 24, y: d.y + 24, width: w, height: h };
}

function createMiniWindow() {
  const b = clampToScreen(state.mini, defaultMiniBounds());
  miniWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || 340, height: state.miniChartExpanded === false ? Math.max(b.height || 166,166) : Math.max(b.height || 380, 340),
    minWidth: 240, minHeight: 166,
    frame: false,
    transparent: true,
    resizable: true,
    maximizable: false,
    minimizable: true,
    skipTaskbar: true,
    alwaysOnTop: miniAlwaysTop,
    show: false,
    title: '资产速览',
    icon: ICON_WIN,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload-mini.cjs'),
    },
  });
  miniWin.setAlwaysOnTop(miniAlwaysTop, 'floating');
  protectWindowNavigation(miniWin.webContents, baseUrl, url => shell.openExternal(url));
  miniWin.loadURL(baseUrl + '/mini.html');
  miniWin.once('ready-to-show', () => miniWin.show());
  setTimeout(() => { if (miniWin && !miniWin.isDestroyed() && !miniWin.isVisible()) miniWin.show(); }, 1500);
  miniDock = attachEdgeDock(miniWin, screen, state, saveState);
  miniWin.on('closed', () => { miniWin = null; miniDock = null; });
  track(miniWin, 'mini');
}

function showMain() {
  if (!mainWin || mainWin.isDestroyed()) createMainWindow();
  mainWin.show();
  mainWin.focus();
}

function toggleMini(force) {
  const want = typeof force === 'boolean' ? force : !(miniWin && !miniWin.isDestroyed());
  if (want) {
    if (!miniWin || miniWin.isDestroyed()) createMiniWindow();
    else { miniWin.show(); miniWin.setAlwaysOnTop(miniAlwaysTop, 'floating'); }
  } else if (miniWin && !miniWin.isDestroyed()) {
    miniWin.close();
  }
}

// ------------------------------------------------------------
//  托盘 / 菜单
// ------------------------------------------------------------
/**
 * 托盘提示：Windows 11 默认把新的托盘图标折叠进「隐藏的图标」区，
 * 用户找不到就会以为「托盘没了」。首次运行、或换了版本时提示一次，
 * 告诉他去哪里把图标拖出来。
 */
function tipTrayLocation() {
  try {
    if (state.trayTipVersion === app.getVersion()) return;
    state.trayTipVersion = app.getVersion();
    saveState();
    if (tray && typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({
        title: '资产追踪站已常驻托盘',
        content: '关掉窗口不会退出应用。若托盘区看不到我，点任务栏右下角的「^」，把图标拖到可见区即可。',
      });
    }
  } catch { /* 气泡提示失败不影响使用 */ }
}

/** 第一次「关窗口缩到托盘」时提示一句，免得用户以为应用被关掉了 */
function tipMinimizedToTray() {
  try {
    if (state.minimizeTipped) return;
    state.minimizeTipped = true;
    saveState();
    if (tray && typeof tray.displayBalloon === 'function') {
      tray.displayBalloon({
        title: '已缩到托盘，还在后台运行',
        content: '悬浮小窗也还在。点托盘图标可以重新打开主窗口；右键图标能退出。',
      });
    }
  } catch { /* 忽略 */ }
}

function buildTray() {
  let img = nativeImage.createFromPath(ICON_TRAY);
  if (img.isEmpty()) img = nativeImage.createFromPath(ICON_WIN);
  tray = new Tray(img);
  tray.setToolTip('资产追踪站（单击打开主窗口）');
  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: showMain },
    // 勾选状态要反映真实情况（小窗可能已经被关掉了）
    { label: '悬浮小窗', type: 'checkbox', checked: Boolean(miniWin && !miniWin.isDestroyed()), click: (mi) => toggleMini(mi.checked) },
    { type: 'separator' },
    { label: '在浏览器中打开', click: () => shell.openExternal(baseUrl) },
    { label: '快捷键：Ctrl+Alt+M 开关小窗', enabled: false },
    { label: `数据源：${CLOUD_URL.replace(/^https?:\/\//, '')}`, enabled: false },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
  // 留一份引用：Electron 的 Tray **没有** getContextMenu()/contextMenu 属性，
  // 之前这里写的是 `tray.contextMenu.items` → undefined.items → 点一下托盘图标
  // 主进程就抛 TypeError（界面弹「A JavaScript error occurred in the main process」）。
  miniMenuItem = menu.items.find((i) => i.label === '悬浮小窗') || null;
  tray.setContextMenu(menu);
  // 左键单击：打开主窗口（Windows 托盘惯例）。
  // 顺带把勾选状态对齐真实情况，免得小窗已被关掉、菜单还打着勾。
  tray.on('click', () => {
    if (miniMenuItem) miniMenuItem.checked = Boolean(miniWin && !miniWin.isDestroyed());
    showMain();
  });
  tray.on('double-click', showMain);
  tipTrayLocation();
}

function buildAppMenu() {
  const template = [
    {
      label: '窗口',
      submenu: [
        { label: '显示主窗口', accelerator: 'CmdOrCtrl+Shift+M', click: showMain },
        { label: '悬浮小窗', accelerator: 'CmdOrCtrl+Alt+M', click: () => toggleMini() },
        { type: 'separator' },
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: () => mainWin && mainWin.reload() },
        { label: '开发者工具', accelerator: 'F12', click: () => mainWin && mainWin.webContents.toggleDevTools() },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
      ],
    },
    {
      label: '帮助',
      submenu: [{
        label: '关于',
        click: () => dialog.showMessageBox({
          title: '关于',
          message: '资产追踪站（桌面版）',
          detail: `数据源：${baseUrl}\n桌面端不做本地存储 —— 手机、网页、桌面共用同一份云端账本，数字始终一致。`,
        }),
      }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------
//  生命周期
// ------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());
  app.setAppUserModelId('com.workbuddy.assettracker');

  ipcMain.on('mini:open-main', showMain);
  ipcMain.on('mini:close', () => toggleMini(false));
  ipcMain.handle('mini:get-ontop', () => miniAlwaysTop);
  const fromMini = (event) => miniWin && !miniWin.isDestroyed() && event.sender === miniWin.webContents;
  ipcMain.handle('mini:get-dock', (event) => fromMini(event) ? miniDock?.status() : null);
  ipcMain.handle('mini:set-dock', (event, options) => {
    if (!fromMini(event) || !options || typeof options !== 'object') return null;
    return miniDock?.setOptions(options);
  });
  ipcMain.handle('mini:chart-expanded', (event, expanded) => {
    if (!miniWin || miniWin.isDestroyed() || event.sender !== miniWin.webContents || typeof expanded !== 'boolean') return false;
    miniDock?.reveal();
    const dockEdge = miniDock?.status().edge;
    const b = miniWin.getBounds(), area = screen.getDisplayMatching(b).workArea;
    if (!expanded && b.height > 200) state.miniChartHeight = b.height;
    const height = Math.min(expanded ? Math.max(340, state.miniChartHeight || 380) : 166, area.height);
    const width = Math.min(Math.max(b.width, expanded ? 320 : 240), area.width);
    miniWin.setBounds({width, height, x:Math.max(area.x, Math.min(b.x, area.x+area.width-width)), y:Math.max(area.y, Math.min(b.y, area.y+area.height-height))});
    miniDock?.snap(dockEdge);
    state.miniChartExpanded = expanded; saveState(); return true;
  });
  ipcMain.handle('mini:toggle-ontop', () => {
    miniAlwaysTop = !miniAlwaysTop;
    state.miniAlwaysTop = miniAlwaysTop; saveState();
    if (miniWin && !miniWin.isDestroyed()) miniWin.setAlwaysOnTop(miniAlwaysTop, 'floating');
    return miniAlwaysTop;
  });

  app.whenReady().then(async () => {
    loadState();
    if (!(await ensureCloud())) { app.exit(0); return; }
    buildAppMenu();
    createMainWindow();
    createMiniWindow();
    // 主窗口登录/退出后让悬浮窗立即跟上同一份会话，不必重启桌面应用。
    session.defaultSession.cookies.on('changed', (_event, cookie) => {
      if (cookie.name === 'at_sess' && miniWin && !miniWin.isDestroyed()) miniWin.reload();
    });
    buildTray();
    try { globalShortcut.register('CommandOrControl+Alt+M', () => toggleMini()); } catch { /* 快捷键被占用就算了 */ }
  }).catch((e) => {
    dialog.showErrorBox('启动异常', String(e && e.message ? e.message : e));
    app.exit(1);
  });

  // 托盘常驻：关掉所有窗口也不退出
  app.on('window-all-closed', () => { /* 保持运行，靠托盘退出 */ });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    try { tray?.destroy(); } catch { /* 忽略 */ }
  });
}

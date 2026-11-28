import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const { snapBounds, hiddenBounds, attachEdgeDock } = require('../desktop/edge-dock.cjs');
let checks = 0;
function eq(actual, expected, label) { assert.deepEqual(actual, expected, label); checks++; }
const area = { x: -1920, y: 0, width: 1920, height: 1040 };
const b = { x: -350, y: 100, width: 340, height: 360 };
eq(snapBounds(b, area).edge, 'right', 'Negative monitor right edge');
eq(snapBounds(b, area).bounds.x, -340, 'Snaps within work area');
for (const [edge, bounds, coordinate, expected] of [
  ['left', { ...b, x: -1900 }, 'x', -1920], ['top', { ...b, x: -900, y: 12 }, 'y', 0],
  ['bottom', { ...b, x: -900, y: 670 }, 'y', 680],
]) {
  const result = snapBounds(bounds, area);
  eq(result.edge, edge, 'Snap ' + edge); eq(result.bounds[coordinate], expected, 'Coordinate ' + edge);
}
eq(snapBounds({ ...b, x: -900, y: 300 }, area).edge, null, 'Interior does not snap');
eq(hiddenBounds({ ...b, x: -340 }, area, 'right').x, -8, 'Leaves 8 DIP recovery strip');
eq(hiddenBounds(b, area, 'left').x, -2252, 'Left strip geometry');
eq(hiddenBounds(b, area, 'top').y, -352, 'Top strip geometry');
eq(hiddenBounds(b, area, 'bottom').y, 1032, 'Bottom strip geometry');
eq(snapBounds({ ...b, width: 2500, height: 1300 }, area).bounds.width, 1920, 'Small monitor fit');
const screen = new EventEmitter();
screen.getDisplayMatching = () => ({ workArea: area });
let pointer = { x: -200, y: 200 }, time = 0, cleared = false;
screen.getCursorScreenPoint = () => pointer;
const win = new EventEmitter();
let bounds = { ...b }, destroyed = false;
win.getBounds = () => ({ ...bounds });
win.setBounds = next => { bounds = { ...next }; win.emit('move'); win.emit('moved'); };
win.isDestroyed = () => destroyed;
win.isVisible = () => true;
win.isMinimized = () => false;
win.webContents = { send() {} };
let writes = 0;
const state = { miniEdgeAutoHide: true };
const dock = attachEdgeDock(win, screen, state, () => writes++, {
  now: () => time, interval: () => ({ unref() {} }), clear: () => { cleared = true; },
});
eq(dock.status().edge, 'right', 'Startup nearby edge snaps');
dock.tick(); pointer = { x: -800, y: 800 }; time = 899; dock.tick();
eq(dock.status().hidden, false, 'Grace period avoids flicker');
time = 1000; dock.tick();
eq(dock.status().hidden, true, 'Outside cursor collapses');
eq(bounds.x, -8, 'Hidden window position');
eq(state.mini.x, -340, 'Persisted bounds remain expanded');
eq(dock.visibleBounds().x, -340, 'Tracking does not store hidden off-screen bounds');
pointer = { x: 20, y: 200 }; dock.tick();
eq(dock.status().hidden, true, 'Adjacent monitor does not reveal off-screen body');
pointer = { x: -3, y: 200 }; dock.tick();
eq(dock.status().hidden, false, 'Hover strip reveals');
eq(bounds.x, -340, 'Reveal restores original size and position');
dock.setOptions({ autoHide: false }); pointer = { x: -800, y: 800 }; time = 3000; dock.tick();
eq(dock.status().hidden, false, 'Disabled auto hide stays visible');
win.emit('will-resize'); bounds = { ...bounds, width: 280 }; win.emit('resized');
eq(dock.status().edge, 'right', 'Resizing retains attached edge');
eq(bounds.x, -280, 'Resizing readjusts visible boundary');
win.emit('will-move'); bounds = { ...b, x: -900, y: 300 }; time = 5000; dock.tick();
eq(dock.status().hidden, false, 'Dragging never auto hides');
win.emit('moved'); eq(dock.status().edge, null, 'Drag away undocks');
dock.setOptions({ enabled: false, autoHide: true }); bounds = { ...b }; win.emit('moved');
eq(dock.status().edge, null, 'Disabled snapping does not dock');
eq(state.miniEdgeSnap, false, 'Snap preference persists');
eq(state.miniEdgeAutoHide, true, 'Hide preference persists independently');
dock.setOptions({ enabled: true }); time = 7000; dock.tick();
eq(dock.status().hidden, true, 'Reenabled docking resumes hiding');
dock.setOptions({ enabled: false });
eq(dock.status().hidden, false, 'Disabling snapping restores visible window');
eq(bounds.x, -340, 'Restored to work area');
const before = writes; time = 9000; dock.tick(); dock.tick();
eq(writes, before, 'Idle polling never writes state');
destroyed = true; win.emit('closed');
eq(cleared, true, 'Closed window clears timer');
eq(screen.listenerCount('display-removed'), 0, 'Display listener cleaned up');
// 真正执行主进程的设置读写与 IPC 回调；内存文件系统，不启动 Electron。
const main = readFileSync(new URL('../desktop/main.cjs',import.meta.url),'utf8');
const memory = {saved:JSON.stringify({main:null,mini:null,miniAlwaysTop:false})};
const context = vm.createContext({
  fs:{readFileSync:()=>memory.saved,mkdirSync(){},writeFileSync:(_p,v)=>{memory.saved=v;}},
  path:{dirname:()=>'/synthetic'},
  ipcMain:{handle:(_name,fn)=>{memory.toggle=fn;}},
});
const stateCode = main.slice(main.indexOf('function loadState()'),main.indexOf('function track('));
const handler = main.match(/ipcMain.handle\('mini:toggle-ontop', \(\) => \{[\s\S]+?\n  \}\);/)[0];
vm.runInContext(`const STATE_FILE='/synthetic/state.json';let state={};let miniAlwaysTop=true;const miniWin=null;${stateCode}\n${handler}\nloadState();`,context);
eq(vm.runInContext('miniAlwaysTop',context),false,'Unpinned mini state restored');
eq(memory.toggle(),true,'Toggle pins mini');
eq(JSON.parse(memory.saved).miniAlwaysTop,true,'Pin preference saved');
eq(memory.toggle(),false,'Toggle unpins mini');
vm.runInContext('miniAlwaysTop=true;loadState();',context);
eq(vm.runInContext('miniAlwaysTop',context),false,'Unpinned preference survives relaunch');
memory.saved='{}';vm.runInContext('loadState();',context);
eq(vm.runInContext('miniAlwaysTop',context),true,'Older saved state preserves default');
console.log(`Desktop edge docking: ${checks} checks passed`);

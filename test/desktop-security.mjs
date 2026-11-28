import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const main = read('desktop/main.cjs');
const policy = main.slice(main.indexOf('function allowedWebUrl('), main.indexOf('function createMainWindow('));
const context = vm.createContext({URL, Promise});
vm.runInContext(policy, context);
const handlers = {}, opened = [];
context.protectWindowNavigation({
  setWindowOpenHandler(fn) { handlers.popup = fn; },
  on(name, fn) { handlers[name] = fn; },
}, 'https://ledger.test', url => { opened.push(url); return Promise.resolve(); });
function navigation(name, url, mainFrame = true) {
  let blocked = false;
  handlers[name]({preventDefault() { blocked = true; }}, url, false, mainFrame);
  return blocked;
}
for (const url of ['https://ledger.test/', 'https://ledger.test/login?next=%2F', 'https://ledger.test/mini.html#chart']) {
  assert.equal(navigation('will-navigate', url), false);
  assert.equal(navigation('will-redirect', url), false);
}
assert.equal(navigation('will-navigate', 'https://news.test/story'), true);
assert.equal(opened.pop(), 'https://news.test/story');
assert.equal(navigation('will-redirect', 'https://other.test/'), true);
assert.equal(opened.pop(), 'https://other.test/');
assert.equal(navigation('will-redirect', 'https://other.test/', false), false);
for (const url of ['file:///C:/Windows/test.exe', 'javascript:alert(1)', 'custom:run', 'data:text/html,test', 'https://user:pass@news.test/', 'not a url']) {
  assert.equal(navigation('will-navigate', url), true);
  assert.equal(handlers.popup({url}).action, 'deny');
}
assert.equal(opened.length, 0);
for (const url of ['https://news.test/', 'http://localhost:8787/']) {
  assert.equal(handlers.popup({url}).action, 'deny');
  assert.equal(opened.pop(), url);
}
assert.equal((main.match(/protectWindowNavigation\((?:mainWin|miniWin)\.webContents/g) || []).length, 2);

// Execute the actual launcher using synthetic child processes only.
const launch = read('desktop/launch.mjs').replace(/^import .*;\r?\n/gm, '')
  .replace(/import\.meta\.url/g, "'file:///synthetic/desktop/launch.mjs'");
for (const detach of [false, true]) {
  for (const optIn of [undefined, '0', '1']) {
    const calls = [], exits = [];
    const env = {ELECTRON_RUN_AS_NODE:'1', NODE_OPTIONS:'synthetic', ...(optIn === undefined ? {} : {TRACKER_ALLOW_NO_SANDBOX:optIn})};
    await vm.runInNewContext('(async () => {' + launch + '\n})()', {
      createRequire: () => () => '/synthetic/electron',
      path: {dirname: () => '/synthetic/desktop'}, fileURLToPath: value => value,
      process: {env, argv:['node', 'launch.mjs', ...(detach ? ['--detach'] : [])], exit: code => exits.push(code)},
      console: {warn() {}, error() {}}, Date,
      setTimeout: fn => { queueMicrotask(fn); },
      spawn: (_bin, args, options) => {
        calls.push({args, options});
        const child = new EventEmitter(); child.unref = () => {};
        if (calls.length === 1) queueMicrotask(() => child.emit('exit', 1, null));
        else if (!detach) queueMicrotask(() => child.emit('exit', 0, null));
        return child;
      },
    });
    assert.equal(calls.length, 2);
    assert(calls[1].args.includes('--disable-gpu'));
    assert.equal(calls[1].args.includes('--no-sandbox'), optIn === '1');
    assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(calls[0].options.env.NODE_OPTIONS, undefined);
    assert.equal(exits.at(-1), 0);
  }
}
console.log('Desktop security: protocol allowlist, same-origin navigation/redirects, both windows, sandbox-preserving GPU recovery and explicit opt-in passed (no real processes or external URLs)');

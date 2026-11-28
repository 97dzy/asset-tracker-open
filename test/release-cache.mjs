import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[''].version, pkg.version);
assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
assert.equal(read('CHANGELOG.md').match(/^## \[([^\]]+)\]/m)?.[1], pkg.version);
assert(pkg.scripts['test:audit'].includes('test/release-cache.mjs'));
assert(pkg.scripts['test:ui'].includes('test/terminal-refinements.mjs'));

const origin = 'https://cache.test', base = origin + '/';
const html = read('public/index.html'), headers = read('public/_headers');
const entries = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)]
  .map(match => new URL(match[1], base));
// Traverse local module and stylesheet references without pulling lazy features
// into the actual startup cache. Each independently versioned URL needs headers.
const queue = [...entries], visited = new Set();
while (queue.length) {
  const url = queue.shift();
  if (url.origin !== origin || visited.has(url.href)) continue;
  visited.add(url.href);
  assert(url.searchParams.get('v'), 'Missing release query: ' + url.pathname);
  assert(headers.includes(url.pathname + '\n  Cache-Control: public, max-age=31536000, immutable'),
    'Missing immutable header: ' + url.pathname);
  const path = 'public' + url.pathname;
  assert(existsSync(new URL('../' + path, import.meta.url)), 'Missing resource: ' + path);
  if (url.pathname.endsWith('.js')) {
    for (const match of read(path).matchAll(/['"](\.\/[^'"\s]+\.(?:js|css)\?[^'"\s]+)['"]/g)) {
      queue.push(new URL(match[1], url));
    }
  }
}

function worker({failPath, offline = false} = {}) {
  const events = {}, stores = new Map(), fetched = [];
  let skipped = false, claimed = false;
  const key = req => typeof req === 'string' ? new URL(req, base).href : req.url || req.href;
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async req => store.get(key(req))?.clone(),
      put: async (req, response) => store.set(key(req), response.clone()),
      addAll: async requests => {
        const results = await Promise.all(requests.map(async req => [req, await fetchLocal(req)]));
        assert(results.every(([, response]) => response.ok));
        for (const [req, response] of results) store.set(key(req), response);
      },
    };
  };
  async function fetchLocal(req) {
    const url = new URL(key(req)); fetched.push(url.href);
    if (offline || url.pathname === failPath) throw new Error('Synthetic network failure');
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    return new Response(read('public' + path));
  }
  const context = vm.createContext({URL, Request, fetch: fetchLocal, location: {origin},
    caches: {open: async name => cacheFor(name), keys: async () => [...stores.keys()],
      delete: async name => stores.delete(name)},
    self: {registration: {scope: base}, addEventListener: (type, fn) => events[type] = fn,
      skipWaiting: async () => skipped = true, clients: {claim: async () => claimed = true}}});
  vm.runInContext(read('public/sw.js'), context);
  return {events, stores, fetched, cacheFor, context, get skipped() {return skipped;}, get claimed() {return claimed;}};
}
async function lifecycle(worker, type) {
  let promise; worker.events[type]({waitUntil: value => promise = value}); await promise;
}
async function request(worker, path, mode = 'cors') {
  let response; const writes = [];
  worker.events.fetch({request: {method: 'GET', url: new URL(path, base).href, mode},
    respondWith: value => response = value, waitUntil: value => writes.push(value)});
  const result = await response; await Promise.all(writes); return result;
}

const installed = worker();
await installed.cacheFor('tracker-shell-previous').put(base, new Response('old shell'));
await installed.cacheFor('unrelated-cache').put(base, new Response('other app'));
await lifecycle(installed, 'install'); assert(installed.skipped);
const currentName = vm.runInContext('CACHE', installed.context), current = installed.stores.get(currentName);
const appRelease=entries.find(url=>url.pathname==='/app.js')?.searchParams.get('v');
assert.equal(currentName,'tracker-shell-'+appRelease,'Shell cache and main entry must share one release identity');
for (const url of entries) assert(current.has(url.href), 'Entry not precached: ' + url.href);
const loaderLogo=new URL(html.match(/class="startup-mark" src="([^"]+)"/)?.[1],base).href;
assert(current.has(loaderLogo),'Static startup logo must be available offline');
assert.equal(new Set(installed.fetched).size,installed.fetched.length,'Shell install should fetch each resource once');
// Direct static imports must work offline too, including the frame meter.
for (const url of entries.filter(url => url.pathname.endsWith('.js'))) {
  for (const match of read('public' + url.pathname).matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]/g)) {
    assert(current.has(new URL(match[1], url).href), 'Static import not precached: ' + match[1]);
  }
}
assert(![...current.keys()].some(url => url.includes('market-terminal.js')), 'Lazy feature was eagerly precached');
await lifecycle(installed, 'activate'); assert(installed.claimed);
assert(!installed.stores.has('tracker-shell-previous')); assert(installed.stores.has('unrelated-cache'));
const fetches = installed.fetched.length;
assert(await request(installed, entries[0].href));
assert.equal(installed.fetched.length, fetches, 'Versioned entry should be cache-first');
assert.equal(await request(installed, '/api/overview?v=1'), undefined);
assert.equal(await request(installed, '/private-backup?v=1'), undefined);
assert.equal(installed.fetched.length, fetches, 'Sensitive/unknown requests must bypass Worker');
vm.runInContext('fetch = async () => { throw new Error("offline"); }', installed.context);
assert.equal(await (await request(installed, '/', 'navigate')).text(), html);

const failed = worker({failPath: '/app.js'});
await failed.cacheFor('tracker-shell-previous').put(base, new Response('old shell'));
await assert.rejects(lifecycle(failed, 'install'), /Synthetic network failure/);
assert(!failed.skipped, 'Failed installation must not take control');
assert(failed.stores.has('tracker-shell-previous'), 'Failed installation must retain old cache');
console.log('Release/cache: versions, module headers, current-entry install, offline shell, API bypass and failed-update rollback passed');

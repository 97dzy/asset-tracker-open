// HTML 网络优先；带版本号的静态资源缓存优先；行情和账本 API 永不缓存。
// 版本变了就改这个常量 —— activate 时会把旧版本缓存整体删掉，用户端不会再看到旧界面。
const CACHE = 'tracker-shell-release-1.8.115';

// Read entry URLs from the same HTML being installed, so release query strings
// cannot drift from a second hand-maintained precache list.
async function installShell() {
  const base = new URL('./', self.registration.scope);
  const index = new URL('index.html', base);
  const response = await fetch(index, {cache: 'reload'});
  if (!response.ok) throw new Error('Shell download failed');
  const html = await response.clone().text();
  const cache = await caches.open(CACHE);
  const stylesAndScripts=[...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)];
  const shellImages=[...html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+\.svg\?[^"']*)["']/gi)];
  const entries=[...stylesAndScripts,...shellImages].map(([,path])=>new URL(path,base)).filter(url=>url.origin===base.origin);
  const pending=new Map();
  const storeAsset=url=>{
    if(!pending.has(url.href))pending.set(url.href,(async()=>{
      // Release-stamped URLs can reuse the browser's HTTP cache. Fetch each once.
      const asset=await fetch(url,{cache:'default'});
      if(!asset.ok)throw new Error('Shell asset download failed');
      await cache.put(url,asset.clone());
      return asset;
    })());
    return pending.get(url.href);
  };
  await Promise.all(entries.map(async url=>{
    const asset=await storeAsset(url);
    if(!url.pathname.endsWith('.js'))return;
    // Only direct shell imports are critical. Larger tools retain lazy loading.
    const imports=[...(await asset.clone().text()).matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]/g)]
      .map(([,path])=>new URL(path,url)).filter(dependency=>dependency.origin===base.origin);
    await Promise.all(imports.map(storeAsset));
  }));
  await cache.put(index, response.clone());
  await cache.put(base, response);
  await self.skipWaiting();
}

self.addEventListener('install', (e) => {
  e.waitUntil(installShell());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tracker-shell-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // /api/* 是实时数据，一律不拦截、不缓存：
  // 缓存下来离线会拿旧 JSON 冒充实时，401/500 也会被一起存进去。
  if (url.pathname.startsWith('/api/')) return;
  const staticAsset = /\.(?:js|css|svg|png|ico|webmanifest)$/.test(url.pathname);
  const shell = ['/', '/index.html', '/mini', '/mini.html'].includes(url.pathname);
  if (!staticAsset && !shell) return;
  // Versioned static files never change at the same URL: avoid re-downloading
  // JS/CSS/chart engine on every navigation. HTML stays network-first.
  if (staticAsset && (url.searchParams.has('v') || url.pathname.startsWith('/vendor/'))) {
    e.respondWith(caches.open(CACHE).then(cache => cache.match(req)).then(hit => hit || fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}));
      }
      return res;
    })));
    return;
  }

  e.respondWith(
    fetch(req).then((res) => {
      // 只把成功的静态资源放进缓存
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
      }
      return res;
    }).catch(() =>
      // 断网时读缓存；缓存也没有才报错
      caches.open(CACHE).then(async cache => (await cache.match(req)) ||
        (req.mode === 'navigate' ? cache.match(new URL('./', self.registration.scope)) : undefined))
    ),
  );
});

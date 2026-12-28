/* ============================================================
   sw.js — 人性全息图谱离线 Service Worker（纯静态缓存，零数据上报）
   · 仅缓存同源静态资源，绝不拦截跨源请求（如可选 BYOK API）
   · HTML 走网络优先 + 离线回落；JS/CSS/图标走缓存优先 + 后台刷新
   ============================================================ */

const CACHE_NAME = 'human-atlas-__BUILD_HASH__';
const IS_DEV = CACHE_NAME.includes('__BUILD_' + 'HASH__');
const PRECACHE_URLS = /* __PRECACHE_URLS__ */ [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './styles/tokens.css',
  './styles/main.css',
  './styles/print.css',
];

self.addEventListener('install', (event) => {
  if (IS_DEV) {
    self.skipWaiting();
    return;
  }
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {})),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('human-atlas-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (IS_DEV) return;
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isDoc = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isDoc) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req)
          .then((hit) => hit || caches.match('./index.html'))
          .then((hit) => hit || new Response('', { status: 503, statusText: 'Offline' }))),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached || new Response('', { status: 503, statusText: 'Offline' }));
      return cached || networkFetch;
    }),
  );
});

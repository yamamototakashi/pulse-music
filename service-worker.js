/**
 * service-worker.js — PWA オフラインキャッシュ
 *
 * Cache-First 戦略で全アセットをキャッシュし、
 * オフラインでもアプリが起動可能にする。
 *
 * バージョン更新時は CACHE_VERSION を変更すること。
 */

const CACHE_VERSION = 'pulse-v1.0';

// キャッシュ対象ファイル一覧
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './audio-engine.js',
  './state-machine.js',
  './visualizer.js',
  './seed.js',
  './manifest.json'
];

// ============================================================
// install イベント — アセットをキャッシュに格納
// ============================================================
self.addEventListener('install', (event) => {
  console.log('[SW] Installing:', CACHE_VERSION);
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => {
        console.log('[SW] Caching assets');
        return cache.addAll(ASSETS_TO_CACHE);
      })
      .then(() => {
        // 即座に activate へ移行
        return self.skipWaiting();
      })
  );
});

// ============================================================
// activate イベント — 古いキャッシュを削除
// ============================================================
self.addEventListener('activate', (event) => {
  console.log('[SW] Activating:', CACHE_VERSION);
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_VERSION)
            .map((name) => {
              console.log('[SW] Deleting old cache:', name);
              return caches.delete(name);
            })
        );
      })
      .then(() => {
        // 全クライアントを即座にこの SW で制御
        return self.clients.claim();
      })
  );
});

// ============================================================
// fetch イベント — Cache-First 戦略
// ============================================================
self.addEventListener('fetch', (event) => {
  // ナビゲーション以外の外部リクエストはスルー
  if (!event.request.url.startsWith(self.location.origin)) {
    return;
  }

  event.respondWith(
    caches.match(event.request)
      .then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        // キャッシュになければネットワークから取得
        return fetch(event.request)
          .then((networkResponse) => {
            // 成功したレスポンスをキャッシュに追加
            if (networkResponse && networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_VERSION).then((cache) => {
                cache.put(event.request, responseClone);
              });
            }
            return networkResponse;
          })
          .catch(() => {
            // オフラインかつキャッシュにもない場合
            // HTML リクエストなら index.html を返す
            if (event.request.headers.get('accept').includes('text/html')) {
              return caches.match('./index.html');
            }
          });
      })
  );
});

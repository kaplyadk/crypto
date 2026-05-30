// CRYPTO — Service Worker v5.15
const CACHE = 'crypto-v515';
// Список relay в порядке приоритета — SW пробует по очереди
const RELAY_LIST_SW = [
  'https://grim-terrapin-20.kaplyadk.deno.net', // Deno Deploy (LTE-friendly)
  'https://crypto-pages-relay.pages.dev', // Cloudflare Workers (fallback)
];

const STATIC = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

// Установка — кешируем статику
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(cache =>
      Promise.allSettled(STATIC.map(url => cache.add(url).catch(() => {})))
    ).then(() => self.skipWaiting())
  );
});

// Активация — удаляем старые кеши
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Push — уведомления (iOS PWA 16.4+)
self.addEventListener('push', e => {
  if (!e.data) return;
  let payload = {};
  try { payload = e.data.json(); } catch { payload = { title: 'CRYPTO', body: e.data.text() }; }
  e.waitUntil(
    self.registration.showNotification(payload.title || 'CRYPTO', {
      body: payload.body || '🔒 новое зашифрованное сообщение',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-72.png',
      tag: 'crypto-msg',
      renotify: true,
      data: { url: payload.url || '/' }
    })
  );
});

// Клик по уведомлению — открываем приложение
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(wcs => {
      for (const wc of wcs) {
        if (wc.url && 'focus' in wc) return wc.focus();
      }
      if (clients.openWindow) return clients.openWindow(self.registration.scope);
    })
  );
});

// ── Background polling — Firebase REST через relay ──
let _bgState  = null;
let _bgTimer  = null;

self.addEventListener('message', event => {
  const d = event.data;
  if (!d) return;
  if (d.type === 'BG_START') {
    _bgState = { ...d, lastTs: d.joinTs };
    clearTimeout(_bgTimer);
    _bgPoll();
  } else if (d.type === 'BG_STOP') {
    _bgState = null;
    clearTimeout(_bgTimer);
    _bgTimer = null;
  }
});

// Пробуем все relay по очереди, потом прямой Firebase
async function _fetchWithRelayFallback(fbUrl) {
  const relayList = (_bgState && _bgState.relayList) ? _bgState.relayList : RELAY_LIST_SW;
  const token = (_bgState && _bgState.appToken) || '';
  for (const relay of relayList) {
    try {
      const url = relay + '/db?host=' + encodeURIComponent(_bgState.dbHost) +
        '&path=' + encodeURIComponent('rooms/' + _bgState.roomCode + '/messages') +
        '&orderBy=ts&startAt=' + (_bgState.lastTs + 1);
      const resp = await fetch(url, { cache: 'no-store', headers: { 'X-App-Token': token } });
      if (resp && resp.ok) return resp;
    } catch { /* try next */ }
  }
  // Все relay недоступны — пробуем прямой Firebase
  try {
    const url = `https://${_bgState.dbHost}/rooms/${_bgState.roomCode}/messages.json?orderBy="ts"&startAt=${_bgState.lastTs + 1}`;
    return await fetch(url, { cache: 'no-store' });
  } catch { return null; }
}

async function _bgPoll() {
  if (!_bgState) return;
  try {
    const resp = await _fetchWithRelayFallback();
    if (resp && resp.ok) {
      const data = await resp.json();
      if (data && typeof data === 'object') {
        const msgs = Object.values(data).filter(m =>
          m && m.type === 'msg' && (m.ts || 0) > _bgState.lastTs && m.sid !== _bgState.myToken
        );
        if (msgs.length > 0) {
          _bgState.lastTs = Math.max(...msgs.map(m => m.ts || 0));
          await self.registration.showNotification('CRYPTO', {
            body: msgs.length === 1 ? '🔒 новое сообщение' : `🔒 ${msgs.length} новых сообщений`,
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-72.png',
            tag: 'crypto-bg',
            renotify: true,
            data: { url: self.registration.scope }
          });
        }
      }
    }
  } catch(e) { /* silent */ }
  if (_bgState) _bgTimer = setTimeout(_bgPoll, 10000);
}

// ── Firebase fetch через relay с перебором ──
async function _fetchFirebaseViaRelay(request) {
  const relayList = RELAY_LIST_SW;
  for (const relay of relayList) {
    try {
      const proxyUrl = relay + '/fwd?url=' + encodeURIComponent(request.url);
      const resp = await fetch(proxyUrl, {
        method: request.method,
        body: (request.method !== 'GET' && request.method !== 'HEAD') ? request.body : undefined,
        cache: 'no-store',
      });
      if (resp && resp.status < 500) return resp;
    } catch { /* try next relay */ }
  }
  // Все relay упали — прямой запрос (VPN или открытый доступ)
  return fetch(request).catch(() =>
    new Response('', { status: 503, headers: { 'Content-Type': 'text/plain' } })
  );
}

// Fetch handler
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // ── Firebase запросы → проксируем через relay (с fallback по списку) ──
  if (url.hostname.includes('firebasedatabase.app') || url.hostname.includes('firebaseio.com')) {
    e.respondWith(_fetchFirebaseViaRelay(e.request));
    return;
  }

  // Relay-домены — пропускаем мимо SW (они и есть наши прокси)
  const networkOnly = [
    'coingecko.com',
    'openrelay.metered.ca', 'stun.l.google.com',
    'workers.dev', 'pages.dev', 'deno.dev', 'deno.net',
    'gstatic.com', 'googleapis.com',
    'metered.ca'
  ];
  if (networkOnly.some(d => url.hostname.includes(d) || url.href.includes(d))) {
    return;
  }

  // Своя статика (index.html, иконки, manifest) — cache-first
  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(resp => {
        if (resp && resp.status === 200 && e.request.method === 'GET') {
          const clone = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return resp;
      }).catch(() =>
        caches.match('/index.html').then(r =>
          r || new Response('App offline', { status: 503, headers: { 'Content-Type': 'text/plain' } })
        )
      );
    }).catch(() =>
      new Response('App offline', { status: 503, headers: { 'Content-Type': 'text/plain' } })
    )
  );
});

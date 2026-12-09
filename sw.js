/* Service Worker: застосунок працює без сервера.
   Ім'я кешу = штамп збірки (підставляє build.py), тому нова збірка
   автоматично створює новий кеш і прибирає старий.

   Стратегії:
   · навігація (сама сторінка) — СПОЧАТКУ МЕРЕЖА, кеш як запас.
     Так свіжа збірка доїжджає одразу, коли сервер живий (ми спеціально
     воювали зі застряганням на старій версії), і сторінка все одно
     відкривається, коли сервера немає.
   · шрифти й решта GET — СПОЧАТКУ КЕШ: вони не змінюються.

   ⚠️ ngrok (безкоштовний) віддає браузерам СВОЮ сторінку-попередження ERR_NGROK_6024 з кодом 200,
   а коли комп вимкнений — ERR_NGROK_3200, коли сервер упав — 502. Раніше 200-попередження
   записувалось у кеш замість застосунку — і встановлений застосунок «зникав».
   Тепер: (1) кожен наш запит несе ngrok-skip-browser-warning — попередження не з'являється;
   (2) у кеш потрапляє лише відповідь нашого serve.py (заголовок X-Artikel) без ngrok-error-code.
*/
const BUILD = '2026-12-09T2257';
const CACHE = 'artikel-' + BUILD;
const SHELL = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const NET_TIMEOUT = 4000;
const SKIP = {'ngrok-skip-browser-warning': '1'};

// справжня відповідь нашого сервера, а не сторінка ngrok / помилка
// GitHub Pages (статична копія, publish_pages.py) заголовків не ставить — там справжня кожна ok-відповідь власного origin
const STATIC = /\.github\.io$/.test(self.location.hostname);
const ours = r => !!(r && r.ok && (r.headers.get('X-Artikel') || STATIC) && !r.headers.get('ngrok-error-code'));
const netGet = (url, extra) => fetch(url, Object.assign({headers: SKIP, credentials: 'same-origin', cache: 'no-store'}, extra || {}));

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.allSettled(SHELL.map(async u => {
      const r = await netGet(u);
      if (ours(r)) await c.put(u, r);
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // старі кеші прибираємо лише тоді, коли новий уже має сторінку — інакше офлайн лишився б ні з чим
    const c = await caches.open(CACHE);
    if (await c.match('./'))
      for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('artikel-')) await caches.delete(k);
    await self.clients.claim();
  })());
});

const withTimeout = (p, ms) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('timeout')), ms);
  p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
});

// сторінка з будь-якого кешу artikel-* (новий кеш може бути ще порожній)
async function anyPage() {
  const own = await (await caches.open(CACHE)).match('./');
  if (own) return own;
  for (const k of (await caches.keys()).sort().reverse())
    if (k.startsWith('artikel-')) { const r = await (await caches.open(k)).match('./'); if (r) return r; }
  return null;
}

const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Artikel Drill</title><body style="margin:0;background:#12141a;color:#e9ebf1;font:16px/1.5 system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px">
<div><h2 style="margin:0 0 8px">Немає зв'язку з сервером</h2><p style="color:#a3abbb;margin:0 0 18px">
Збереженої копії ще немає — відкрий тренажер один раз, коли сервер працює.<br>No connection and no saved copy yet.</p>
<a href="./" style="background:#272c38;color:#e9ebf1;padding:10px 16px;border-radius:9px;text-decoration:none">Спробувати ще · Retry</a></div>`;

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // перевірка «чи живий сервер» і API спільних слів — строго в мережу, нічого не кешувати
  // (заголовок для ngrok сторінка додає сама)
  if (url.searchParams.has('__ping') || url.pathname.includes('/api/')) return;

  // сама сторінка: мережа → кеш. Мережі віримо ЛИШЕ коли це справді наш serve.py.
  if (req.mode === 'navigate' || req.destination === 'document') {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      let fresh = null;
      try { fresh = await withTimeout(netGet(url.origin + url.pathname + url.search), NET_TIMEOUT); } catch (_) {}
      if (ours(fresh)) {
        if (url.pathname.endsWith('/') || /\/(index|artikel)\.html$/.test(url.pathname)) {
          c.put('./', fresh.clone());
          // позначка для сторінки: коли кеш останній раз оновлювався з мережі
          c.put('__sync', new Response(JSON.stringify({t: Date.now(), build: BUILD}),
                {headers: {'Content-Type': 'application/json'}}));
        }
        return fresh;
      }
      const hit = await anyPage();
      return hit || new Response(OFFLINE, {status: 503, headers: {'Content-Type': 'text/html; charset=utf-8'}});
    })());
    return;
  }

  // усе інше: кеш → мережа. Наше (той самий origin) кладемо в кеш лише справжнє; шрифти Google — як є.
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      const hit = await c.match(req);
      if (hit) return hit;
      const same = url.origin === self.location.origin;
      try {
        const res = same ? await netGet(req.url, {cache: 'default'}) : await fetch(req);
        if (same ? ours(res) : (res && (res.ok || res.type === 'opaque'))) c.put(req, res.clone());
        return res;
      } catch (_) {
        return Response.error();
      }
    })());
  }
});

// сторінка може попросити перевірити оновлення
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

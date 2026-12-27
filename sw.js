// TheBetCeo VCF service worker. v2026-12-27b
// True Web Push: VAPID + D1 subscriptions + Mon/Wed/Fri 20:00 Africa/Lagos sender.
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Only same-origin paths are ever opened/navigated to from a notification.
function safePath(raw) {
  try {
    const u = new URL(raw || './#download', self.location.origin);
    if (u.origin !== self.location.origin) return '/#download';
    return u.pathname + u.search + u.hash;
  } catch (_) {
    return '/#download';
  }
}

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  // JSON null / arrays / strings must not crash the handler: every push
  // shows a notification.
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  // LOCKED (owner 2026-12-27): "Admin ⭐️", and the phone adds "from TheBetCeo"
  // by itself. An empty title made it say "TheBetCeo from TheBetCeo".
  const title = 'Admin ⭐️';
  const opts = {
    body: typeof data.body === 'string' && data.body
      ? data.body
      : 'You have a new message. Open to see it.',
    icon: '/api/icon?size=192',
    tag: typeof data.tag === 'string' && data.tag ? data.tag : ('tbc-' + Date.now()),
    data: { url: safePath(data.url) }
  };
  // Minimal fallback: some phones reject extra options and would show
  // nothing at all — a plain notification must always appear.
  e.waitUntil(self.registration.showNotification(title, opts)
    .catch(() => self.registration.showNotification(title, { body: opts.body, data: opts.data })));
});

self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const old = e.oldSubscription, oldEndpoint = old?.endpoint || '', oldKeys = old?.toJSON?.().keys;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let sub = e.newSubscription || null;
        if (!sub) {
          const key = Uint8Array.from(
            atob('BFHLPNmVWJN72wrCXDoKBGwevINeYEGFhP6mCvY65f1NDLNcVuX1an254SsbdvEP7nsSmbBY3-3asdjAZ6N6EMU'
              .replace(/-/g, '+').replace(/_/g, '/')),
            c => c.charCodeAt(0));
          sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        }
        // Send the OLD endpoint too so the server can transfer the phone /
        // owner tag to the new subscription and delete the stale one.
        const body = Object.assign({}, sub.toJSON(), { refresh: true, oldEndpoint, oldKeys });
        const r = await fetch('/api/subscribe', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
        });
        if (r.ok) return;
      } catch (_) {}
      await new Promise(res => setTimeout(res, 2000 * (attempt + 1)));
    }
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = safePath(e.notification.data?.url);
  const targetPath = target.split(/[?#]/)[0];
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    // Prefer a client already on the target page; never navigate an admin
    // panel (or any other page) away and lose its state/token.
    for (const c of list) {
      try {
        const cur = new URL(c.url);
        if (cur.pathname === targetPath && 'focus' in c) {
          const isAdmin = /^\/(admin|admin-panel|owner)(\/|$)/.test(targetPath);
          const differs = (cur.pathname + cur.search + cur.hash) !== target;
          // Land on the exact section/query the push promised; an admin
          // panel is only ever navigated for a ban-lift unlock link.
          const onlyHash = (cur.pathname + cur.search) === target.split('#')[0]; // no reload: the open panel stays open
          if (differs && c.navigate && (!isAdmin || onlyHash || target.includes('unlock='))) {
            return c.navigate(target).then(() => c.focus()).catch(() => c.focus());
          }
          return c.focus();
        }
      } catch (_) {}
    }
    return clients.openWindow(target);
  }));
});

// Refresh-on-open: the asking page (only that page) is told whether ITS
// page content changed, by content hash — same-length updates count too.
self.addEventListener('message', (e) => {
  if (!e.data) return;
  if (e.data.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  if (e.data.type !== 'APP_REFRESH') return;
  const source = e.source;
  e.waitUntil((async () => {
    let changed = false;
    try {
      const path = safePath(e.data.url || '/').split(/[?#]/)[0] || '/';
      const cache = await caches.open('tbc-vcf-meta');
      const metaKey = '/__meta' + (path === '/' ? '/__index' : path);
      const prev = await cache.match(metaKey);
      const prevText = prev ? await prev.text() : '';
      const r = await fetch(path + '?__refresh=' + Date.now(), { cache: 'no-store' });
      // An error/maintenance body must never become the baseline
      // (round2-42): keep the old baseline, report no change.
      if (!r.ok) {
        if (source && source.postMessage) source.postMessage({ type: 'APP_REFRESHED', changed: false });
        return;
      }
      const text = await r.text();
      let meta = text.length + ':';
      if (crypto?.subtle) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        meta += [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
      } else {
        meta += (r.headers.get('etag') || '');
      }
      if (prevText && prevText !== meta) changed = true;
      await cache.put(metaKey, new Response(meta));
    } catch (_) {}
    if (source && source.postMessage) source.postMessage({ type: 'APP_REFRESHED', changed });
  })());
});

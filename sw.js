// TheBetCeo VCF service worker.
// Honest limit: without a push server (VAPID keys + a subscriptions table +
// a scheduled sender Mon/Wed/Fri 20:00 Africa/Lagos), a static site cannot
// wake a fully closed app on every phone. This worker enables notifications
// when the app is opened / periodic sync runs where the browser supports it,
// and is ready to receive true Web Push once a sender exists.
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'new-contacts') {
    e.waitUntil(self.registration.showNotification('TheBetCeo 📲', {
      body: 'Check for new contacts — download New contacts to get everything you missed.',
      icon: 'https://thebetceo-basketball.pages.dev/icons/app-192.png',
      tag: 'new-contacts'
    }));
  }
});
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  e.waitUntil(self.registration.showNotification(data.title || 'TheBetCeo 📲', {
    body: data.body || 'New contacts are waiting. Download New contacts to get everything you missed.',
    icon: 'https://thebetceo-basketball.pages.dev/icons/app-192.png',
    tag: 'new-contacts'
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return clients.openWindow('./');
  }));
});


// Refresh on open: the page asks for the newest copy on open and on coming
// back after a minute away; it reloads once only if a new version arrived.
const VCF_CACHE = 'vcf-app-v1';
async function vcfNewest() {
  const cache = await caches.open(VCF_CACHE);
  const saved = await cache.match('./');
  const res = await fetch('./', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error('http ' + res.status);
  const text = await res.clone().text();
  const old = saved ? await saved.text() : null;
  await cache.put('./', res.clone());
  return old !== null && old !== text;
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VCF_CACHE);
    const saved = await cache.match('./');
    if (!saved) { try { await vcfNewest(); } catch (_e) {} return fetch(req); }
    const job = vcfNewest();
    e.waitUntil(job.catch(() => undefined));
    try {
      const changed = await Promise.race([job, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500))]);
      if (changed) return (await cache.match('./')) || saved;
      return saved;
    } catch (_e) {
      job.then((changed) => {
        if (changed) self.clients.matchAll({ type: 'window', includeUncontrolled: true })
          .then((all) => all.forEach((c) => { try { c.postMessage({ type: 'APP_UPDATED', changed: true }); } catch (_p) {} }))
          .catch(() => undefined);
      }).catch(() => undefined);
      return saved;
    }
  })());
});
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'SKIP_WAITING') self.skipWaiting();
  if (d.type === 'APP_REFRESH') {
    e.waitUntil((async () => {
      let ok = false, changed = false;
      try { changed = await vcfNewest(); ok = true; } catch (_e) { ok = false; }
      try { if (e.source && e.source.postMessage) e.source.postMessage({ type: 'APP_REFRESHED', ok: ok, changed: changed }); } catch (_p) {}
    })());
  }
});

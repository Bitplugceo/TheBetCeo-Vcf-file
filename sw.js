// TheBetCeo VCF service worker. v2026-12-26b push-fix
// True Web Push: VAPID + D1 subscriptions + Mon/Wed/Fri 20:00 Africa/Lagos sender.
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'new-contacts') {
    e.waitUntil(self.registration.showNotification('TheBetCeo 📲', {
      body: 'New contacts are ready\nDownload is now available for everyone',
      icon: '/api/icon?size=192',
      tag: 'new-contacts'
    }));
  }
});
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) {}
  const title=data.title || 'TheBetCeo 📲';
  const opts={body:data.body || 'New contacts are ready\nDownload is now available for everyone',
    icon:'/api/icon?size=192', tag:data.tag || ('tbc-' + Date.now()),
    data:{url:data.url||'./#download'}};
  // Minimal fallback: some phones reject extra options and would show
  // nothing at all — a plain notification must always appear.
  e.waitUntil(self.registration.showNotification(title,opts)
    .catch(()=>self.registration.showNotification(title,{body:opts.body,data:opts.data})));
});
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    try {
      const key = Uint8Array.from(atob('BFHLPNmVWJN72wrCXDoKBGwevINeYEGFhP6mCvY65f1NDLNcVuX1an254SsbdvEP7nsSmbBY3-3asdjAZ6N6EMU'.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
      const sub = await self.registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key});
      await fetch('/api/subscribe', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(sub)});
    } catch (_) {}
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const data_url=e.notification.data?.url;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { if (data_url && c.navigate) c.navigate(data_url).catch(()=>{}); return c.focus(); }
    return clients.openWindow(data_url||'./#download');
  }));
});

// Refresh-on-open: page asks if a newer copy arrived; compare index size+etag.
self.addEventListener('message', (e) => {
  if (!e.data) return;
  if (e.data.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  if (e.data.type !== 'APP_REFRESH') return;
  e.waitUntil((async () => {
    let changed = false;
    try {
      const cache = await caches.open('tbc-vcf-meta');
      const prev = await cache.match('/__index_meta');
      const prevText = prev ? await prev.text() : '';
      const r = await fetch('/?__refresh=' + Date.now(), { cache: 'no-store' });
      const meta = (r.headers.get('etag') || '') + ':' + (r.headers.get('content-length') || (await r.clone().text()).length);
      if (prevText && prevText !== meta) changed = true;
      await cache.put('/__index_meta', new Response(meta));
    } catch (_) {}
    const clientsList = await self.clients.matchAll({ includeUncontrolled: true });
    clientsList.forEach((c) => c.postMessage({ type: 'APP_REFRESHED', changed }));
  })());
});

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
    badge: 'https://thebetceo-basketball.pages.dev/icons/app-192.png',
    tag: 'new-contacts-' + Date.now(), renotify: true, silent: false,
    data:{url:data.url||'./#download'}
  }));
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
    for (const c of list) if ('focus' in c) return c.focus();
    return clients.openWindow(data_url||'./#download');
  }));
});

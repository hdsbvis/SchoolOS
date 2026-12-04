// SchoolOS on a phone: shows notifications from the SchoolOS server and opens the right page when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});   // the app always loads live from the server

self.addEventListener('push', e => {
  let n = {}; try { n = e.data.json(); } catch { n = { title: 'SchoolOS', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(n.title || 'SchoolOS', {
    body: n.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: n.tag || undefined,
    data: { launch: n.launch || 'schoolos:open', actions: n.actions || [] },
    actions: (n.actions || []).map((a, i) => ({ action: String(i), title: a.label })),
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {}, a = d.actions?.[+e.action];
  const link = a ? a.uri : d.launch;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => new URL(c.url).origin === self.location.origin);
    if (w) { await w.focus(); w.postMessage({ link }); }
    else await self.clients.openWindow('/?link=' + encodeURIComponent(link));
  })());
});

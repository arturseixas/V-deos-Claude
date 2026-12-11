// Service worker do Himitsu: mostra notificações do sistema e
// traz o app para frente quando a pessoa clica nelas.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        client.postMessage({ type: 'notification-click', data });
        return client.focus();
      }
      const url = new URL(self.registration.scope);
      if (data.conversationId) url.searchParams.set('c', data.conversationId);
      return self.clients.openWindow(url.href);
    })()
  );
});

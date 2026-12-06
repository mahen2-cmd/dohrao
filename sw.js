// The service worker: it only shows reminder pushes. It has no fetch handler, so it caches nothing.

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data?.json() ?? {};
  } catch {
    // Not JSON; show the plain default below.
  }
  event.waitUntil(
    self.registration.showNotification(message.title ?? 'Dohrao', {
      body: message.body ?? '',
      tag: 'reminder',
      renotify: true,
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      data: { url: message.url ?? './' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url.startsWith(self.registration.scope));
      if (!open) return self.clients.openWindow('./');
      // Take the open window to the app's home too, where the cards are waiting.
      const home = new URL('./', self.registration.scope).href;
      return (open.navigate ? open.navigate(home).catch(() => open) : Promise.resolve(open)).then((client) => (client ?? open).focus());
    }),
  );
});

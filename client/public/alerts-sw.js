// Shows an alert when Enerlectra is closed. It stores nothing and never touches page loading.
// The message is fixed: details stay inside Enerlectra, behind the person's own sign-in.
self.addEventListener('push', event => event.waitUntil(self.registration.showNotification('Enerlectra', {
  body: 'One of your visits is new or has changed. Open to see it.', icon: '/enerlectra-192.png', badge: '/enerlectra-192.png', tag: 'visit', renotify: true })));
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async open => {
    const target = '/workspace/notifications';
    if (!open.length) return self.clients.openWindow(target);
    await open[0].focus();
    return open[0].navigate(target).catch(() => undefined);
  }));
});

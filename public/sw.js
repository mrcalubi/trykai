// TryKai service worker: notifications for new messages only (DECISIONS.md,
// 12 December 2026). It caches nothing, so every deploy is picked up as usual.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  let data
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const title = data.title || 'TryKai'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || 'You have a new message.',
      icon: '/trykai.png',
      badge: '/favicon-32.png',
      tag: data.tag || data.url || 'trykai-message',
      renotify: true,
      data: { url: data.url || '/messages' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || '/messages', self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.navigate(target)
          return client.focus()
        }
      }
      return self.clients.openWindow(target)
    }),
  )
})

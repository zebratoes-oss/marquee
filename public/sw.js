// Marquee service worker: shows "your turn" alerts. Pushes arrive empty; the message is fetched from /api/inbox.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  e.waitUntil((async () => {
    let m = {};
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) m = await (await fetch("/api/inbox?ep=" + encodeURIComponent(sub.endpoint), { cache: "no-store" })).json();
    } catch (err) {}
    await self.registration.showNotification(m.title || "Marquee", {
      body: m.body || "It's your move!",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: m.url || "/" },
      tag: "marquee-turn",
      renotify: true
    });
  })());
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if ("focus" in w) { try { await w.navigate(url); } catch (err) {} return w.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});

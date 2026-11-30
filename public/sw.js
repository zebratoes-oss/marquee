// Marquee service worker: shows "your turn" alerts. Pushes arrive empty; the message is fetched from /api/inbox.
// Tapping an alert opens that exact game, in the open app if there is one.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  e.waitUntil((async () => {
    let m = {};
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) m = (await (await fetch("/api/inbox?ep=" + encodeURIComponent(sub.endpoint), { cache: "no-store" })).json()) || {};
    } catch (err) {}
    const url = m.url || (m.gid ? "/#g-" + m.gid : "/");
    await self.registration.showNotification(m.title || "Marquee", {
      body: m.body || "It's your move!",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url },
      tag: "marquee-" + (m.gid || "turn"),
      renotify: true
    });
    try { if (self.navigator.setAppBadge) self.navigator.setAppBadge((await self.registration.getNotifications()).length || 1); } catch (err) {}
  })());
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin);
  e.waitUntil((async () => {
    // Park the target where the page can always find it when it comes back to the front. iPhones sometimes resume the
    // Home Screen app without delivering messages, which left the old screen showing.
    try { await (await caches.open("mq-open")).put("/__open", new Response(JSON.stringify({ hash: url.hash || "", at: Date.now() }))); } catch (err) {}
    try { if (self.navigator.setAppBadge) { const left = (await self.registration.getNotifications()).length; left ? self.navigator.setAppBadge(left) : self.navigator.clearAppBadge(); } } catch (err) {}
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = wins.find(c => c.focused) || wins.find(c => c.visibilityState === "visible") || wins[0];
    if (w) {
      // the page switches games itself (works even if this worker doesn't control it yet)
      try { w.postMessage({ type: "open", hash: url.hash }); } catch (err) { try { await w.navigate(url.href); } catch (er2) {} }
      try { return await w.focus(); } catch (err) {}
    }
    return self.clients.openWindow(url.href);
  })());
});

// Stand-in for the Claude page features the game was built on (shared data + "who am I"),
// backed by this site's own API, so live rooms and leaderboards work unchanged.
(() => {
  const api = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || "error"), { code: j.error || "error" }); return j; });
  const device = (() => {
    try { let d = localStorage.getItem("mq:device"); if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)); localStorage.setItem("mq:device", d); } return d; }
    catch (e) { return "anon-" + String(Math.random()).slice(2); }
  })();
  const snap = d => ({ exists: !!d.exists, data: () => d.data });
  function doc(path) {
    return {
      get: () => api("/api/doc", { op: "get", path }).then(snap),
      set: data => api("/api/doc", { op: "set", path, data }),
      update: data => api("/api/doc", { op: "update", path, data }),
      acquire: ({ holder, ttlMs }) => api("/api/doc", { op: "lock", path, holder, ttlMs }),
      onSnapshot(cb, err) {
        let stop = false, last = "";
        const tick = async () => {
          if (stop) return;
          try { const d = await api("/api/doc", { op: "get", path }); const s = JSON.stringify(d); if (s !== last) { last = s; cb(snap(d)); } }
          catch (e) { if (err) err(e); }
          if (!stop) setTimeout(tick, document.hidden ? 5000 : 1200);
        };
        tick(); return () => { stop = true; };
      }
    };
  }
  function query(col, q) {
    q = q || {};
    return {
      where: (f, op, v) => query(col, Object.assign({}, q, { where: [f, v] })),
      orderBy: (f, dir) => query(col, Object.assign({}, q, { order: [f, dir || "asc"] })),
      limit: n => query(col, Object.assign({}, q, { limit: n })),
      get: () => api("/api/col", Object.assign({ op: "query", col }, q)).then(r => ({ docs: r.docs.map(d => ({ id: d.id, data: () => d.data })) })),
      add: data => api("/api/col", { op: "add", col, data })
    };
  }
  const db = { doc, collection: c => query(c) };
  const user = { id: async () => device, can: async () => true, isOwner: async () => false };
  window.claude = { use: async name => name === "db" ? db : name === "user" ? user : null };
  window.MQ = { device, api };
})();

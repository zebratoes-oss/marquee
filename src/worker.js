// Marquee — Cloudflare Worker + one Durable Object that stores everything the game shares:
// 1v1 text games, live rooms, leaderboards, and Web Push subscriptions for "your turn" alerts.
import { DurableObject } from "cloudflare:workers";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const MAX_BODY = 96 * 1024;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uText = str => b64u(new TextEncoder().encode(str));
async function sha(str) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)); return [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join(""); }

const ROOM_RE = /^rooms\/[A-Z]{4}$/, GID_RE = /^[a-z0-9]{4,12}$/;

export class Store extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.kv = ctx.storage; }

  /* ---------- generic docs (live rooms) */
  async docGet(path) { const d = await this.kv.get("doc:" + path); return { exists: d != null, data: d ?? null }; }
  async docSet(path, data) { await this.kv.put("doc:" + path, data); return { ok: true }; }
  async docUpdate(path, data) {
    const cur = (await this.kv.get("doc:" + path)) || {};
    await this.kv.put("doc:" + path, Object.assign(cur, data)); return { ok: true };
  }
  async lock(path, holder, ttlMs) {
    const k = "lock:" + path, now = Date.now(), cur = await this.kv.get(k);
    if (cur && cur.until > now && cur.holder !== holder) return { acquired: false };
    await this.kv.put(k, { holder, until: now + Math.min(Math.max(ttlMs || 4000, 500), 15000) });
    return { acquired: true };
  }

  /* ---------- leaderboard collection */
  async colAdd(col, data) {
    const n = (await this.kv.get("count:" + col)) || 0;
    if (n >= 5000) throw new Error("full");
    const id = crypto.randomUUID().slice(0, 12);
    await this.kv.put("col:" + col + ":" + id, data); await this.kv.put("count:" + col, n + 1);
    return { id };
  }
  async colQuery(col, where, order, limit) {
    const all = await this.kv.list({ prefix: "col:" + col + ":" });
    let rows = [...all].map(([k, v]) => ({ id: k.slice(("col:" + col + ":").length), data: v }));
    if (where) rows = rows.filter(r => r.data && r.data[where[0]] === where[1]);
    if (order) rows.sort((a, b) => ((a.data[order[0]] ?? 0) - (b.data[order[0]] ?? 0)) * (order[1] === "desc" ? -1 : 1));
    return { docs: rows.slice(0, Math.min(limit || 50, 200)) };
  }

  /* ---------- 1v1 text games */
  async gameGet(gid) { return (await this.kv.get("game:" + gid)) || null; }
  async gameSave(gid, state, baseV, seat, ep, notice, from) {
    const cur = await this.kv.get("game:" + gid);
    if (cur && baseV !== cur.v) return { conflict: true, game: cur };
    let seats = {};
    if (!cur && from && GID_RE.test(from)) { const old = await this.kv.get("game:" + from); if (old && old.seats) seats = Object.assign({}, old.seats); }
    const g = cur || { v: 0, seats, created: Date.now() };
    g.state = state; g.v = (g.v || 0) + 1; g.at = Date.now();
    if (ep && seat != null) g.seats[seat] = ep;
    await this.kv.put("game:" + gid, g);
    // tell whoever is up now (or everyone else, if it's over)
    const targets = state.st === "over" ? Object.keys(g.seats).filter(s => +s !== seat).map(s => g.seats[s]) : (state.tn !== seat && g.seats[state.tn] ? [g.seats[state.tn]] : []);
    let pushed = 0;
    for (const t of new Set(targets)) if (t && t !== ep) pushed += await this.notify(t, notice || { title: "Marquee", body: "Your move!" }, "/#g-" + gid);
    return { v: g.v, pushed };
  }
  async gameSeat(gid, seat, ep) {
    const g = await this.kv.get("game:" + gid); if (!g) return { ok: false };
    g.seats = g.seats || {}; if (ep) g.seats[seat] = ep; await this.kv.put("game:" + gid, g); return { ok: true };
  }

  /* ---------- web push (payload-free: the service worker fetches the message from /api/inbox) */
  async vapid() {
    let v = await this.kv.get("vapid");
    if (!v) {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      v = { pub: b64u(await crypto.subtle.exportKey("raw", pair.publicKey)), jwk: await crypto.subtle.exportKey("jwk", pair.privateKey) };
      await this.kv.put("vapid", v);
    }
    return v;
  }
  async register(sub) {
    if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint)) throw new Error("bad subscription");
    await this.kv.put("sub:" + await sha(sub.endpoint), sub); return { ok: true };
  }
  async inbox(ep) { const k = "inbox:" + await sha(ep); const m = await this.kv.get(k); return m || null; }
  async notify(ep, notice, url) {
    const h = await sha(ep), sub = await this.kv.get("sub:" + h); if (!sub) return 0;
    await this.kv.put("inbox:" + h, { title: String(notice.title || "Marquee").slice(0, 80), body: String(notice.body || "").slice(0, 240), url, at: Date.now() });
    const v = await this.vapid(), aud = new URL(sub.endpoint).origin;
    const head = b64uText(JSON.stringify({ typ: "JWT", alg: "ES256" }));
    const claims = b64uText(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:marquee-alerts@example.com" }));
    const key = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + claims));
    try {
      const r = await fetch(sub.endpoint, { method: "POST", headers: { TTL: "86400", Urgency: "high", Authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.pub}`, "Content-Length": "0" } });
      if (r.status === 404 || r.status === 410) { await this.kv.delete("sub:" + h); return 0; }
      return r.ok ? 1 : 0;
    } catch (e) { return 0; }
  }
}

async function body(req) {
  const t = await req.text(); if (t.length > MAX_BODY) throw new Error("too big");
  return t ? JSON.parse(t) : {};
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    if (!p.startsWith("/api/")) return env.ASSETS.fetch(req);
    const st = env.STORE.get(env.STORE.idFromName("main"));
    try {
      if (p === "/api/vapid") return json({ key: (await st.vapid()).pub });
      if (p === "/api/push/register" && req.method === "POST") { const b = await body(req); return json(await st.register(b.sub)); }
      if (p === "/api/inbox") { const ep = url.searchParams.get("ep") || ""; return json(await st.inbox(ep) || {}); }

      if (p === "/api/doc" && req.method === "POST") {
        const b = await body(req); if (!ROOM_RE.test(b.path || "")) return bad("bad path");
        if (b.op === "get") return json(await st.docGet(b.path));
        if (b.op === "set") return json(await st.docSet(b.path, b.data));
        if (b.op === "update") return json(await st.docUpdate(b.path, b.data));
        if (b.op === "lock") return json(await st.lock(b.path, String(b.holder || ""), b.ttlMs));
        return bad("bad op");
      }
      if (p === "/api/col" && req.method === "POST") {
        const b = await body(req); if (b.col !== "scores") return bad("bad collection");
        if (b.op === "add") {
          const d = b.data || {};
          if (typeof d.lv !== "string" || !/^[A-Z]{1,3}$/.test(d.ini || "") || !Number.isInteger(d.score) || d.score <= 0 || d.score >= 10000) return bad("bad score");
          return json(await st.colAdd("scores", { lv: d.lv.slice(0, 40), ini: d.ini, score: d.score, at: Date.now(), won: d.won ? 1 : 0 }));
        }
        if (b.op === "query") return json(await st.colQuery("scores", b.where, b.order, b.limit));
        return bad("bad op");
      }
      const gm = /^\/api\/game\/([a-z0-9]+)(\/seat)?$/.exec(p);
      if (gm) {
        const gid = gm[1]; if (!GID_RE.test(gid)) return bad("bad game id");
        if (req.method === "GET") { const g = await st.gameGet(gid); return g ? json({ state: g.state, v: g.v }) : bad("not found", 404); }
        const b = await body(req);
        if (gm[2]) return json(await st.gameSeat(gid, +b.seat, b.ep || null));
        if (!b.state || !Array.isArray(b.state.p) || !Array.isArray(b.state.ch)) return bad("bad state");
        const r = await st.gameSave(gid, b.state, b.baseV ?? 0, b.seat == null ? null : +b.seat, b.ep || null, b.notice, b.from || null);
        return r.conflict ? json({ conflict: true, state: r.game.state, v: r.game.v }, 409) : json(r);
      }
      return bad("not found", 404);
    } catch (e) { return bad(e.message || "error", 500); }
  }
};

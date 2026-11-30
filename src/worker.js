// Marquee — Cloudflare Worker + one Durable Object that stores everything the game shares:
// 1v1 text games, live rooms, leaderboards, and Web Push subscriptions for "your turn" alerts.
import { DurableObject } from "cloudflare:workers";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const MAX_BODY = 96 * 1024;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uText = str => b64u(new TextEncoder().encode(str));
async function sha(str) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)); return [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join(""); }

const ROOM_RE = /^rooms\/[A-Z]{4}$/, GID_RE = /^[a-z0-9]{4,12}$/, UNAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const b64uDec = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function hashPw(pw, saltB64) {
  const salt = saltB64 ? b64uDec(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return { salt: b64u(salt), hash: b64u(bits) };
}
const SESSION_DAYS = 120;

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

  /* ---------- accounts (username + password) and head-to-head records */
  async signup(name, pw) {
    if (!UNAME_RE.test(name || "")) throw new Error("Usernames are 3 to 16 letters, numbers or _");
    if (typeof pw !== "string" || pw.length < 6 || pw.length > 128) throw new Error("Passwords need at least 6 characters");
    const u = name.toLowerCase();
    if (await this.kv.get("user:" + u)) throw new Error("That username is taken");
    const h = await hashPw(pw);
    await this.kv.put("user:" + u, { u, name, salt: h.salt, hash: h.hash, created: Date.now(), eps: [], games: [], opps: {}, played: 0, won: 0 });
    return this.newSession(u, name);
  }
  async login(name, pw) {
    const u = String(name || "").toLowerCase(), user = await this.kv.get("user:" + u);
    const lock = (await this.kv.get("fails:" + u)) || { n: 0, until: 0 };
    if (lock.until > Date.now()) throw new Error("Too many tries. Wait 10 minutes.");
    if (!user || (await hashPw(String(pw || ""), user.salt)).hash !== user.hash) {
      lock.n++; if (lock.n >= 10) { lock.n = 0; lock.until = Date.now() + 10 * 60000; }
      await this.kv.put("fails:" + u, lock); throw new Error("Wrong username or password");
    }
    await this.kv.delete("fails:" + u);
    return this.newSession(u, user.name);
  }
  async newSession(u, name) {
    const t = b64u(crypto.getRandomValues(new Uint8Array(24)));
    await this.kv.put("sess:" + t, { u, exp: Date.now() + SESSION_DAYS * 864e5 });
    return { token: t, name, u };
  }
  async session(t) {
    if (!t) return null; const s = await this.kv.get("sess:" + t);
    if (!s || s.exp < Date.now()) return null; return s.u;
  }
  async logout(t) { if (t) await this.kv.delete("sess:" + t); return { ok: true }; }
  async userName(u) { const x = u && await this.kv.get("user:" + u); return x ? x.name : null; }
  async series(a, b) {
    if (!a || !b || a === b) return null;
    const [x, y] = a < b ? [a, b] : [b, a], r = await this.kv.get("h2h:" + x + "|" + y);
    return r ? { [x]: r.wx, [y]: r.wy, games: r.wx + r.wy } : { [x]: 0, [y]: 0, games: 0 };
  }
  async me(u) {
    const user = await this.kv.get("user:" + u); if (!user) return null;
    const h2h = [];
    for (const o of Object.keys(user.opps || {})) {
      const sr = await this.series(u, o); if (!sr || !sr.games) continue;
      h2h.push({ opp: o, name: (await this.userName(o)) || o, w: sr[u], l: sr[o], games: sr.games });
    }
    h2h.sort((a, b) => b.games - a.games);
    const games = [];
    for (const gid of (user.games || []).slice(0, 25)) {
      const g = await this.kv.get("game:" + gid); if (!g || !g.state) continue;
      const seat = Object.keys(g.users || {}).find(k => g.users[k] === u);
      games.push({ gid, p: g.state.p, tn: g.state.tn, st: g.state.st, win: g.state.win, me: seat == null ? null : +seat, at: g.at || g.created });
    }
    return { name: user.name, u, played: user.played || 0, won: user.won || 0, h2h, games };
  }
  async addGameToUser(u, gid) {
    const user = await this.kv.get("user:" + u); if (!user) return;
    user.games = [gid].concat((user.games || []).filter(x => x !== gid)).slice(0, 100);
    await this.kv.put("user:" + u, user);
  }
  async userEps(u) { const x = u && await this.kv.get("user:" + u); return x ? (x.eps || []) : []; }
  async seatUsers(g) {
    const out = {};
    for (const [seat, u] of Object.entries(g.users || {})) out[seat] = { u, name: (await this.userName(u)) || u };
    return out;
  }

  /* ---------- 1v1 text games */
  async gameGet(gid) {
    const g = await this.kv.get("game:" + gid); if (!g) return null;
    const users = await this.seatUsers(g);
    return { state: g.state, v: g.v, users, series: g.state && g.state.p.length === 2 && g.users ? await this.series(g.users[0], g.users[1]) : null };
  }
  async gameSave(gid, state, baseV, seat, ep, notice, from, u) {
    const cur = await this.kv.get("game:" + gid);
    if (cur && baseV !== cur.v) return { conflict: true, game: cur };
    let seats = {};
    if (!cur && from && GID_RE.test(from)) { const old = await this.kv.get("game:" + from); if (old && old.seats) seats = Object.assign({}, old.seats); }
    let users = {};
    if (!cur && from && GID_RE.test(from)) { const old = await this.kv.get("game:" + from); if (old && old.users) users = Object.assign({}, old.users); }
    const g = cur || { v: 0, seats, users, created: Date.now() };
    g.users = g.users || {};
    const wasOver = cur && cur.state && cur.state.st === "over";
    g.state = state; g.v = (g.v || 0) + 1; g.at = Date.now();
    if (ep && seat != null) g.seats[seat] = ep;
    if (u && seat != null && !g.users[seat] && !Object.values(g.users).includes(u)) g.users[seat] = u;
    // head-to-head: count each finished 1v1 between two accounts once
    if (!wasOver && !g.recorded && state.st === "over" && state.p.length === 2 && state.win != null && g.users[0] && g.users[1] && g.users[0] !== g.users[1]) {
      const W = g.users[state.win], L = g.users[1 - state.win], [x, y] = W < L ? [W, L] : [L, W];
      const k = "h2h:" + x + "|" + y, r = (await this.kv.get(k)) || { wx: 0, wy: 0 };
      if (W === x) r.wx++; else r.wy++; r.last = Date.now(); await this.kv.put(k, r);
      for (const [who, won] of [[W, 1], [L, 0]]) {
        const usr = await this.kv.get("user:" + who); if (!usr) continue;
        usr.played = (usr.played || 0) + 1; usr.won = (usr.won || 0) + won; usr.opps = usr.opps || {}; usr.opps[who === W ? L : W] = 1;
        await this.kv.put("user:" + who, usr);
      }
      g.recorded = true;
    }
    await this.kv.put("game:" + gid, g);
    for (const x of Object.values(g.users)) await this.addGameToUser(x, gid);
    // tell whoever is up now (or everyone else, if it's over)
    const seatsToTell = state.st === "over" ? [...new Set(Object.keys(g.seats).concat(Object.keys(g.users)))].filter(x => +x !== seat) : (state.tn !== seat ? [String(state.tn)] : []);
    const mine = new Set([ep].concat(u ? await this.userEps(u) : []));
    const targets = new Set();
    for (const t of seatsToTell) { if (g.seats[t]) targets.add(g.seats[t]); for (const e of await this.userEps(g.users[t])) targets.add(e); }
    let pushed = 0;
    for (const t of targets) if (t && !mine.has(t)) pushed += await this.notify(t, notice || { title: "Marquee", body: "Your move!" }, "/#g-" + gid);
    return { v: g.v, pushed, users: await this.seatUsers(g), series: state.p.length === 2 ? await this.series(g.users[0], g.users[1]) : null };
  }
  async gameSeat(gid, seat, ep, u) {
    const g = await this.kv.get("game:" + gid); if (!g) return { ok: false };
    g.seats = g.seats || {}; g.users = g.users || {};
    if (ep) g.seats[seat] = ep;
    if (u && !g.users[seat] && !Object.values(g.users).includes(u)) g.users[seat] = u;
    await this.kv.put("game:" + gid, g);
    if (u && g.users[seat] === u) await this.addGameToUser(u, gid);
    return { ok: true, users: await this.seatUsers(g) };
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
  async register(sub, u) {
    if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint)) throw new Error("bad subscription");
    await this.kv.put("sub:" + await sha(sub.endpoint), sub);
    if (u) { const usr = await this.kv.get("user:" + u); if (usr) { usr.eps = [sub.endpoint].concat((usr.eps || []).filter(e => e !== sub.endpoint)).slice(0, 8); await this.kv.put("user:" + u, usr); } }
    return { ok: true };
  }
  // Each phone keeps a short queue (latest message per game). Every push pops the oldest one, so two games
  // pinging at once show two notifications. If the queue is empty, the last message is shown again
  // (browsers require every push to show something).
  async inbox(ep) {
    const k = "inbox:" + await sha(ep); let box = await this.kv.get(k); if (!box) return null;
    if (!box.q) box = { q: [box], last: null };
    box.q = box.q.filter(m => Date.now() - m.at < 864e5);
    const m = box.q.shift() || box.last; box.last = m || null;
    await this.kv.put(k, box); return m || null;
  }
  async notify(ep, notice, url) {
    const h = await sha(ep), sub = await this.kv.get("sub:" + h); if (!sub) return 0;
    const gid = (/#g-([a-z0-9]+)/.exec(url || "") || [])[1] || null;
    const msg = { title: String(notice.title || "Marquee").slice(0, 80), body: String(notice.body || "").slice(0, 240), url, gid, at: Date.now() };
    let box = await this.kv.get("inbox:" + h); if (!box || !box.q) box = { q: [], last: null };
    box.q = box.q.filter(m => m.gid !== gid || !gid).concat(msg).slice(-6);
    await this.kv.put("inbox:" + h, box);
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
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || null;
    try {
      const me = token ? await st.session(token) : null;
      if (p === "/api/auth/signup" && req.method === "POST") { const b = await body(req); return json(await st.signup(String(b.name || "").trim(), b.pw)); }
      if (p === "/api/auth/login" && req.method === "POST") { const b = await body(req); return json(await st.login(String(b.name || "").trim(), b.pw)); }
      if (p === "/api/auth/logout" && req.method === "POST") return json(await st.logout(token));
      if (p === "/api/me") { if (!me) return bad("signed out", 401); return json(await st.me(me)); }
      if (p === "/api/vapid") return json({ key: (await st.vapid()).pub });
      if (p === "/api/push/register" && req.method === "POST") { const b = await body(req); return json(await st.register(b.sub, me)); }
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
        if (req.method === "GET") { const g = await st.gameGet(gid); return g ? json(g) : bad("not found", 404); }
        const b = await body(req);
        if (gm[2]) return json(await st.gameSeat(gid, +b.seat, b.ep || null, me));
        if (!b.state || !Array.isArray(b.state.p) || !Array.isArray(b.state.ch)) return bad("bad state");
        const r = await st.gameSave(gid, b.state, b.baseV ?? 0, b.seat == null ? null : +b.seat, b.ep || null, b.notice, b.from || null, me);
        return r.conflict ? json({ conflict: true, state: r.game.state, v: r.game.v }, 409) : json(r);
      }
      return bad("not found", 404);
    } catch (e) { const m = e.message || "error"; return bad(m, /taken|Usernames|Passwords|Wrong username|Too many/.test(m) ? 400 : 500); }
  }
};

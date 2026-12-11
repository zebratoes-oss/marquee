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
// Ratings: Elo, everyone starts at 800. Bots have fixed ratings; the Daily and Rally don't count.
const START_RATING = 800;
const BOT_RATINGS = { tilly: 250, gus: 550, pete: 400, diane: 700, blaze: 900, greg: 1000, tyler: 1100, coach: 1200, sam: 1400, kenji: 1300, harold: 1500, nora: 1600, brad: 1700, gary: 1850, claire: 3000, fiona: 2200, proj: 2400, critic: 2600, oracle: 2800 };
const kFactor = n => n < 10 ? 40 : n < 30 ? 28 : 20;
const expect = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));
const RID_RE = /^[a-z0-9]{6,16}$/;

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
    await this.kv.put("user:" + u, { u, name, salt: h.salt, hash: h.hash, created: Date.now(), eps: [], games: [], opps: {}, played: 0, won: 0, rating: START_RATING, rn: 0, peak: START_RATING, rh: [], rk: {}, av: 0 });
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
    if (!s || s.exp < Date.now()) return null;
    if (s.exp - Date.now() < 90 * 864e5) { s.exp = Date.now() + SESSION_DAYS * 864e5; await this.kv.put("sess:" + t, s); }   // stay signed in while you keep playing
    return s.u;
  }
  async logout(t) { if (t) await this.kv.delete("sess:" + t); return { ok: true }; }
  async userName(u) { const x = u && await this.kv.get("user:" + u); return x ? x.name : null; }
  async series(a, b) {
    if (!a || !b || a === b) return null;
    const [x, y] = a < b ? [a, b] : [b, a], r = await this.kv.get("h2h:" + x + "|" + y);
    return r ? { [x]: r.wx, [y]: r.wy, games: r.wx + r.wy } : { [x]: 0, [y]: 0, games: 0 };
  }
  // one line per game for the games hub
  gameRow(gid, g, me) { const s = g.state; return { gid, p: s.p, tn: s.tn, st: s.st, win: s.win, lobby: s.lobby ? 1 : 0, max: s.max || 0, me, sp: s.sp || null, rd: s.rd || 1, l: s.l || null, lv: s.lv || 3, at: g.mv || g.at || g.created }; }
  async gameRows(ids) {
    const out = [];
    for (const gid of [...new Set(ids)].slice(0, 25)) { if (!GID_RE.test(gid)) continue; const g = await this.kv.get("game:" + gid); if (g && g.state) out.push(this.gameRow(gid, g, null)); }
    return out;
  }
  // hide a game from your hub for good (kept on the account, so it stays hidden on every device)
  async hideGame(u, gid, hide) {
    const usr = await this.kv.get("user:" + u); if (!usr) throw new Error("Sign in first");
    const h = new Set(usr.hid || []); if (hide) h.add(gid); else h.delete(gid);
    usr.hid = [...h].slice(-300); await this.kv.put("user:" + u, usr); return { ok: true, hid: usr.hid };
  }
  async me(u) {
    const user = await this.kv.get("user:" + u); if (!user) return null;
    const h2h = [];
    for (const o of Object.keys(user.opps || {})) {
      const sr = await this.series(u, o); if (!sr || !sr.games) continue;
      const ou = await this.kv.get("user:" + o);
      h2h.push({ opp: o, name: ou ? ou.name : o, w: sr[u], l: sr[o], games: sr.games, r: ou ? ou.rating ?? START_RATING : null, av: ou ? ou.av || 0 : 0 });
    }
    h2h.sort((a, b) => b.games - a.games);
    const games = [];
    for (const gid of (user.games || []).slice(0, 25)) {
      const g = await this.kv.get("game:" + gid); if (!g || !g.state) continue;
      const seat = Object.keys(g.users || {}).find(k => g.users[k] === u);
      games.push(this.gameRow(gid, g, seat == null ? null : +seat));
    }
    return Object.assign(this.pub(user), { h2h, games, hid: user.hid || [], friends: user.friends || [], freqIn: user.freqIn || [], freqOut: user.freqOut || [] });
  }
  async applyRating(u, d, kind, won) {
    const usr = await this.kv.get("user:" + u); if (!usr) return null;
    const r = Math.max(100, (usr.rating ?? START_RATING) + d);
    usr.rating = r; usr.rn = (usr.rn || 0) + 1; usr.peak = Math.max(usr.peak || 0, r);
    usr.rh = (usr.rh || []).concat([[Date.now(), r]]).slice(-40);
    usr.rk = usr.rk || {}; const k = usr.rk[kind] || { w: 0, l: 0 }; if (won) k.w++; else k.l++; usr.rk[kind] = k;
    await this.kv.put("user:" + u, usr);
    return { r, d };
  }
  async rateDuo(W, L) {
    const a = await this.kv.get("user:" + W), b = await this.kv.get("user:" + L); if (!a || !b) return null;
    const ra = a.rating ?? START_RATING, rb = b.rating ?? START_RATING;
    const dw = Math.round(kFactor(a.rn || 0) * (1 - expect(ra, rb))), dl = Math.round(kFactor(b.rn || 0) * (0 - expect(rb, ra)));
    return { [W]: await this.applyRating(W, dw, "duo", 1), [L]: await this.applyRating(L, dl, "duo", 0) };
  }
  async rateBot(u, lv, rid, won) {
    if (!(lv in BOT_RATINGS) || !RID_RE.test(rid || "")) throw new Error("bad bot game");
    const key = "rb:" + u + ":" + rid, done = await this.kv.get(key); if (done) return done;
    const usr = await this.kv.get("user:" + u); if (!usr) throw new Error("signed out");
    const d = Math.round(kFactor(usr.rn || 0) * ((won ? 1 : 0) - expect(usr.rating ?? START_RATING, BOT_RATINGS[lv])));
    const res = await this.applyRating(u, d, "bot", won ? 1 : 0); await this.kv.put(key, res); return res;
  }
  // Party rooms: the server reads the finished room itself; only players who claimed their seat while signed in are rated.
  async claimRoom(room, uid, u) {
    if (!/^[A-Z]{4}$/.test(room) || !uid || !u) throw new Error("bad claim");
    await this.kv.put("rclaim:" + room + ":" + String(uid).slice(0, 64), { u, at: Date.now() }); return { ok: true };
  }
  async rateGroup(room, u) {
    const d = await this.kv.get("doc:rooms/" + room); const s = d && d.state;
    if (!s || s.st !== "over" || s.win == null || !RID_RE.test(s.rid || "")) return { rated: null };
    const key = "rg:" + room + ":" + s.rid, done = await this.kv.get(key); if (done) return { rated: done };
    const accts = [];
    for (const pl of d.players || []) { const c = await this.kv.get("rclaim:" + room + ":" + pl.id); accts.push(c && c.at > (d.created || 0) - 864e5 ? c.u : null); }
    const out = await this.rateSeats(s, accts, "party");
    await this.kv.put(key, out || {}); return { rated: out || {} };
  }
  // Rate a finished 3+ player game: everyone is compared with everyone, by who lasted longer.
  async rateSeats(s, accts, kind) {
    const lives = s.lv || 3, letters = s.p.map(() => 0), outAt = s.p.map(() => Infinity);
    (s.hs || []).forEach((h, i) => { letters[h.l]++; if (letters[h.l] >= lives && outAt[h.l] === Infinity) outAt[h.l] = i; });
    const place = i => i === s.win ? 1e9 : outAt[i] === Infinity ? 1e8 : outAt[i];   // higher is better
    const seats = s.p.map((_, i) => i).filter(i => accts[i] && accts.indexOf(accts[i]) === i);
    if (seats.length < 2) return null;
    const users = {}; for (const i of seats) users[i] = await this.kv.get("user:" + accts[i]);
    const deltas = {};
    for (const i of seats) {
      const ri = users[i].rating ?? START_RATING; let sum = 0;
      for (const j of seats) if (j !== i) sum += (place(i) > place(j) ? 1 : 0) - expect(ri, users[j].rating ?? START_RATING);
      deltas[i] = Math.round(kFactor(users[i].rn || 0) / (seats.length - 1) * sum);
    }
    const out = {}; for (const i of seats) out[accts[i]] = await this.applyRating(accts[i], deltas[i], kind, i === s.win ? 1 : 0);
    return out;
  }
  pub(usr) {
    return { u: usr.u, name: usr.name, rating: usr.rating ?? START_RATING, rn: usr.rn || 0, peak: usr.peak || usr.rating || START_RATING,
      rk: usr.rk || {}, rh: usr.rh || [], av: usr.av || 0, played: usr.played || 0, won: usr.won || 0, created: usr.created };
  }
  async profile(name, viewer) {
    const usr = await this.kv.get("user:" + String(name || "").toLowerCase()); if (!usr) return null;
    const out = this.pub(usr);
    if (viewer && viewer !== usr.u) { out.vs = await this.series(viewer, usr.u); out.rel = (usr.friends || []).includes(viewer) ? "friends" : (usr.freqIn || []).includes(viewer) ? "sent" : (usr.freqOut || []).includes(viewer) ? "incoming" : "none"; }
    return out;
  }
  // Rankings: everyone with a rated game, or just you and your friends. Includes where you stand.
  async top(limit, viewer, friendsOnly) {
    let keep = null;
    if (friendsOnly) { const me = viewer && await this.kv.get("user:" + viewer); if (!me) return { rows: [], me: null, of: 0 }; keep = new Set((me.friends || []).concat([viewer])); }
    const all = await this.kv.list({ prefix: "user:" }), rows = [];
    for (const [, usr] of all) if (usr && usr.u && (keep ? keep.has(usr.u) : usr.rn)) rows.push({ u: usr.u, name: usr.name, rating: usr.rating ?? START_RATING, rn: usr.rn || 0, av: usr.av || 0, peak: usr.peak || 0 });
    rows.sort((a, b) => b.rating - a.rating || b.rn - a.rn || a.name.localeCompare(b.name));
    rows.forEach((r, i) => r.rank = i + 1);
    const mine = viewer ? rows.find(r => r.u === viewer) || null : null;
    return { rows: rows.slice(0, limit || 25), me: mine, of: rows.length };
  }
  async setAvatar(u, data) {
    const usr = await this.kv.get("user:" + u); if (!usr) throw new Error("signed out");
    if (data == null) { await this.kv.delete("av:" + u); usr.av = 0; await this.kv.put("user:" + u, usr); return { av: 0 }; }
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(data));
    if (!m || m[2].length > 90000) throw new Error("Photo is too big");
    await this.kv.put("av:" + u, { type: "image/" + m[1], b64: m[2] }); usr.av = (usr.av || 0) + 1; await this.kv.put("user:" + u, usr);
    return { av: usr.av };
  }
  /* ---------- friends: requests, accept/decline, list with head-to-head */
  async friendTarget(name) { const t = await this.kv.get("user:" + String(name || "").toLowerCase().trim()); if (!t) throw new Error("No player with that username"); return t; }
  async friendRequest(u, name) {
    const me = await this.kv.get("user:" + u), t = await this.friendTarget(name); if (!me) throw new Error("signed out");
    if (t.u === u) throw new Error("That's you");
    me.friends = me.friends || []; t.friends = t.friends || [];
    if (me.friends.includes(t.u)) return { status: "friends", name: t.name };
    me.freqIn = me.freqIn || []; me.freqOut = me.freqOut || []; t.freqIn = t.freqIn || []; t.freqOut = t.freqOut || [];
    if (me.freqIn.includes(t.u)) return this.friendRespond(u, t.u, true);   // they already asked: just accept
    if (!me.freqOut.includes(t.u)) { me.freqOut.unshift(t.u); t.freqIn.unshift(u); me.freqOut = me.freqOut.slice(0, 100); t.freqIn = t.freqIn.slice(0, 100); }
    await this.kv.put("user:" + u, me); await this.kv.put("user:" + t.u, t);
    for (const e of t.eps || []) await this.notify(e, { title: "Friend request", body: `${me.name} wants to be friends on Marquee.` }, "/#friends");
    return { status: "sent", name: t.name };
  }
  async friendRespond(u, other, accept) {
    const me = await this.kv.get("user:" + u), t = await this.friendTarget(other); if (!me) throw new Error("signed out");
    me.freqIn = (me.freqIn || []).filter(x => x !== t.u); t.freqOut = (t.freqOut || []).filter(x => x !== u);
    me.freqOut = (me.freqOut || []).filter(x => x !== t.u); t.freqIn = (t.freqIn || []).filter(x => x !== u);
    if (accept) {
      me.friends = [t.u].concat((me.friends || []).filter(x => x !== t.u)).slice(0, 300);
      t.friends = [u].concat((t.friends || []).filter(x => x !== u)).slice(0, 300);
      for (const e of t.eps || []) await this.notify(e, { title: "New friend", body: `${me.name} accepted your friend request.` }, "/#friends");
    }
    await this.kv.put("user:" + u, me); await this.kv.put("user:" + t.u, t);
    return { status: accept ? "friends" : "declined", name: t.name };
  }
  async friendRemove(u, other) {
    const me = await this.kv.get("user:" + u), t = await this.friendTarget(other); if (!me) throw new Error("signed out");
    me.friends = (me.friends || []).filter(x => x !== t.u); t.friends = (t.friends || []).filter(x => x !== u);
    me.freqOut = (me.freqOut || []).filter(x => x !== t.u); t.freqIn = (t.freqIn || []).filter(x => x !== u);
    await this.kv.put("user:" + u, me); await this.kv.put("user:" + t.u, t); return { status: "removed" };
  }
  async friendsList(u) {
    const me = await this.kv.get("user:" + u); if (!me) throw new Error("signed out");
    const card = async (x, withRec) => { const o = await this.kv.get("user:" + x); if (!o) return null; const c = { u: o.u, name: o.name, av: o.av || 0, r: o.rating ?? START_RATING, rn: o.rn || 0 }; if (withRec) { const sr = await this.series(u, o.u); c.w = sr ? sr[u] || 0 : 0; c.l = sr ? sr[o.u] || 0 : 0; } return c; };
    const map = async (arr, rec) => (await Promise.all((arr || []).map(x => card(x, rec)))).filter(Boolean);
    return { friends: await map(me.friends, true), incoming: await map(me.freqIn), outgoing: await map(me.freqOut) };
  }
  /* ---------- friend leaderboards: named boards with a join code; Rally best, each Daily, and a Daily season total */
  fbMid(u, dev) { if (u) return "u:" + u; if (/^[a-z0-9]{8,32}$/.test(dev || "")) return "d:" + dev; throw new Error("Sign in or reload the page"); }
  fbIni(ini) { const x = String(ini || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3); if (!x) throw new Error("Pick your initials (1 to 3 letters)"); return x; }
  async fbCreate(name, ini, u, dev) {
    name = String(name || "").trim().replace(/\s+/g, " ").slice(0, 28); if (name.length < 2) throw new Error("Give your board a name");
    const mid = this.fbMid(u, dev), I = this.fbIni(ini), A = "BCDFGHJKLMNPQRSTVWXZ23456789";
    let code; for (let i = 0; i < 20; i++) { code = Array.from({ length: 5 }, () => A[Math.floor(Math.random() * A.length)]).join(""); if (!(await this.kv.get("fb:" + code))) break; }
    await this.kv.put("fb:" + code, { code, name, owner: mid, created: Date.now(), members: { [mid]: { ini: I, u: u || null, joined: Date.now() } } });
    if (u) await this.fbUserList(u, code, true);
    return { code, name };
  }
  async fbJoin(code, ini, u, dev) {
    code = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); const b = await this.kv.get("fb:" + code); if (!b) throw new Error("No board with that code");
    const mid = this.fbMid(u, dev); if (Object.keys(b.members).length >= 100 && !b.members[mid]) throw new Error("That board is full");
    b.members[mid] = { ini: this.fbIni(ini), u: u || null, joined: (b.members[mid] && b.members[mid].joined) || Date.now() };
    await this.kv.put("fb:" + code, b); if (u) await this.fbUserList(u, code, true);
    return { code, name: b.name };
  }
  async fbLeave(code, u, dev) {
    const b = await this.kv.get("fb:" + code); const mid = this.fbMid(u, dev);
    if (b && b.members[mid]) { delete b.members[mid]; await this.kv.put("fb:" + code, b); }
    if (u) await this.fbUserList(u, code, false); return { ok: true };
  }
  async fbUserList(u, code, add) {
    const usr = await this.kv.get("user:" + u); if (!usr) return;
    usr.boards = (usr.boards || []).filter(c => c !== code); if (add) usr.boards.unshift(code); usr.boards = usr.boards.slice(0, 20);
    await this.kv.put("user:" + u, usr);
  }
  async fbPost(codes, lv, score, u, dev) {
    const mid = this.fbMid(u, dev); score = Math.floor(+score);
    const dm = /^(daily|links)-(\d{1,5})$/.exec(lv || ""), low = /^links-/.test(lv || "");
    if (!(lv === "rally" || dm) || !Number.isFinite(score) || score < 0 || score > 10000) throw new Error("bad score");
    const out = [];
    for (const code of [...new Set((codes || []).map(c => String(c).toUpperCase()))].slice(0, 20)) {
      const b = await this.kv.get("fb:" + code); if (!b || !b.members[mid]) continue;
      const k = "fbs:" + code + ":" + lv + ":" + mid, cur = await this.kv.get(k);
      if (!cur || (low ? score < cur.score : score > cur.score)) await this.kv.put(k, { score, at: Date.now() });
      const rows = await this.fbRows(code, lv, b);
      out.push({ code, name: b.name, rank: rows.findIndex(r => r.mid === mid) + 1, of: rows.length, best: cur ? (low ? Math.min(score, cur.score) : Math.max(score, cur.score)) : score });
    }
    return { posted: out };
  }
  async fbRows(code, lv, b) {
    b = b || await this.kv.get("fb:" + code); if (!b) return [];
    const who = async mid => { const m = b.members[mid] || {}; let name = null, av = 0, uu = null; if (m.u) { const x = await this.kv.get("user:" + m.u); if (x) { name = x.name; av = x.av || 0; uu = x.u; } } return { ini: m.ini || "???", name, av, u: uu }; };
    const rows = [];
    if (lv === "season") {
      const tot = {};
      for (const [k, v] of await this.kv.list({ prefix: "fbs:" + code + ":daily-" })) { const mid = k.split(":").slice(3).join(":"); const t = tot[mid] || (tot[mid] = { score: 0, days: 0 }); t.score += v.score; t.days++; }
      for (const [mid, t] of Object.entries(tot)) if (b.members[mid]) rows.push(Object.assign({ mid, score: t.score, days: t.days }, await who(mid)));
    } else {
      for (const [k, v] of await this.kv.list({ prefix: "fbs:" + code + ":" + lv + ":" })) { const mid = k.slice(("fbs:" + code + ":" + lv + ":").length); if (b.members[mid]) rows.push(Object.assign({ mid, score: v.score, at: v.at }, await who(mid))); }
    }
    const low = /^links-/.test(lv || "");
    rows.sort((x, y) => (low ? x.score - y.score : y.score - x.score) || (x.at || 0) - (y.at || 0));
    return rows;
  }
  async fbView(code, lv, u, dev) {
    code = String(code || "").toUpperCase(); const b = await this.kv.get("fb:" + code); if (!b) return null;
    let mid = null; try { mid = this.fbMid(u, dev); } catch (e) {}
    const rows = (await this.fbRows(code, lv, b)).slice(0, 50).map(r => ({ ini: r.ini, name: r.name, av: r.av, u: r.u, score: r.score, days: r.days, me: r.mid === mid }));
    return { code, name: b.name, members: Object.keys(b.members).length, joined: !!(mid && b.members[mid]), mine: mid ? b.members[mid] || null : null, rows };
  }
  async fbMine(u) { const usr = await this.kv.get("user:" + u); const out = []; for (const c of (usr && usr.boards) || []) { const b = await this.kv.get("fb:" + c); if (b) out.push({ code: c, name: b.name, ini: (b.members["u:" + u] || {}).ini || "" }); } return out; }
  /* ---------- pictures: IMDb headshots and posters, then Wikimedia; cached for two weeks (misses for a day) */
  async photo(id, name) {
    const key = "ph:" + id, hit = await this.kv.get(key);
    if (hit && (hit.src || Date.now() - hit.at < 864e5)) return hit.src ? hit : null;
    let res = null;
    const fromImdb = async q => {
      const r = await fetch("https://v3.sg.media-imdb.com/suggestion/" + encodeURIComponent(q[0].toLowerCase()) + "/" + encodeURIComponent(q.toLowerCase()) + ".json", { headers: { "user-agent": "Mozilla/5.0 (Marquee movie game)", accept: "application/json" } });
      if (!r.ok) return null; const j = await r.json();
      const d = (j.d || []).find(x => x.id === id && x.i && x.i.imageUrl); if (!d) return null;
      const src = d.i.imageUrl.replace(/\._V1_.*\.(jpg|png)$/i, "._V1_QL80_UX480_.$1");
      return { src, page: "https://www.imdb.com/" + (id.startsWith("tt") ? "title/" : "name/") + id + "/mediaindex/", credit: "IMDb" };
    };
    try { res = await fromImdb(id); } catch (e) {}
    if (!res && name) try { res = await fromImdb(name.replace(/[^\p{L}\p{N} ]/gu, "").slice(0, 60)); } catch (e) {}
    if (!res) try {
      const q = `SELECT ?img WHERE { ?p wdt:P345 "${id}" . ?p wdt:P18 ?img } LIMIT 1`;
      const r = await fetch("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q), { headers: { accept: "application/sparql-results+json", "user-agent": "Marquee movie game (themoviegame.uk)" } });
      const b = r.ok && (await r.json()).results.bindings[0];
      if (b && b.img) { const src = b.img.value.replace(/^http:/, "https:"), file = decodeURIComponent(src.split("/").pop()); res = { src: src + "?width=480", page: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(file.replace(/ /g, "_")), credit: "Wikimedia Commons" }; }
    } catch (e) {}
    await this.kv.put(key, res ? Object.assign({ at: Date.now() }, res) : { at: Date.now() });
    return res;
  }
  /* ---------- nudges: ping the player who's up, once per 8 hours per turn */
  async nudge(gid, seat, ep, u) {
    const g = await this.kv.get("game:" + gid); const s = g && g.state;
    if (!s || s.st === "over") throw new Error("Game is over");
    if (seat == null || seat === s.tn) throw new Error("It's your turn");
    if (!((u && g.users && g.users[seat] === u) || (ep && g.seats && g.seats[seat] === ep))) throw new Error("Only a player can nudge");
    const now = Date.now(), wait = 8 * 3600e3;
    if (g.nudge && g.nudge.v === g.v && now - g.nudge.at < wait) return { ok: false, nudge: g.nudge, next: g.nudge.at + wait };
    const who = s.p[seat] || "Your friend", targets = new Set();
    if (g.seats && g.seats[s.tn]) targets.add(g.seats[s.tn]);
    for (const e of await this.userEps(g.users && g.users[s.tn])) targets.add(e);
    let pushed = 0;
    for (const t of targets) pushed += await this.notify(t, { title: `${who} nudged you`, body: `It's your move in Marquee vs ${who}.` }, "/#g-" + gid);
    if (pushed) { g.nudge = { v: g.v, at: now, by: seat }; await this.kv.put("game:" + gid, g); }
    return { ok: true, pushed, nudge: g.nudge && g.nudge.v === g.v ? g.nudge : null, next: pushed ? now + wait : 0 };
  }
  async handoffPut(key, hash) { await this.kv.put(key, { hash, at: Date.now() }); return { ok: true }; }
  async handoffTake(key) { const h = await this.kv.get(key); if (!h) return {}; await this.kv.delete(key); return Date.now() - h.at < 600000 ? { hash: h.hash } : {}; }
  async avatar(u) { return await this.kv.get("av:" + String(u || "").toLowerCase()); }
  async addGameToUser(u, gid) {
    const user = await this.kv.get("user:" + u); if (!user) return;
    user.games = [gid].concat((user.games || []).filter(x => x !== gid)).slice(0, 100);
    await this.kv.put("user:" + u, user);
  }
  async userEps(u) { const x = u && await this.kv.get("user:" + u); return x ? (x.eps || []) : []; }
  async hasSub(ep) { return !!(ep && await this.kv.get("sub:" + await sha(ep))); }
  async seatReach(g) {   // seat -> true when that seat's phone or account has a live alert subscription
    const out = {}, n = (g.state && g.state.p || []).length;
    for (let i = 0; i < n; i++) {
      let ok = await this.hasSub((g.seats || {})[i]);
      if (!ok) for (const e of await this.userEps((g.users || {})[i])) if (await this.hasSub(e)) { ok = true; break; }
      out[i] = ok;
    }
    return out;
  }
  async seatUsers(g) {
    const out = {};
    for (const [seat, u] of Object.entries(g.users || {})) { const x = await this.kv.get("user:" + u); out[seat] = { u, name: x ? x.name : u, r: x ? x.rating ?? START_RATING : null, rn: x ? x.rn || 0 : 0, av: x ? x.av || 0 : 0 }; }
    return out;
  }

  /* ---------- group games over text: a lobby people join by link, then a normal turn-based game */
  async groupJoin(gid, name, ep, u) {
    const g = await this.kv.get("game:" + gid); const s = g && g.state;
    if (!s) throw new Error("No such game");
    g.users = g.users || {}; g.seats = g.seats || {};
    let seat = u ? Object.keys(g.users).find(k => g.users[k] === u) : undefined;
    if (seat == null && ep) seat = Object.keys(g.seats).find(k => g.seats[k] === ep);
    if (seat != null) { if (ep && !g.seats[seat]) { g.seats[seat] = ep; await this.kv.put("game:" + gid, g); } return { seat: +seat, state: s, v: g.v, users: await this.seatUsers(g), reach: await this.seatReach(g) }; }
    if (!s.lobby) throw new Error("This game already started");
    if (s.p.length >= (s.max || 6)) throw new Error("This game is full");
    let nm = String(name || "").trim().slice(0, 16) || "Player " + (s.p.length + 1);
    if (u) { const usr = await this.kv.get("user:" + u); if (usr) nm = usr.name; }
    let base = nm, k = 2; while (s.p.includes(nm)) nm = (base.slice(0, 13) + " " + k++);
    s.p.push(nm); seat = s.p.length - 1;
    if (u) g.users[seat] = u; if (ep) g.seats[seat] = ep;
    g.v = (g.v || 0) + 1; g.at = Date.now(); await this.kv.put("game:" + gid, g);
    if (u) await this.addGameToUser(u, gid);
    const host = new Set([g.seats[0]].concat(await this.userEps(g.users[0])));
    for (const t of host) if (t && t !== ep) await this.notify(t, { title: `${nm} joined your group game`, body: `${s.p.length} of ${s.max || 6} seats filled. Start whenever you're ready.` }, "/#g-" + gid);
    return { seat, state: s, v: g.v, users: await this.seatUsers(g), reach: await this.seatReach(g) };
  }
  async groupInvite(gid, u, names) {
    if (!u) throw new Error("Sign in to invite friends");
    const g = await this.kv.get("game:" + gid); const s = g && g.state;
    if (!s || !s.lobby) throw new Error("This game already started");
    const me = await this.kv.get("user:" + u); const fr = new Set((me && me.friends) || []); let sent = 0;
    g.invited = g.invited || [];
    for (const raw of (names || []).slice(0, 6)) {
      const f = String(raw).toLowerCase(); if (!fr.has(f) || Object.values(g.users || {}).includes(f)) continue;
      await this.addGameToUser(f, gid); if (!g.invited.includes(f)) g.invited.push(f);
      for (const e of await this.userEps(f)) sent += await this.notify(e, { title: `${me.name} invited you to a group game`, body: "Tap to grab a seat. Up to 6 players, play whenever you get a sec." }, "/#g-" + gid);
    }
    await this.kv.put("game:" + gid, g);
    return { ok: true, pushed: sent, invited: g.invited };
  }

  /* ---------- 1v1 text games */
  async gameGet(gid) {
    const g = await this.kv.get("game:" + gid); if (!g) return null;
    const users = await this.seatUsers(g);
    return { state: g.state, v: g.v, mv: g.mv || g.at || null, users, reach: await this.seatReach(g), invited: g.invited || [], rated: g.rated || null, nudge: g.nudge && g.nudge.v === g.v ? g.nudge : null, series: g.state && g.state.p.length === 2 && g.users ? await this.series(g.users[0], g.users[1]) : null };
  }
  async gameSave(gid, state, baseV, seat, ep, notice, from, u, invite, also) {
    const cur = await this.kv.get("game:" + gid);
    if (cur && baseV !== cur.v) return { conflict: true, game: cur };
    let seats = {};
    if (!cur && from && GID_RE.test(from)) { const old = await this.kv.get("game:" + from); if (old && old.seats) seats = Object.assign({}, old.seats); }
    let users = {};
    if (!cur && from && GID_RE.test(from)) { const old = await this.kv.get("game:" + from); if (old && old.users) users = Object.assign({}, old.users); }
    const g = cur || { v: 0, seats, users, created: Date.now() };
    g.users = g.users || {};
    const wasOver = cur && cur.state && cur.state.st === "over", wasLobby = !!(cur && cur.state && cur.state.lobby);
    if (cur && cur.state && cur.state.lobby && seat !== 0) return { conflict: true, game: cur };   // only the host changes or starts a lobby
    const tk = x => x ? [x.rd, (x.ch || []).length, x.tn, x.st, !!x.lobby].join(":") : "";
    if (!cur || tk(cur.state) !== tk(state)) g.mv = Date.now();   // time of the last real move (a vote to skip doesn't reset the clock)
    g.state = state; g.v = (g.v || 0) + 1; g.at = Date.now();
    if (ep && seat != null) g.seats[seat] = ep;
    if (u && seat != null && !g.users[seat] && !Object.values(g.users).includes(u)) g.users[seat] = u;
    if (invite && u && seat != null && state.p.length === 2 && !g.users[1 - seat]) {
      const meU = await this.kv.get("user:" + u), inv = String(invite).toLowerCase();
      if (meU && (meU.friends || []).includes(inv) && inv !== u) g.users[1 - seat] = inv;
    }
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
      g.rated = await this.rateDuo(W, L);
    }
    // group games (3+): rate everyone with an account, by who lasted longest
    if (!wasOver && !g.recorded && state.st === "over" && state.p.length > 2 && state.win != null) {
      const accts = state.p.map((_, i) => g.users[i] || null);
      for (const [i, who] of accts.entries()) { if (!who) continue; const usr = await this.kv.get("user:" + who); if (!usr) continue; usr.played = (usr.played || 0) + 1; usr.won = (usr.won || 0) + (i === state.win ? 1 : 0); await this.kv.put("user:" + who, usr); }
      g.recorded = true;
      g.rated = await this.rateSeats(state, accts, "party");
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
    // extra alerts for other seats (a vote to skip tells everyone still in it), each seat at most once
    const told = new Set(targets);
    for (const x of (Array.isArray(also) ? also : []).slice(0, 4)) {
      if (!x || !x.notice || !Array.isArray(x.seats)) continue;
      const nt = { title: String(x.notice.title || "Marquee").slice(0, 80), body: String(x.notice.body || "").slice(0, 200) };
      for (const st_ of x.seats.slice(0, 8)) { if (+st_ === seat) continue; const eps = new Set([g.seats[st_]].concat(await this.userEps(g.users[st_])));
        for (const e of eps) if (e && !mine.has(e) && !told.has(e)) { told.add(e); pushed += await this.notify(e, nt, "/#g-" + gid); } }
    }
    // everyone else in the game gets a quiet heads-up that a move happened (the player who's up gets the buzz above)
    if (state.st !== "over" && !state.lobby && !wasLobby && cur) {
      const watch = new Set();
      for (const k of new Set(Object.keys(g.seats).concat(Object.keys(g.users)))) {
        if (+k === seat || String(state.tn) === k) continue;
        const ux = g.users[k] && await this.kv.get("user:" + g.users[k]);
        if (ux && ux.watch === false) continue;   // this player only wants alerts on their own move
        if (g.seats[k]) watch.add(g.seats[k]); for (const e of (ux && ux.eps) || []) watch.add(e);
      }
      const t0 = notice && notice.title ? String(notice.title) : `${state.p[seat] || "Someone"} moved`;
      for (const t of watch) if (t && !mine.has(t) && !targets.has(t) && !told.has(t) && !(await this.kv.get("pq:" + await sha(t))))
        await this.notify(t, { title: t0, body: `${state.p[state.tn] || "Next player"} is up.` }, "/#g-" + gid, true);
    }
    if (wasLobby && !state.lobby) {   // the host started it: tell everyone else it's on
      const all = new Set(); for (const k of new Set(Object.keys(g.seats).concat(Object.keys(g.users)))) { if (+k === seat || String(state.tn) === k) continue; if (g.seats[k]) all.add(g.seats[k]); for (const e of await this.userEps(g.users[k])) all.add(e); }
      for (const t of all) if (t && !mine.has(t) && !targets.has(t)) await this.notify(t, { title: `${state.p[0]} started the group game`, body: `${state.p.length} players. You'll get a ping when it's your move.` }, "/#g-" + gid);
    }
    return { v: g.v, mv: g.mv || g.at || null, pushed, reach: await this.seatReach(g), users: await this.seatUsers(g), rated: g.rated || null, series: state.p.length === 2 ? await this.series(g.users[0], g.users[1]) : null };
  }
  async gameSeat(gid, seat, ep, u) {
    const g = await this.kv.get("game:" + gid); if (!g) return { ok: false };
    g.seats = g.seats || {}; g.users = g.users || {};
    if (ep) g.seats[seat] = ep;
    if (u && !g.users[seat] && !Object.values(g.users).includes(u)) g.users[seat] = u;
    await this.kv.put("game:" + gid, g);
    if (u && g.users[seat] === u) await this.addGameToUser(u, gid);
    return { ok: true, users: await this.seatUsers(g), reach: await this.seatReach(g) };
  }

  /* ---------- group chat: the last 150 messages per game, readable by anyone with the game link */
  async chatGet(gid, after, v) {
    const c = (await this.kv.get("chat:" + gid)) || { n: 0, m: [] };
    const out = { n: c.n, v: c.v || 0, m: c.m.filter(x => x.i > (after || 0)) };
    if ((c.v || 0) !== v) out.rx = Object.fromEntries(c.m.filter(x => x.r && Object.keys(x.r).length).map(x => [x.i, x.r]));   // reactions changed: send them all
    return out;
  }
  // reactions: each seat can put each emoji on a message once; tapping again takes it off
  async chatReact(gid, i, seat, e) {
    const EMO = ["👍", "😂", "🔥", "💀", "🐐", "🤡", "😤", "👀"];
    if (!EMO.includes(e) || !Number.isInteger(seat) || seat < 0 || seat > 7) throw new Error("bad reaction");
    const c = await this.kv.get("chat:" + gid), m = c && c.m.find(x => x.i === i); if (!m) throw new Error("No such message");
    m.r = m.r || {}; const who = m.r[e] || [];
    m.r[e] = who.includes(seat) ? who.filter(x => x !== seat) : who.concat(seat); if (!m.r[e].length) delete m.r[e];
    c.v = (c.v || 0) + 1; await this.kv.put("chat:" + gid, c);
    return { v: c.v, i, r: m.r };
  }
  async chatPost(gid, seat, text, ep, u) {
    const g = await this.kv.get("game:" + gid); if (!g || !g.state) throw new Error("No such game");
    const name = g.state.p[seat]; if (seat == null || !Number.isInteger(seat) || name == null) throw new Error("Only a player can chat");
    text = String(text || "").replace(/\s+/g, " ").trim().slice(0, 240); if (!text) throw new Error("Empty message");
    const c = (await this.kv.get("chat:" + gid)) || { n: 0, m: [] };
    c.n++; c.m = c.m.concat({ i: c.n, s: seat, nm: String(name).slice(0, 24), t: text, at: Date.now() }).slice(-150);
    await this.kv.put("chat:" + gid, c);
    return { n: c.n, m: c.m.slice(-1) };
  }
  // alert mode: every move (watch) or only your own move. Kept per phone, and on the account when signed in.
  async pushPrefs(ep, watch, u) {
    if (ep) { const k = "pq:" + await sha(ep); if (watch) await this.kv.delete(k); else await this.kv.put(k, 1); }
    if (u) { const usr = await this.kv.get("user:" + u); if (usr) { usr.watch = !!watch; await this.kv.put("user:" + u, usr); } }
    return { ok: true, watch: !!watch };
  }
  async pushPrefsGet(ep, u) {
    if (u) { const usr = await this.kv.get("user:" + u); if (usr && usr.watch != null) return { watch: usr.watch }; }
    return { watch: !(ep && await this.kv.get("pq:" + await sha(ep))) };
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
    const had = !!(await this.kv.get("sub:" + await sha(sub.endpoint)));
    await this.kv.put("sub:" + await sha(sub.endpoint), sub);
    if (u) { const usr = await this.kv.get("user:" + u); if (usr) { usr.eps = [sub.endpoint].concat((usr.eps || []).filter(e => e !== sub.endpoint)).slice(0, 8); await this.kv.put("user:" + u, usr); } }
    return { ok: true, had };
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
  async pushTest(ep) {
    const pushed = await this.notify(ep, { title: "Marquee alerts are on", body: "This is what you'll get when it's your move. Tap it to jump into the game." }, "/");
    return { pushed, status: this.lastPush || null };
  }
  async notify(ep, notice, url, silent) {
    const h = await sha(ep), sub = await this.kv.get("sub:" + h); if (!sub) { this.lastPush = { status: 0, why: "not registered" }; return 0; }
    const gid = (/#g-([a-z0-9]+)/.exec(url || "") || [])[1] || null;
    const msg = { title: String(notice.title || "Marquee").slice(0, 80), body: String(notice.body || "").slice(0, 240), url, gid, at: Date.now(), silent: !!silent };
    let box = await this.kv.get("inbox:" + h); if (!box || !box.q) box = { q: [], last: null };
    box.q = box.q.filter(m => m.gid !== gid || !gid).concat(msg).slice(-6);
    await this.kv.put("inbox:" + h, box);
    const v = await this.vapid(), aud = new URL(sub.endpoint).origin;
    const head = b64uText(JSON.stringify({ typ: "JWT", alg: "ES256" }));
    const claims = b64uText(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:marquee-alerts@example.com" }));
    const key = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + claims));
    try {
      const r = await fetch(sub.endpoint, { method: "POST", headers: { TTL: "86400", Urgency: silent ? "normal" : "high", Authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.pub}`, "Content-Length": "0" } });
      if (r.status === 404 || r.status === 410) { await this.kv.delete("sub:" + h); this.lastPush = { status: r.status, why: "expired" }; return 0; }
      this.lastPush = { status: r.status, why: r.ok ? "" : (await r.text().catch(() => "")).slice(0, 120) };
      return r.ok ? 1 : 0;
    } catch (e) { this.lastPush = { status: 0, why: String(e && e.message || e).slice(0, 120) }; return 0; }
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
    // The session token comes from the app (Authorization header) or, as a backup Safari can't wipe, an HttpOnly cookie.
    const hdr = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || null;
    const ck = ((req.headers.get("cookie") || "").match(/(?:^|;\s*)mq_s=([A-Za-z0-9_-]{20,64})/) || [])[1] || null;
    try {
      let token = hdr, me = hdr ? await st.session(hdr) : null;
      if (!me && ck) { me = await st.session(ck); if (me) token = ck; }
      const cookieFor = t => `mq_s=${t}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
      const withCookie = (resp, t) => { const r = new Response(resp.body, resp); r.headers.append("set-cookie", t ? cookieFor(t) : "mq_s=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"); return r; };
      if (p === "/api/auth/signup" && req.method === "POST") { const b = await body(req); const r = await st.signup(String(b.name || "").trim(), b.pw); return withCookie(json(r), r.token); }
      if (p === "/api/auth/login" && req.method === "POST") { const b = await body(req); const r = await st.login(String(b.name || "").trim(), b.pw); return withCookie(json(r), r.token); }
      if (p === "/api/auth/logout" && req.method === "POST") { if (hdr) await st.logout(hdr); if (ck) await st.logout(ck); return withCookie(json({ ok: true }), null); }
      if (p === "/api/me") { if (!me) return bad("signed out", 401); return withCookie(json(await st.me(me)), token); }
      if (p === "/api/me/hide" && req.method === "POST") { if (!me) return bad("signed out", 401); const b = await body(req); if (!GID_RE.test(String(b.gid || ""))) return bad("bad game"); return json(await st.hideGame(me, b.gid, !!b.hide)); }
      if (p === "/api/games") { const ids = String(url.searchParams.get("ids") || "").split(",").filter(Boolean); return json({ games: await st.gameRows(ids) }); }
      if (p === "/api/rate/bot" && req.method === "POST") { if (!me) return bad("signed out", 401); const b = await body(req); return json(await st.rateBot(me, String(b.lv || ""), String(b.rid || ""), !!b.won)); }
      if (p === "/api/rate/group" && req.method === "POST") { if (!me) return bad("signed out", 401); const b = await body(req); return json(await st.rateGroup(String(b.room || ""), me)); }
      if (p === "/api/room/claim" && req.method === "POST") { if (!me) return bad("signed out", 401); const b = await body(req); return json(await st.claimRoom(String(b.room || ""), String(b.uid || ""), me)); }
      if (p.startsWith("/api/friends")) {
        if (!me) return bad("signed out", 401);
        if (req.method === "GET") return json(await st.friendsList(me));
        const b = await body(req);
        if (p === "/api/friends/request") return json(await st.friendRequest(me, b.name));
        if (p === "/api/friends/respond") return json(await st.friendRespond(me, b.name, !!b.accept));
        if (p === "/api/friends/remove") return json(await st.friendRemove(me, b.name));
        return bad("not found", 404);
      }
      if (p.startsWith("/api/fb/")) {
        const dev = url.searchParams.get("dev") || null;
        if (req.method === "POST") {
          const b = await body(req), d = b.dev || dev;
          if (p === "/api/fb/create") return json(await st.fbCreate(b.name, b.ini, me, d));
          if (p === "/api/fb/join") return json(await st.fbJoin(b.code, b.ini, me, d));
          if (p === "/api/fb/leave") return json(await st.fbLeave(String(b.code || "").toUpperCase(), me, d));
          if (p === "/api/fb/post") return json(await st.fbPost(b.codes, String(b.lv || ""), b.score, me, d));
          return bad("not found", 404);
        }
        if (p === "/api/fb/mine") return json(me ? await st.fbMine(me) : []);
        const fm = /^\/api\/fb\/([A-Z0-9]{5})$/.exec(p);
        if (fm) { const lv = url.searchParams.get("lv") || "rally"; if (!/^(rally|season|(daily|links)-\d{1,5})$/.test(lv)) return bad("bad board"); const r = await st.fbView(fm[1], lv, me, dev); return r ? json(r) : bad("No board with that code", 404); }
        return bad("not found", 404);
      }
      if (p === "/api/top") return json(await st.top(Math.min(100, +url.searchParams.get("n") || 25), me, url.searchParams.get("friends") === "1"));
      const um = /^\/api\/user\/([A-Za-z0-9_]{3,16})$/.exec(p);
      if (um) { const r = await st.profile(um[1], me); return r ? json(r) : bad("not found", 404); }
      if (p === "/api/me/avatar" && req.method === "POST") { if (!me) return bad("signed out", 401); const b = await body(req); return json(await st.setAvatar(me, b.data ?? null)); }
      const am = /^\/api\/avatar\/([a-z0-9_]{3,16})$/.exec(p);
      if (am) {
        const a = await st.avatar(am[1]); if (!a) return new Response("", { status: 404 });
        return new Response(Uint8Array.from(atob(a.b64), c => c.charCodeAt(0)), { headers: { "content-type": a.type, "cache-control": "public, max-age=31536000, immutable" } });
      }
      if (p === "/api/vapid") return json({ key: (await st.vapid()).pub });
      if (p === "/api/push/register" && req.method === "POST") { const b = await body(req); const r = await st.register(b.sub, me); if (typeof b.watch === "boolean" && b.sub && b.sub.endpoint) await st.pushPrefs(b.sub.endpoint, b.watch, null); return json(r); }
      if (p === "/api/push/prefs") {
        const b = req.method === "POST" ? await body(req) : { ep: url.searchParams.get("ep") };
        const ep = typeof b.ep === "string" && /^https:\/\//.test(b.ep) ? b.ep : null; if (!ep && !me) return bad("bad endpoint");
        return json(req.method === "POST" ? await st.pushPrefs(ep, !!b.watch, me) : await st.pushPrefsGet(ep, me));
      }
      if (p === "/api/push/test" && req.method === "POST") { const b = await body(req); if (typeof b.ep !== "string" || !/^https:\/\//.test(b.ep)) return bad("bad endpoint"); return json(await st.pushTest(b.ep)); }
      // Safari -> Home Screen app handoff: iPhone links always open in Safari, so Safari parks the game here and the
      // app (same phone: same network address and iOS version) picks it up when it opens. Expires after 10 minutes.
      if (p === "/api/handoff") {
        const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "local";
        const dev = ((req.headers.get("user-agent") || "").match(/\((?:iPhone|iPad|iPod)[^)]*\)/) || ["other"])[0];
        const key = "ho:" + await sha(ip + "|" + dev);
        if (req.method === "POST") { const b = await body(req); if (!/^#(g-|2-|m1-|fb-)[A-Za-z0-9-]{2,400}$/.test(b.hash || "")) return bad("bad link"); return json(await st.handoffPut(key, b.hash)); }
        return json(await st.handoffTake(key));
      }
      if (p === "/api/inbox") { const ep = url.searchParams.get("ep") || ""; return json(await st.inbox(ep) || {}); }

      if (p === "/api/doc" && req.method === "POST") {
        const b = await body(req); if (!ROOM_RE.test(b.path || "")) return bad("bad path");
        if (b.op === "get") return json(await st.docGet(b.path));
        if (b.op === "set") return json(await st.docSet(b.path, b.data));
        if (b.op === "update") return json(await st.docUpdate(b.path, b.data));
        if (b.op === "lock") return json(await st.lock(b.path, String(b.holder || ""), b.ttlMs));
        return bad("bad op");
      }
      if (p === "/api/scores" && req.method === "GET") {   // read-only view of one leaderboard
        const lv = (url.searchParams.get("lv") || "").slice(0, 40); if (!lv) return bad("lv required");
        const r = await st.colQuery("scores", ["lv", lv], ["score", lv.startsWith("links-") ? "asc" : "desc"], 50);
        return json({ lv, rows: r.docs.map(d => ({ ini: d.data.ini, score: d.data.score, at: d.data.at })) });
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
      const ph = /^\/api\/photo\/(nm\d{7,9})$/.exec(p);   // actors only: movie posters would give away the cast
      if (ph) { const r = await st.photo(ph[1], (url.searchParams.get("name") || "").slice(0, 80)); return new Response(JSON.stringify(r || {}), { headers: { "content-type": "application/json", "cache-control": r ? "public, max-age=86400" : "public, max-age=3600" } }); }
      const nm = /^\/api\/game\/([a-z0-9]+)\/nudge$/.exec(p);
      if (nm && req.method === "POST") { if (!GID_RE.test(nm[1])) return bad("bad game id"); const b = await body(req); return json(await st.nudge(nm[1], b.seat == null ? null : +b.seat, b.ep || null, me)); }
      const gc = /^\/api\/game\/([a-z0-9]+)\/chat$/.exec(p);
      if (gc) {
        if (!GID_RE.test(gc[1])) return bad("bad game id");
        if (req.method === "GET") return json(await st.chatGet(gc[1], +url.searchParams.get("after") || 0, +url.searchParams.get("v") || 0));
        const b = await body(req);
        if (b.react) return json(await st.chatReact(gc[1], +b.i, b.seat == null ? null : +b.seat, String(b.react)));
        return json(await st.chatPost(gc[1], b.seat == null ? null : +b.seat, b.text, typeof b.ep === "string" ? b.ep : null, me));
      }
      const gj = /^\/api\/game\/([a-z0-9]+)\/(join|invite)$/.exec(p);
      if (gj && req.method === "POST") {
        if (!GID_RE.test(gj[1])) return bad("bad game id"); const b = await body(req);
        return json(gj[2] === "join" ? await st.groupJoin(gj[1], b.name, b.ep || null, me) : await st.groupInvite(gj[1], me, b.to));
      }
      const gm = /^\/api\/game\/([a-z0-9]+)(\/seat)?$/.exec(p);
      if (gm) {
        const gid = gm[1]; if (!GID_RE.test(gid)) return bad("bad game id");
        if (req.method === "GET") { const g = await st.gameGet(gid); return g ? json(g) : bad("not found", 404); }
        const b = await body(req);
        if (gm[2]) return json(await st.gameSeat(gid, +b.seat, b.ep || null, me));
        if (!b.state || !Array.isArray(b.state.p) || !Array.isArray(b.state.ch)) return bad("bad state");
        const r = await st.gameSave(gid, b.state, b.baseV ?? 0, b.seat == null ? null : +b.seat, b.ep || null, b.notice, b.from || null, me, b.invite || null, b.also || null);
        return r.conflict ? json({ conflict: true, state: r.game.state, v: r.game.v }, 409) : json(r);
      }
      return bad("not found", 404);
    } catch (e) { const m = e.message || "error"; return bad(m, /taken|Usernames|Passwords|Wrong username|Too many|too big|bad bot|bad claim|signed out|Game is over|your turn|Only a player|board|initials|Sign in or reload|bad score|No player|That's you|No such game|Empty message|bad reaction|No such message|Only a player can chat|already started|is full|invite friends/.test(m) ? 400 : 500); }
  }
};

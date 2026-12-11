/* Marquee engine: data index, rules, bot, link encoding. Pure, no DOM. */
(function (root) {
  "use strict";
  const LETTERS = "CUT";
  // same order as pipeline/franchises.py
  const GENRES = ["Drama", "Comedy", "Thriller", "Romance", "Crime", "Action", "Horror", "Adventure", "Mystery", "Fantasy", "Sci-Fi",
    "Family", "Biography", "War", "History", "Documentary", "Music", "Animation", "Musical", "Western", "Sport", "Film-Noir"];
  const TAGS = ["Stoner Comedy", "Raunchy Comedy", "Teen Comedy", "Buddy Comedy", "Slapstick", "Parody", "Dark Comedy", "Quirky Comedy",
    "Romantic Comedy", "Feel-Good Romance", "Teen Romance", "Coming-of-Age", "Superhero", "Marvel", "DC", "Space Sci-Fi",
    "Slasher Horror", "Supernatural Horror", "Psychological Horror", "Zombie Horror", "Film Noir", "Classical Western",
    "Spaghetti Western", "Martial Arts", "Kung Fu", "Anime", "Heist", "Gangster", "Holiday", "Epic", "Car Action"];
  const MAX_LETTERS = LETTERS.length;
  const MAX_STRIKES = 3;

  /* ------------------------------------------------------------ data */
  // Apostrophes, periods and hyphens are dropped, so "J.R. Smith" is "jr smith" and "Jae'Sean" is "jaesean".
  // With split = true they become spaces instead ("j r smith"); names are indexed both ways so either spelling finds them.
  function norm(s, split) {
    s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ");
    if (!split) s = s.replace(/['\u2018\u2019`.\-\u2010-\u2013]+/g, "");
    s = s.replace(/[^a-z0-9 ]+/g, " ").trim().replace(/^(the|a|an) /, "");
    return s.replace(/\s+/g, " ").trim();
  }

  function buildDB(movies, actors) {
    const nM = movies.length, nA = actors.length;
    const mFr = new Int32Array(nM), mG = new Uint32Array(nM), mT = new Uint32Array(nM), mFl = new Uint8Array(nM);
    const mId = new Array(nM), mTitle = new Array(nM), mYear = new Int16Array(nM),
      mVotes = new Int32Array(nM), mRating = new Float32Array(nM), mAkas = new Array(nM);
    const castStart = new Int32Array(nM + 1);
    let total = 0;
    const castLists = new Array(nM);
    for (let i = 0; i < nM; i++) {
      const r = movies[i];
      mId[i] = r[0]; mTitle[i] = r[1]; mYear[i] = r[2] || 0; mVotes[i] = r[3]; mRating[i] = r[4] || 0;
      mAkas[i] = r[5] || [];
      mFr[i] = r[7] || 0; mG[i] = r[8] || 0; mT[i] = r[9] || 0; mFl[i] = r[10] || 0;
      const c = r[6].split(",");
      castLists[i] = c; castStart[i] = total; total += c.length;
    }
    castStart[nM] = total;
    const cast = new Int32Array(total);
    const filmCount = new Int32Array(nA);
    for (let i = 0, k = 0; i < nM; i++) {
      for (const x of castLists[i]) { const a = parseInt(x, 36); cast[k++] = a; filmCount[a]++; }
    }
    const filmStart = new Int32Array(nA + 1);
    for (let a = 0; a < nA; a++) filmStart[a + 1] = filmStart[a] + filmCount[a];
    const films = new Int32Array(total), filmPos = new Int16Array(total), fill = filmStart.slice(0, nA);
    const aPop = new Float64Array(nA);
    for (let m = 0; m < nM; m++) {
      for (let k = castStart[m]; k < castStart[m + 1]; k++) {
        const a = cast[k], at = fill[a]++;
        films[at] = m; filmPos[at] = k - castStart[m];
        const pos = k - castStart[m];
        aPop[a] += mVotes[m] / (1 + pos * 0.35);
      }
    }
    const aId = new Array(nA), aName = new Array(nA);
    for (let a = 0; a < nA; a++) { aId[a] = actors[a][0]; aName[a] = actors[a][1]; }
    const mById = new Map(), aById = new Map();
    for (let i = 0; i < nM; i++) mById.set(mId[i], i);
    for (let a = 0; a < nA; a++) aById.set(aId[a], a);

    let mNorm = null, aNorm = null;
    function ensureSearch() {
      if (mNorm) return;
      mNorm = new Array(nM); aNorm = new Array(nA);
      const both = t => { const a = norm(t), b = norm(t, true); return a === b ? a : a + " | " + b; };
      for (let i = 0; i < nM; i++) mNorm[i] = " " + [mTitle[i], ...mAkas[i]].map(both).join(" | ") + " ";
      for (let a = 0; a < nA; a++) aNorm[a] = " " + both(aName[a]) + " ";
    }

    const db = {
      nM, nA, mId, mTitle, mYear, mVotes, mRating, mAkas, aId, aName, aPop, mById, aById, mFr, mG, mT, mFl,
      hasGenre(m, g) { const b = GENRES.indexOf(g); return b >= 0 && (mG[m] >>> b & 1) === 1; },
      hasTag(m, t) { const b = TAGS.indexOf(t); return b >= 0 && (mT[m] >>> b & 1) === 1; },
      foreign(m) { return (mFl[m] & 1) === 1; },
      castOf(m) { return cast.subarray(castStart[m], castStart[m + 1]); },
      filmsOf(a) { return films.subarray(filmStart[a], filmStart[a + 1]); },
      posIn(a, j) { return filmPos[filmStart[a] + j]; },
      inMovie(a, m) { const c = db.castOf(m); for (let i = 0; i < c.length; i++) if (c[i] === a) return i; return -1; },
      knownFor(a) {
        const f = db.filmsOf(a); let best = -1, bv = -1;
        for (let j = 0; j < f.length; j++) { const v = mVotes[f[j]] / (1 + db.posIn(a, j)); if (v > bv) { bv = v; best = f[j]; } }
        return best;
      },
      imdbUrl(kind, idx) {
        const id = kind === "m" ? mId[idx] : aId[idx];
        const n = String(parseInt(id, 36)).padStart(7, "0");
        return "https://www.imdb.com/" + (kind === "m" ? "title/tt" : "name/nm") + n + "/";
      },
      label(kind, idx) { return kind === "m" ? mTitle[idx] + (mYear[idx] ? " (" + mYear[idx] + ")" : "") : aName[idx]; },
      // Same-name actors get IMDb-style (I), (II) tags, most popular first. Nobody else gets a subtitle,
      // so the suggestion list never hints at a movie.
      dupTag(a) {
        if (!dupTags) {
          dupTags = new Map(); const byName = new Map();
          for (let i = 0; i < nA; i++) { const k = aName[i]; if (byName.has(k)) byName.get(k).push(i); else byName.set(k, [i]); }
          for (const ids of byName.values()) if (ids.length > 1) {
            ids.sort((x, y) => aPop[y] - aPop[x]);
            ids.forEach((id, r) => dupTags.set(id, "(" + ROMAN[Math.min(r, ROMAN.length - 1)] + ")"));
          }
        }
        return dupTags.get(a) || "";
      },
      search(kind, q, n) {
        n = n || 8;
        ensureSearch();
        const qn = norm(q); if (qn.length < 2) return [];
        const exact = exactSearch(kind, qn);
        if (exact.length >= n) return exact.slice(0, n);
        const seen = new Set(exact), out = exact.slice();
        for (const i of fuzzySearch(kind, qn)) { if (!seen.has(i)) { seen.add(i); out.push(i); } if (out.length >= n) break; }
        return out;
      },
    };

    const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
    let dupTags = null;
    const popOf = (kind, i) => kind === "m" ? Math.log10(mVotes[i] + 10) : Math.log10(aPop[i] + 10);

    function exactSearch(kind, qn) {
      const toks = qn.split(" ").map(t => " " + t);
      const pool = kind === "m" ? mNorm : aNorm, N = pool.length, hits = [];
      for (let i = 0; i < N; i++) {
        const s = pool[i]; let ok = true;
        for (let t = 0; t < toks.length; t++) if (s.indexOf(toks[t]) < 0) { ok = false; break; }
        if (!ok) continue;
        let score = popOf(kind, i);
        const head = s.slice(1, s.indexOf(" | ") > 0 ? s.indexOf(" | ") : s.length - 1);
        if (head === qn) score += 4; else if (head.startsWith(qn)) score += 2;
        else if (s.indexOf(" | " + qn) >= 0) score += 1.5;
        hits.push([score, i]);
      }
      hits.sort((x, y) => y[0] - x[0]);
      return hits.slice(0, 50).map(h => h[1]);
    }

    /* Typo-tolerant search: every query word must be within a small edit distance of some word in the
       name (swapped letters count as one edit). The last word may be unfinished, so it is matched against
       the start of words too. Built over unique words, so it stays fast on a phone. */
    const tokIndex = { m: null, a: null };
    function buildTokIndex(kind) {
      const map = new Map(), pool = kind === "m" ? mNorm : aNorm;
      for (let i = 0; i < pool.length; i++) {
        const words = new Set(pool[i].replace(/\|/g, " ").split(" ").filter(w => w.length > 1));
        for (const w of words) { let l = map.get(w); if (!l) map.set(w, l = []); l.push(i); }
      }
      const words = [...map.keys()];
      return { words, lists: words.map(w => map.get(w)) };
    }
    const allow = len => len <= 3 ? 0 : len <= 6 ? 1 : 2;
    function fuzzySearch(kind, qn) {
      const idx = tokIndex[kind] || (tokIndex[kind] = buildTokIndex(kind));
      const toks = qn.split(" ").filter(Boolean);
      if (!toks.length || toks.every(t => allow(t.length) === 0) && toks.length < 2) return [];
      let cand = null; // item -> total edit cost
      for (let ti = 0; ti < toks.length; ti++) {
        const t = toks[ti], k = allow(t.length), last = ti === toks.length - 1, best = new Map();
        for (let w = 0; w < idx.words.length; w++) {
          const word = idx.words[w];
          let d = Math.abs(word.length - t.length) <= k ? osa(t, word, k) : k + 1;
          if (d > k && last && word.length > t.length) d = word.startsWith(t) ? 0 : t.length >= 4 ? osa(t, word.slice(0, t.length), k) : k + 1;
          if (d > k) continue;
          for (const i of idx.lists[w]) { const prev = best.get(i); if (prev == null || d < prev) best.set(i, d); }
        }
        if (cand == null) cand = best;
        else { const next = new Map(); for (const [i, d] of best) if (cand.has(i)) next.set(i, cand.get(i) + d); cand = next; }
        if (!cand.size) return [];
      }
      return [...cand].map(([i, d]) => [popOf(kind, i) - d * 1.2, i]).sort((x, y) => y[0] - x[0]).slice(0, 30).map(h => h[1]);
    }
    // Optimal-string-alignment distance with an early exit once it must exceed max.
    function osa(a, b, max) {
      const la = a.length, lb = b.length;
      if (Math.abs(la - lb) > max) return max + 1;
      let p2 = null, p1 = new Array(lb + 1), cur;
      for (let j = 0; j <= lb; j++) p1[j] = j;
      for (let i = 1; i <= la; i++) {
        cur = new Array(lb + 1); cur[0] = i; let rowMin = i;
        for (let j = 1; j <= lb; j++) {
          const c = a[i - 1] === b[j - 1] ? 0 : 1;
          let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + c);
          if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
          cur[j] = v; if (v < rowMin) rowMin = v;
        }
        if (rowMin > max) return max + 1;
        p2 = p1; p1 = cur;
      }
      return p1[lb];
    }
    return db;
  }

  /* ------------------------------------------------------------ rules
     state: {
       v, p:[names], l:[letters], tn:turn idx, st:'play'|'chal'|'over',
       ch:['a<id>'|'m<id>'...], cb:[player idx per item], op:opener, rd:round,
       cg:{by,on}|null, sk:strikes this turn, lr:last round|null, hs:[{w,l,why,n}], win:idx|null,
       bot:{i,lv}|null, tm:seconds|0
     } */
  function newGame(names, opts) {
    opts = opts || {};
    const op = opts.opener != null ? opts.opener : 0;
    const g = { v: 1, p: names.slice(), l: names.map(() => 0), tn: op, st: "play", ch: [], cb: [], op, rd: 1,
      cg: null, sk: 0, lr: null, hs: [], win: null, mv: names.map(() => 0), fu: {}, rally: !!opts.rally, stumps: 0, ru: [], bot: opts.bot || null, tm: opts.timer || 0,
      sm: ["a", "m", "r"].includes(opts.start) ? opts.start : "a" };
    if (opts.zen) g.zen = 1;
    if (opts.lives && opts.lives !== MAX_LETTERS) g.lv = Math.max(1, Math.min(5, opts.lives | 0));
    g.rid = Math.random().toString(36).slice(2, 10).padEnd(8, "0");   // game id for ratings
    g.k0 = rollK0(g);
    return g;
  }
  // What a fresh chain opens with: an actor, a movie, or a coin flip each round.
  function rollK0(s) { return s.sm === "r" ? (Math.random() < 0.5 ? "a" : "m") : (s.sm === "m" ? "m" : "a"); }
  const clone = s => JSON.parse(JSON.stringify(s));
  // Lives per player: 3 by default (C-U-T); 1v1 games can pick 1 to 5, each with its own word.
  const LIFE_WORDS = { 1: "X", 2: "NO", 3: "CUT", 4: "FLOP", 5: "BOOED" };
  const lives = s => (s && s.lv) || MAX_LETTERS;
  const lifeWord = s => LIFE_WORDS[lives(s)] || LETTERS;
  const alive = (s, i) => s.l[i] < lives(s);
  function nextAlive(s, i) {
    for (let k = 1; k <= s.p.length; k++) { const j = (i + k) % s.p.length; if (alive(s, j)) return j; }
    return i;
  }
  function itemIdx(db, it) { return it[0] === "m" ? db.mById.get(it.slice(1)) : db.aById.get(it.slice(1)); }
  function needKind(s) { return s.ch.length === 0 ? (s.k0 === "m" ? "m" : "a") : (s.ch[s.ch.length - 1][0] === "a" ? "m" : "a"); }

  /** All legal next items (indices) for the current chain. */
  function options(db, s) {
    if (s.ch.length === 0) return null; // any actor opens
    const last = s.ch[s.ch.length - 1], li = itemIdx(db, last), used = new Set(s.ru ? s.ch.concat(s.ru) : s.ch), fu = s.fu || {};
    const out = [];
    if (last[0] === "a") { for (const m of db.filmsOf(li)) if (!used.has("m" + db.mId[m]) && !(db.mFr[m] && fu[db.mFr[m]])) out.push(m); }
    else { for (const a of db.castOf(li)) if (!used.has("a" + db.aId[a])) out.push(a); }
    return out;
  }
  // movies: most-voted first; actors: options() already yields them in the film's billing order
  function rankOptions(db, kind, list) {
    return kind === "m" ? list.slice().sort((x, y) => db.mVotes[y] - db.mVotes[x]) : list.slice();
  }

  function check(db, s, idx) {
    const kind = needKind(s);
    if (s.st === "over") return { ok: false, why: "Game over" };
    const key = kind + (kind === "m" ? db.mId[idx] : db.aId[idx]);
    if (s.ch.includes(key)) return { ok: false, why: "Already played this round" };
    if (s.ru && s.ru.includes(key)) return { ok: false, why: "Already played this rally" };
    // group games open each round with a name people know (the sports game sets db.wkRank: a fame-rank cutoff, all-time greats always ok)
    if (s.wk && !s.ch.length && kind === "a" && db.wkRank && !(idx < 300 || (idx < db.wkRank && (!db.aLast || db.aLast[idx] >= 1975))))
      return { ok: false, why: db.aName[idx] + " is too deep a cut to open with. Start the round with a better-known player." };
    if (kind === "m" && db.mFr[idx] && s.fu && s.fu[db.mFr[idx]]) {
      const prev = s.fu[db.mFr[idx]], pi = itemIdx(db, prev);
      return { ok: false, franchise: true, why: prev === key
        ? db.mTitle[idx] + " was already played this game (one movie per franchise)"
        : "Same franchise as " + (pi != null ? db.mTitle[pi] : "a movie") + ", already played this game. One movie per franchise." };
    }
    if (s.ch.length === 0) return { ok: true, key };
    const last = s.ch[s.ch.length - 1], li = itemIdx(db, last);
    const ok = kind === "m" ? db.inMovie(li, idx) >= 0 : db.inMovie(idx, li) >= 0;
    if (!ok) return { ok: false, why: kind === "m"
      ? db.aName[li] + " isn't in the IMDb cast of " + db.mTitle[idx]
      : db.aName[idx] + " isn't in the IMDb cast of " + db.mTitle[li] };
    return { ok: true, key };
  }

  function endRound(db, s, loser, why, extra) {
    if (s.zen) {
      // Zen: nobody takes a letter; the round is noted and the next chain begins
      const n = s.ch.length;
      s.hs.push({ l: loser, why, n, ch: s.ch.slice(), cb: s.cb.slice() });   // the whole round, for the game log
      s.lr = Object.assign({ loser, why, ch: s.ch.slice(), cb: s.cb.slice(), rd: s.rd, fu: Object.assign({}, s.fu || {}) }, extra || {});
      s.ch = []; s.cb = []; s.cg = null; s.sk = 0; s.fu = {}; s.rd++; s.st = "play"; s.k0 = rollK0(s); s.op = loser; s.tn = loser;
      return s;
    }
    const n = s.ch.length;
    const lr = Object.assign({ loser, why, ch: s.ch.slice(), cb: s.cb.slice(), rd: s.rd, fu: Object.assign({}, s.fu || {}), ru: s.ru ? s.ru.slice() : undefined }, extra || {});
    if (s.rally) {
      // Rally: you have one life. If the bot is stumped, the rally carries on with a fresh chain you open.
      s.hs.push({ l: loser, why, n, ch: s.ch.slice(), cb: s.cb.slice() });   // the whole round, for the game log
      s.lr = lr; s.ch = []; s.cb = []; s.cg = null; s.sk = 0;
      if (loser === 0) { s.st = "over"; s.win = 1; return s; }
      s.ru = (s.ru || []).concat(lr.ch);      // nothing repeats for the whole rally
      s.stumps = (s.stumps || 0) + 1; s.rd++; s.st = "play"; s.op = 0; s.tn = 0; s.k0 = rollK0(s);
      return s;
    }
    s.l[loser]++;
    s.hs.push({ l: loser, why, n, ch: s.ch.slice(), cb: s.cb.slice() });   // the whole round, for the game log
    const left = s.p.map((_, i) => i).filter(i => alive(s, i));
    s.lr = lr; s.ch = []; s.cb = []; s.cg = null; s.sk = 0;
    if (left.length <= 1) { s.st = "over"; s.win = left[0] ?? null; return s; }
    s.rd++; s.st = "play";
    s.op = alive(s, loser) ? loser : nextAlive(s, loser);
    s.tn = s.op; s.k0 = flipK0(s, lr, s.op);
    return s;
  }
  // Each new round swaps jobs: whoever named teams last round names players this round, and the other way round.
  // The opener's kind is set so the opener does the opposite of last round (with an even number of players that flips everyone).
  // "Random" start mode stays random.
  function flipK0(s, lr, op) {
    if (s.sm === "r" || !lr || !lr.ch || !lr.ch.length) return rollK0(s);
    const i = lr.cb.indexOf(op);
    let was;
    if (i >= 0) was = lr.ch[i][0];
    else {   // the opener never got a turn last round: work it out from the seat order
      let seat = lr.cb[0], steps = 0, guard = 0;
      while (seat !== op && guard++ < 64) { seat = (seat + 1) % s.p.length; if (alive(s, seat) || seat === op) steps++; }
      was = steps % 2 === 0 ? lr.ch[0][0] : (lr.ch[0][0] === "a" ? "m" : "a");
    }
    return was === "a" ? "m" : "a";
  }

  function useFranchise(db, s, key) {
    if (key[0] !== "m") return;
    const m = itemIdx(db, key); if (m == null || !db.mFr[m]) return;
    if (!s.fu) s.fu = {};
    s.fu[db.mFr[m]] = key;
  }
  // valid links each player has named this game (the bot-mode score)
  function countMove(s) { if (!Array.isArray(s.mv)) s.mv = s.p.map(() => 0); s.mv[s.tn] = (s.mv[s.tn] || 0) + 1; }

  /** Current player names an item. Returns {state, ok, why}. */
  function play(db, s0, idx) {
    const s = clone(s0), r = check(db, s, idx);
    if (!r.ok) return { state: s0, ok: false, why: r.why, franchise: !!r.franchise };
    if (s.st === "chal") {
      // challenged player proved they could continue: the challenger takes the letter
      s.ch.push(r.key); s.cb.push(s.tn); countMove(s); useFranchise(db, s, r.key);
      return { state: endRound(db, s, s.cg.by, "challenge-answered", { by: s.cg.by, on: s.cg.on }), ok: true };
    }
    let rar = null;
    if (s.wk) {   // group games keep each seat's turns and deep cuts (the two rarest tiers), for ratings and profiles
      const gx = s.gx = s.gx || {}, me = gx[s.tn] = gx[s.tn] || { t: 0, d: 0 };
      me.t++; if (s.ch.length && rarity(db, s, idx).tier >= TIERS.length - 2) me.d++;
    }
    if (s.daily && s.tn === 0) {
      rar = rarity(db, s, idx);
      if (s.daily.v === 2) {   // points for keeping the run going, plus a rarity bonus on top
        const bonus = TIERS[rar.tier].bonus; rar.turn = TURN_PTS; rar.bonus = bonus; rar.pts = TURN_PTS + bonus;
        s.dp.push({ k: r.key, t: rar.tier, p: rar.pts, b: TURN_PTS, r: bonus });
      } else s.dp.push({ k: r.key, t: rar.tier, p: rar.pts });
    }
    s.ch.push(r.key); s.cb.push(s.tn); s.sk = 0; countMove(s); useFranchise(db, s, r.key);
    if (s.daily && s.dp.length >= DAILY_TURNS) {
      s.lr = { loser: null, why: "wrap", ch: s.ch.slice(), cb: s.cb.slice(), rd: s.rd, fu: Object.assign({}, s.fu) };
      s.st = "over"; s.win = 0; if (s.daily.v === 2) s.fin = WRAP_PTS;
      return { state: s, ok: true, rarity: rar };
    }
    s.tn = nextAlive(s, s.tn);
    return { state: s, ok: true, rarity: rar };
  }

  /** A wrong guess. Third strike in a turn ends the round for that player. */
  function strike(db, s0) {
    const s = clone(s0); s.sk++;
    if (s.sk >= MAX_STRIKES) return endRound(db, s, s.tn, s.st === "chal" ? "challenge-failed" : "strikes",
      s.st === "chal" ? { by: s.cg.by, on: s.cg.on } : null);
    return s;
  }

  /** Current player challenges the player who named the last item. */
  function challenge(db, s0) {
    if (s0.st !== "play" || s0.ch.length === 0 || s0.rally || s0.sk > 0) return s0;   // no challenging once you have guessed this turn
    const s = clone(s0), target = s.cb[s.cb.length - 1];
    if (target === s.tn) return s0;
    s.cg = { by: s.tn, on: target }; s.st = "chal"; s.tn = target; s.sk = 0;
    return s;
  }

  /** Current player gives up (or a challenged player can't answer). */
  function concede(db, s0) {
    const s = clone(s0);
    if (s.st === "chal") return endRound(db, s, s.tn, "challenge-failed", { by: s.cg.by, on: s.cg.on });
    return endRound(db, s, s.tn, "gave-up");
  }
  function timeout(db, s0) {
    const s = clone(s0);
    return endRound(db, s, s.tn, "timeout", s.st === "chal" ? { by: s.cg.by, on: s.cg.on } : null);
  }

  /** What could have been played at the moment a round ended. */
  function missed(db, lr) {
    let ch = lr.ch;
    if (lr.why === "challenge-answered") return { kind: null, list: [] };
    const st = { ch, fu: lr.fu || {}, ru: lr.ru };
    if (!ch.length) return { kind: "a", list: [] };
    const kind = needKind(st);
    return { kind, list: rankOptions(db, kind, options(db, st)) };
  }

  /* ------------------------------------------------------------ rarity (Daily scoring)
     For the current prompt, every valid answer gets a "salience": how likely a typical player is to think of it.
       movie answers:  IMDb votes^0.9 x lead(actor, movie)
       actor answers:  career fame^0.6 x lead(actor, movie)
       opening a chain (any actor): career fame^1.8 (steeper: with 225k actors, people name the famous ones)
     career fame = sum of the actor's films' votes, discounted by credit position (bit parts count little).
     lead = 1 if credited top 4, one of the 2 biggest names in that cast, or one of the actor's 3 biggest films
            (when they're an established name and top 10 in the cast); 0.5 if credited top 8 or top 4 by fame; else 0.2.
     Answers are ranked by salience and each one owns a slice of the expected answers (its share). Your tier comes
     from where the middle of your slice falls in that ranking, so tiers are quantiles of what players would say:
     "Blockbuster" ~ the answers the first 35% of players give, "Lost Reel" ~ the rarest 1.5%. */
  const TIERS = [
    { name: "Blockbuster", pts: 10, bonus: 0, upTo: 0.35, sq: "⬜" },
    { name: "Crowd-Pleaser", pts: 20, bonus: 10, upTo: 0.60, sq: "🟨" },
    { name: "Sleeper Hit", pts: 35, bonus: 25, upTo: 0.80, sq: "🟩" },
    { name: "Cult Classic", pts: 55, bonus: 45, upTo: 0.93, sq: "🟦" },
    { name: "Deep Cut", pts: 80, bonus: 70, upTo: 0.985, sq: "🟪" },
    { name: "Lost Reel", pts: 100, bonus: 100, upTo: Infinity, sq: "🟥" },
  ];
  const rcache = new WeakMap();
  function rstate(db) {
    let r = rcache.get(db); if (r) return r;
    const fame = new Float64Array(db.nA);
    for (let m = 0; m < db.nM; m++) { const c = db.castOf(m); for (let i = 0; i < c.length; i++) fame[c[i]] += db.mVotes[m] / (1 + 0.35 * i); }
    r = { fame, sig: new Map(), open: null }; rcache.set(db, r); return r;
  }
  function starRank(db, R, a, m) { const c = db.castOf(m), f = R.fame[a]; let n = 0; for (let i = 0; i < c.length; i++) if (R.fame[c[i]] > f) n++; return n; }
  function signature(db, R, a) {
    let s = R.sig.get(a); if (s) return s;
    const f = [...db.filmsOf(a)].sort((x, y) => db.mVotes[y] - db.mVotes[x]);
    s = f.filter(m => db.mVotes[m] >= 150000).length >= 3 ? new Set(f.slice(0, 3)) : new Set();
    R.sig.set(a, s); return s;
  }
  function leadW(db, R, a, m) {
    const pos = db.inMovie(a, m), r = starRank(db, R, a, m);
    if (pos < 4 || r < 2 || (pos < 20 && r < 10 && signature(db, R, a).has(m))) return 1;
    return pos < 8 || r < 4 ? 0.5 : 0.2;
  }
  function salience(db, kind, x, ctx) {
    const R = rstate(db);
    if (ctx == null) return Math.pow(R.fame[x], 1.8);
    return kind === "m" ? Math.pow(db.mVotes[x], 0.9) * leadW(db, R, ctx, x) : Math.pow(R.fame[x], 0.6) * leadW(db, R, x, ctx);
  }
  /** Rarity of naming idx at the current prompt of state s. */
  function rarity(db, s, idx) {
    const kind = needKind(s), R = rstate(db);
    let V, ctx = null;
    if (s.ch.length) { ctx = itemIdx(db, s.ch[s.ch.length - 1]); V = options(db, s); if (!V.includes(idx)) V = V.concat([idx]); }
    else {
      if (!R.open) { const all = new Float64Array(db.nA); let t = 0; for (let a = 0; a < db.nA; a++) { all[a] = salience(db, "a", a, null); t += all[a]; } R.open = { all, t }; }
      const mine = R.open.all[idx]; let above = 0;
      for (let a = 0; a < db.nA; a++) if (R.open.all[a] > mine) above += R.open.all[a];
      return tierFor((above + mine / 2) / R.open.t, null);
    }
    const rows = V.map(x => [salience(db, kind, x, ctx), x]).sort((a, b) => b[0] - a[0]);
    const tot = rows.reduce((t, r) => t + r[0], 0) || 1, mine = salience(db, kind, idx, ctx);
    let above = 0; for (const [v] of rows) if (v > mine) above += v;
    return tierFor((above + mine / 2) / tot, { n: rows.length, rank: rows.findIndex(r => r[1] === idx) + 1, top: rows.slice(0, 3).map(r => r[1]), kind });
  }
  function tierFor(cum, extra) {
    const t = TIERS.findIndex(x => cum < x.upTo);
    return Object.assign({ tier: t, name: TIERS[t].name, pts: TIERS[t].pts, cum }, extra || {});
  }

  /* ------------------------------------------------------------ Daily
     Same seed for everyone each calendar day (the player's local date). The schedule is a frozen list in
     data/daily.json, so past days never change. Daily #1 = DAILY_START. */
  const DAILY_START = [2026, 10, 23];   // 23 Nov 2026 (months are 0-based)
  const DAILY_TURNS = 10;
  // From Daily #9: every answer that keeps the run going is worth TURN_PTS, the rarity tier adds a bonus on top,
  // and surviving all 10 turns adds WRAP_PTS. Earlier dailies keep their rarity-only scores.
  const SCORE_V2_FROM = 9, TURN_PTS = 30, WRAP_PTS = 50;
  const ERAS = [
    { name: "Silent Era", years: "1910s–20s", at: 0, color: "#8b6f4e" },
    { name: "The Talkies", years: "1927–30s", at: 60, color: "#6f6a64" },
    { name: "Golden Age", years: "1930s–40s", at: 120, color: "#c49a2c" },
    { name: "Technicolor", years: "1950s", at: 180, color: "#d0453c" },
    { name: "New Hollywood", years: "1960s–70s", at: 240, color: "#d9782b" },
    { name: "Blockbuster Era", years: "1980s", at: 300, color: "#e0397a" },
    { name: "Indie Boom", years: "1990s", at: 380, color: "#2f9c8a" },
    { name: "Franchise Era", years: "2000s–10s", at: 470, color: "#3a5bd9" },
    { name: "Streaming Age", years: "2020s", at: 580, color: "#7b3fe4" },
    { name: "Walk of Fame", years: "Legend", at: 720, color: "#e8b923" },
  ];
  function dailyNumber(date) {
    const d = date || new Date();
    const today = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.floor((today - Date.UTC(DAILY_START[0], DAILY_START[1], DAILY_START[2])) / 86400000) + 1;
  }
  function dailyDate(n) { return new Date(Date.UTC(DAILY_START[0], DAILY_START[1], DAILY_START[2]) + (n - 1) * 86400000); }
  function newDaily(db, n, seedKey, name) {
    const s = newGame([name || "You", "The Usher"], { bot: { i: 1, lv: "rally" }, timer: 30, rally: true });
    s.daily = { n, seed: seedKey, v: n >= SCORE_V2_FROM ? 2 : 1 }; s.dp = [];
    s.ch = [seedKey]; s.cb = [1]; s.tn = 0;
    useFranchise(db, s, seedKey);
    return s;
  }
  function eraFor(score) { let i = 0; for (let k = 0; k < ERAS.length; k++) if (score >= ERAS[k].at) i = k; return i; }
  const dailyScore = s => (s.dp || []).reduce((t, d) => t + d.p, 0) + (s.fin || 0);

  /* ------------------------------------------------------------ bot personas
     Each persona knows a slice of film history. A film is "known" by the first tier whose test matches it:
     the persona knows actors billed above `pos` in it, if the film has at least `votes` IMDb votes.
     recall: chance they think of a known answer in the moment. trap: how often they pick a move that
     leaves you few options. bluff: when stuck, chance they challenge instead of folding. err: chance a
     stuck persona blurts out a wrong answer instead. */
  const any = () => true;
  const PERSONAS = [
    { id: "tilly", name: "Toddler Tilly", rating: 250, tag: "Four years old. Has watched Frozen 300 times.",
      knows: "Giant animated and family movies, and only the main voices.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Animation") || d.hasGenre(m, "Family"), votes: 200000, pos: 3 },
        { when: any, votes: 1000000, pos: 2 }], recall: 0.75, trap: 0, bluff: 0.15, err: 0.45,
      lines: { hi: ["Hi!! Can we watch a movie after?"], play: ["I know that one!!", "That's my FAVORITE.", "Again! Again!"],
        stuck: ["Is that a scary one?", "I wasn't allowed to watch that."], chal: ["Nuh-uh! There's no more!"], win: ["I WON! Can I have a snack?"], lose: ["That's okay. You're good at movies."] } },
    { id: "gus", name: "Grandpa Gus", rating: 550, tag: "Falls asleep in every movie. Except Westerns.",
      knows: "Westerns and old war pictures. Everything else, only the biggest stars.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Western") || (d.hasGenre(m, "War") && d.mYear[m] < 1980), votes: 15000, pos: 6 },
        { when: any, votes: 600000, pos: 2 }], recall: 0.55, trap: 0.1, bluff: 0.3, err: 0.35,
      lines: { hi: ["Back in my day we had one theater and we liked it."], play: ["The Duke was in that one, wasn't he?", "Saw that at the drive-in.", "Heh. Good picture."],
        stuck: ["Zzz... huh? What was the question?", "Never heard of 'em."], chal: ["Now hold on, partner. Nobody else was in that."], win: ["Still got it."], lose: ["Well, I'll be. Good game, kiddo."] } },
    { id: "pete", name: "Popcorn Pete", rating: 400, tag: "Sees whatever's playing at the mall.",
      knows: "Only the biggest blockbusters, and only the stars on the poster.",
      tiers: [{ when: any, votes: 450000, pos: 3 }], recall: 0.8, trap: 0, bluff: 0.25, err: 0.35,
      lines: { hi: ["Hey! I've seen like... a lot of movies. Mostly the big ones."], play: ["Ooh, I know this one!", "Saw that in IMAX.", "Classic. I think."],
        stuck: ["Uhh... wait, don't tell me...", "That one wasn't at my theater."], chal: ["No way you know another one. Prove it!"], win: ["Popcorn's on me!"], lose: ["GG. I need to watch more movies."] } },
    { id: "diane", name: "Aunt Diane", rating: 700, tag: "Rom-coms, Hallmark energy, and anything with Tom Hanks.",
      knows: "Romance, family movies and feel-good comedies. The rest only if it was huge.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Romance") || d.hasGenre(m, "Family") || d.hasTag(m, "Romantic Comedy") || d.hasTag(m, "Feel-Good Romance"), votes: 40000, pos: 6 },
        { when: any, votes: 380000, pos: 3 }], recall: 0.57, trap: 0.22, bluff: 0.35, err: 0.25,
      lines: { hi: ["Oh honey, I LOVE this game."], play: ["Oh, that was a sweet one.", "I cried at that.", "Your uncle fell asleep during it."],
        stuck: ["Now that's not really my kind of movie...", "Is that the one with all the shooting?"], chal: ["Sweetie, I don't think there's another one."], win: ["Practice makes perfect, dear!"], lose: ["Well aren't you clever!"] } },
    { id: "blaze", name: "Blaze", rating: 900, tag: "Stoner movie guy. Has seen Pineapple Express 40 times.",
      knows: "Deep on stoner, raunchy, buddy and teen comedies. Cult sci-fi and animation. Big hits otherwise.",
      tiers: [{ when: (d, m) => ["Stoner Comedy", "Raunchy Comedy", "Buddy Comedy", "Teen Comedy", "Slapstick", "Parody"].some(t => d.hasTag(m, t)) || (d.hasGenre(m, "Comedy") && d.mYear[m] >= 1990), votes: 12000, pos: 10 },
        { when: (d, m) => d.hasGenre(m, "Sci-Fi") || d.hasGenre(m, "Animation"), votes: 120000, pos: 5 },
        { when: any, votes: 420000, pos: 3 }], recall: 0.47, trap: 0.11, bluff: 0.5, err: 0.2,
      lines: { hi: ["Duuude. Movie game. Let's gooo."], play: ["Oh man, that movie's a vibe.", "Rewatched that last night actually.", "Seth Rogen energy."],
        stuck: ["Whoa... my brain just buffered.", "Hold on, I'm thinking. I think."], chal: ["Bro. There's no way. Challenge."], win: ["Easy, man. Easy."], lose: ["Respect, dude. You're a legend."] } },
    { id: "greg", name: "Gamer Greg", rating: 1000, tag: "Only leaves his room for fantasy epics and anime.",
      knows: "Fantasy, anime, video game movies and space sci-fi. Big hits otherwise.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Fantasy") || d.hasTag(m, "Anime") || d.hasTag(m, "Space Sci-Fi") || (d.hasGenre(m, "Animation") && d.mYear[m] >= 1995), votes: 30000, pos: 8 },
        { when: any, votes: 400000, pos: 3 }], recall: 0.55, trap: 0.2, bluff: 0.45, err: 0.25,
      lines: { hi: ["GG in advance. Let's run it."], play: ["Lore accurate.", "Speedran that one.", "Main character energy."],
        stuck: ["Lag. That was lag.", "I never unlocked that one."], chal: ["Hacks. Challenge."], win: ["GG EZ."], lose: ["Okay that was a skill issue. Mine."] } },
    { id: "tyler", name: "Tyler", rating: 1100, tag: "13 years old. Has a ranked list of every Marvel movie.",
      knows: "Every superhero movie, ever. Modern action and sci-fi. Not much before he was born.",
      tiers: [{ when: (d, m) => d.hasTag(m, "Superhero") || d.hasTag(m, "Marvel") || d.hasTag(m, "DC"), votes: 5000, pos: 15 },
        { when: (d, m) => d.mYear[m] >= 2000 && (d.hasGenre(m, "Action") || d.hasGenre(m, "Sci-Fi") || d.hasGenre(m, "Adventure")), votes: 60000, pos: 8 },
        { when: any, votes: 350000, pos: 4 }], recall: 0.65, trap: 0.34, bluff: 0.55, err: 0.2,
      lines: { hi: ["Bet you can't beat me. I've seen Endgame 11 times."], play: ["Post-credits scene was insane.", "That's canon btw.", "Easy."],
        stuck: ["Is that like... an old movie?", "My mom won't let me watch that one."], chal: ["Challenge! You're bluffing."], win: ["Too easy. I'm literally 13."], lose: ["Rematch. Right now."] } },
    { id: "coach", name: "Coach Kowalski", rating: 1200, tag: "Gym teacher. Has a sports movie for every life lesson.",
      knows: "Every sports movie, plus war and big action. The rest only if it was huge.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Sport"), votes: 6000, pos: 12 },
        { when: (d, m) => d.hasGenre(m, "War") || d.hasGenre(m, "Action"), votes: 120000, pos: 6 },
        { when: any, votes: 320000, pos: 4 }], recall: 0.62, trap: 0.28, bluff: 0.5, err: 0.18,
      lines: { hi: ["Hustle up. Two laps, then we play."], play: ["Clear eyes. Full hearts.", "That's a locker room speech movie.", "Fundamentals."],
        stuck: ["Is that one of those artsy ones?", "Never made the team, that movie."], chal: ["I don't buy it. Challenge, son."], win: ["That's how you finish a game."], lose: ["You left it all on the field. Respect."] } },
    { id: "sam", name: "Scream Queen Sam", rating: 1300, tag: "Horror nerd. Rates movies by body count.",
      knows: "Horror of every era, down to the last victim. Thrillers too. Everything else, only the big ones.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Horror"), votes: 6000, pos: 12 },
        { when: (d, m) => d.hasGenre(m, "Thriller") || d.hasGenre(m, "Mystery"), votes: 50000, pos: 8 },
        { when: any, votes: 300000, pos: 4 }], recall: 0.58, trap: 0.24, bluff: 0.55, err: 0.15,
      lines: { hi: ["Do you like scary movies?"], play: ["Ooh, that ending.", "Third act was bloody perfect.", "Final girl energy."],
        stuck: ["Ugh, a movie with no jump scares?", "I only watch that with the lights off."], chal: ["I don't think you'll survive this one. Challenge."], win: ["You didn't survive the night."], lose: ["Okay... you're the final girl."] } },
    { id: "kenji", name: "Kung Fu Kenji", rating: 1400, tag: "Martial arts superfan. Owns every Shaw Brothers DVD.",
      knows: "Martial arts and action from every era, Hong Kong and beyond. Crime too.",
      tiers: [{ when: (d, m) => d.hasTag(m, "Martial Arts") || d.hasTag(m, "Kung Fu") || d.hasTag(m, "Car Action"), votes: 3000, pos: 12 },
        { when: (d, m) => d.hasGenre(m, "Action") || d.hasGenre(m, "Crime"), votes: 50000, pos: 8 },
        { when: any, votes: 260000, pos: 4 }], recall: 0.6, trap: 0.3, bluff: 0.55, err: 0.14,
      lines: { hi: ["Bow. Then we begin."], play: ["The fight choreography in that one...", "One take. No wires.", "Hiyah."],
        stuck: ["No fight scenes? Hm.", "That is not my style."], chal: ["Your move is weak. Challenge."], win: ["The student has much to learn."], lose: ["You have become the master."] } },
    { id: "harold", name: "Old Hollywood Harold", rating: 1500, tag: "Classics guy. Thinks movies peaked in 1959.",
      knows: "Golden-age Hollywood inside out. The 70s and 80s pretty well. Barely anything modern.",
      tiers: [{ when: (d, m) => d.mYear[m] && d.mYear[m] < 1970, votes: 1500, pos: 15 },
        { when: (d, m) => d.mYear[m] < 1990, votes: 15000, pos: 10 },
        { when: (d, m) => d.mYear[m] < 2005, votes: 100000, pos: 6 },
        { when: any, votes: 450000, pos: 3 }], recall: 0.86, trap: 0.74, bluff: 0.6, err: 0.1,
      lines: { hi: ["Ah, a parlor game. Splendid."], play: ["Now THAT was a picture.", "They don't make them like that anymore.", "Saw it at the Bijou in '58."],
        stuck: ["One of these new pictures, is it?", "I don't go in for the modern stuff."], chal: ["I say, I don't believe there's another. Challenge."], win: ["Here's looking at you, kid."], lose: ["Well played, young man."] } },
    { id: "nora", name: "Noir Nora", rating: 1600, tag: "Private eye. Talks like a 1940s voiceover.",
      knows: "Film noir, crime and mysteries going way back. Solid on the classics, shaky on modern hits.",
      tiers: [{ when: (d, m) => d.hasGenre(m, "Film-Noir") || d.hasTag(m, "Film Noir") || ((d.hasGenre(m, "Crime") || d.hasGenre(m, "Mystery")) && d.mYear[m] < 1980), votes: 1500, pos: 14 },
        { when: (d, m) => d.hasGenre(m, "Crime") || d.hasGenre(m, "Mystery") || d.hasGenre(m, "Thriller"), votes: 25000, pos: 9 },
        { when: any, votes: 220000, pos: 5 }], recall: 0.64, trap: 0.4, bluff: 0.6, err: 0.1,
      lines: { hi: ["The night was dark. The game was afoot."], play: ["She walked in like trouble.", "Every alibi has a crack.", "Case closed."],
        stuck: ["This one's colder than a dead lead.", "The trail goes cold, see?"], chal: ["Something smells fishy. Challenge."], win: ["Another case solved. Lights out."], lose: ["You got me, gumshoe."] } },
    { id: "brad", name: "Film Bro Brad", rating: 1700, tag: "Letterboxd power user. Will explain Tenet to you.",
      knows: "Anything critically acclaimed, crime, war and sci-fi especially. Deep cast knowledge.",
      tiers: [{ when: (d, m) => d.mRating[m] >= 7.3, votes: 35000, pos: 12 },
        { when: (d, m) => ["Crime", "Thriller", "War", "Sci-Fi"].some(g => d.hasGenre(m, g)), votes: 70000, pos: 10 },
        { when: any, votes: 180000, pos: 6 }], recall: 0.59, trap: 0.25, bluff: 0.6, err: 0.08,
      lines: { hi: ["Okay but have you seen the director's cut?"], play: ["Masterpiece. Honestly.", "The cinematography alone...", "Underrated, if anything."],
        stuck: ["That's not really... cinema.", "Haven't logged that one."], chal: ["Hmm. I'm calling it. Challenge."], win: ["Logging this W on Letterboxd."], lose: ["Okay. That was cinema."] } },
    { id: "gary", name: "Grindhouse Gary", rating: 1850, tag: "Runs a midnight movie club. Loves B-movies and bloodbaths.",
      knows: "Cult films, Westerns, heists, gangsters and horror deep cuts. Very good on everything else too.",
      tiers: [{ when: (d, m) => ["Spaghetti Western", "Classical Western", "Gangster", "Heist", "Slasher Horror", "Martial Arts", "Dark Comedy"].some(t => d.hasTag(m, t)) || d.hasGenre(m, "Horror"), votes: 2000, pos: 15 },
        { when: any, votes: 70000, pos: 9 }], recall: 0.57, trap: 0.3, bluff: 0.65, err: 0.07,
      lines: { hi: ["Grab a seat. The double feature's starting."], play: ["Saw it on a beat-up 35mm print.", "Pure grindhouse.", "Midnight classic."],
        stuck: ["Too clean for me.", "That one never played the drive-in."], chal: ["Ain't no way. Challenge."], win: ["That's a wrap, kid."], lose: ["Now THAT'S a twist ending."] } },
    { id: "claire", name: "Criterion Claire", rating: 2000, tag: "Cinephile. Owns the Criterion box sets.",
      knows: "Acclaimed and foreign films, deep cuts included. Solid on everything else.",
      tiers: [{ when: (d, m) => d.mRating[m] >= 7.0 || d.foreign(m), votes: 4000, pos: 15 },
        { when: any, votes: 50000, pos: 10 }], recall: 0.53, trap: 0.17, bluff: 0.65, err: 0.05,
      lines: { hi: ["Shall we? I'll try to keep it accessible."], play: ["Ah, a formative one for me.", "The restoration is gorgeous.", "Obviously."],
        stuck: ["Hm. That's a gap in my viewing, I'll admit.", "I've been meaning to get to that."], chal: ["I doubt there's another. Challenge."], win: ["Fin."], lose: ["Genuinely impressive."] } },
    { id: "fiona", name: "Festival Fiona", rating: 2200, tag: "Hits Cannes, Venice and Sundance every year.",
      knows: "Festival darlings, foreign films and indies, deep in the credits. Strong on the mainstream too.",
      tiers: [{ when: (d, m) => d.foreign(m) || d.mRating[m] >= 6.8, votes: 2500, pos: 15 },
        { when: any, votes: 30000, pos: 12 }], recall: 0.56, trap: 0.24, bluff: 0.65, err: 0.04,
      lines: { hi: ["I just flew in from the Lido. Let's play."], play: ["It premiered in competition.", "Twelve-minute ovation.", "A real festival film."],
        stuck: ["That didn't screen anywhere I go.", "Hm. A studio picture?"], chal: ["I don't think so. Challenge."], win: ["Golden Lion, please."], lose: ["Jury prize to you."] } },
    { id: "proj", name: "The Projectionist", rating: 2400, tag: "Final boss. Has threaded every reel since 1971.",
      knows: "Practically everything on IMDb, down to the 15th name in the credits.",
      tiers: [{ when: any, votes: 2000, pos: 15 }], recall: 0.58, trap: 0.25, bluff: 0.7, err: 0.02,
      lines: { hi: ["The lights are dimming. Take your seat."], play: ["Reel two.", "I ran that print for six weeks.", "Next."],
        stuck: ["...interesting.", "Even I have blind spots."], chal: ["I don't believe you can. Challenge."], win: ["The End."], lose: ["Roll the credits. You earned it."] } },
    { id: "critic", name: "The Critic", rating: 2600, tag: "Forty years of reviews. Never missed a press screening.",
      knows: "Everything on IMDb, and picks the moves that leave you the fewest answers.",
      tiers: [{ when: any, votes: 1000, pos: 15 }], recall: 0.62, trap: 0.5, bluff: 0.72, err: 0.015,
      lines: { hi: ["Two thumbs. Let's see if you earn them."], play: ["Three and a half stars.", "Overlong, but fine.", "Noted."],
        stuck: ["I must have missed that screening.", "Hm. Not reviewed."], chal: ["Unconvincing. Challenge."], win: ["Thumbs down for you."], lose: ["Four stars. Truly."] } },
    { id: "oracle", name: "The Oracle", rating: 2900, tag: "Sees every connection in Hollywood at once.",
      knows: "Every credit, every era, and almost never forgets one.",
      tiers: [{ when: any, votes: 1000, pos: 15 }], recall: 0.72, trap: 0.6, bluff: 0.78, err: 0.008,
      lines: { hi: ["I already know how this ends."], play: ["As foreseen.", "Six degrees? Try two.", "Inevitable."],
        stuck: ["The vision is... cloudy.", "This path was hidden from me."], chal: ["I see no answer. Challenge."], win: ["It was always going to end this way."], lose: ["I did not see that coming. Remarkable."] } },
  ];
  const RALLY = { id: "rally", name: "The Usher", rating: 1200, tag: "Your rally partner. Seen a bit of everything.",
    knows: "Nearly everything. Plays friendly at first, then gets tougher the longer you last.", hidden: true,
    tiers: [{ when: any, votes: 4000, pos: 15 }], recall: 0.88, trap: 0.1, bluff: 0, err: 0,
    lines: { hi: ["Let's see how long you can keep it going. Clock's running."], play: ["Back to you.", "Keep it rolling.", "Your serve.", "Still going!"],
      stuck: ["You got me. Start us a new one.", "Okay, I'm blanking. New chain, your pick."], chal: [""], win: ["That's the rally. Nice run."], lose: [""] } };
  /* How good each bot is, on one scale.
     Every actor-movie link has an OBSCURITY score: how buried it is. A star in a huge hit is about 0; a lead in a mid-size
     movie about 1; a supporting part in a cult film 2 to 4; the 12th name in a little-seen film 6 or more.
       obscurity = log10(1.2M / the movie's IMDb votes) + 0.3 x billing position (0 = top billed)
     Each bot has a DEPTH on the same scale: the obscurity at which it knows half of all links. Below its depth it knows
     almost everything, above it almost nothing, with a soft edge. Its specialties add to its depth for those films.
     Whether a bot knows a given link is fixed (seeded per bot), so it never "forgets" mid-game.
     Then, per turn: RECALL is how likely it is to come up with a link it knows (lower for links near its limit);
     TRAP is how often it plays the move that leaves you the fewest easy answers; SMART is how well it judges a
     challenge (smart bots only challenge when the chain really looks dead; others guess at BLUFF); ERR is how often a
     stuck bot blurts a wrong answer. Ratings follow from depth first, then the rest. */
  const anyG = (...g) => (d, m) => g.some(x => d.hasGenre(m, x));
  const anyT = (...t) => (d, m) => t.some(x => d.hasTag(m, x));
  const SKILL = {
    tilly:  { rating: 250, depth: 0.25, recall: 0.62, trap: 0, smart: 0, bluff: 0.1, err: 0.4, spec: [[anyG("Animation", "Family"), 1.17]] },
    pete:   { rating: 400, depth: 0.6, recall: 0.72, trap: 0, smart: 0.1, bluff: 0.2, err: 0.3, spec: [],
              knows: "Every big hit at the mall and the stars on the poster. Smaller movies, not so much." },
    gus:    { rating: 550, depth: 0.55, recall: 0.6, trap: 0.05, smart: 0.1, bluff: 0.25, err: 0.3, spec: [[anyG("Western"), 2.47], [(d, m) => d.hasGenre(m, "War") && d.mYear[m] < 1980, 1.4]] },
    diane:  { rating: 700, depth: 0.95, recall: 0.66, trap: 0.1, smart: 0.2, bluff: 0.3, err: 0.25, spec: [[(d, m) => d.hasGenre(m, "Romance") || d.hasGenre(m, "Family") || d.hasTag(m, "Romantic Comedy") || d.hasTag(m, "Feel-Good Romance"), 1.69]] },
    blaze:  { rating: 900, depth: 1.2, recall: 0.66, trap: 0.1, smart: 0.25, bluff: 0.4, err: 0.2, spec: [[anyT("Stoner Comedy", "Raunchy Comedy", "Buddy Comedy", "Teen Comedy", "Slapstick", "Parody"), 1.95], [anyG("Sci-Fi", "Animation"), 0.78]] },
    greg:   { rating: 1000, depth: 1.35, recall: 0.68, trap: 0.15, smart: 0.3, bluff: 0.4, err: 0.18, spec: [[(d, m) => d.hasGenre(m, "Fantasy") || d.hasTag(m, "Anime") || d.hasTag(m, "Space Sci-Fi"), 1.95], [anyG("Animation"), 0.91]] },
    tyler:  { rating: 1100, depth: 1.5, recall: 0.7, trap: 0.2, smart: 0.35, bluff: 0.45, err: 0.16, spec: [[anyT("Superhero", "Marvel", "DC"), 2.99], [(d, m) => d.mYear[m] >= 2000 && anyG("Action", "Sci-Fi", "Adventure")(d, m), 1.04], [(d, m) => d.mYear[m] < 1990, -0.5]] },
    coach:  { rating: 1200, depth: 1.65, recall: 0.7, trap: 0.25, smart: 0.4, bluff: 0.45, err: 0.14, spec: [[anyG("Sport"), 2.47], [anyG("War", "Action"), 0.78]] },
    sam:    { rating: 1400, depth: 1.8, recall: 0.72, trap: 0.3, smart: 0.45, bluff: 0.5, err: 0.12, spec: [[anyG("Horror"), 2.73], [anyG("Thriller", "Mystery"), 1.04]] },
    kenji:  { rating: 1300, depth: 1.9, recall: 0.72, trap: 0.32, smart: 0.5, bluff: 0.5, err: 0.1, spec: [[anyT("Martial Arts", "Kung Fu", "Car Action"), 2.4], [anyG("Action", "Crime"), 0.5]] },
    harold: { rating: 1500, depth: 2.45, recall: 0.8, trap: 0.55, smart: 0.55, bluff: 0.5, err: 0.08, spec: [[(d, m) => d.mYear[m] && d.mYear[m] < 1970, 3.0], [(d, m) => d.mYear[m] < 1990, 1.5], [(d, m) => d.mYear[m] >= 2005, -0.5]] },
    nora:   { rating: 1600, depth: 2.2, recall: 0.78, trap: 0.45, smart: 0.6, bluff: 0.5, err: 0.07, spec: [[(d, m) => d.hasGenre(m, "Film-Noir") || d.hasTag(m, "Film Noir") || ((d.hasGenre(m, "Crime") || d.hasGenre(m, "Mystery")) && d.mYear[m] < 1980), 2.6], [anyG("Crime", "Mystery", "Thriller"), 1.04]] },
    brad:   { rating: 1700, depth: 2.55, recall: 0.8, trap: 0.45, smart: 0.65, bluff: 0.55, err: 0.06, spec: [[(d, m) => d.mRating[m] >= 7.3, 1.0], [anyG("Crime", "Thriller", "War", "Sci-Fi"), 0.65]] },
    gary:   { rating: 1850, depth: 2.85, recall: 0.82, trap: 0.5, smart: 0.7, bluff: 0.55, err: 0.05, spec: [[(d, m) => anyT("Spaghetti Western", "Classical Western", "Gangster", "Heist", "Slasher Horror", "Martial Arts", "Dark Comedy")(d, m) || d.hasGenre(m, "Horror"), 1.69]] },
    fiona:  { rating: 2200, depth: 3.4, recall: 0.85, trap: 0.55, smart: 0.8, bluff: 0.6, err: 0.03, spec: [[(d, m) => d.foreign(m) || d.mRating[m] >= 7.0, 1.0]] },
    proj:   { rating: 2400, depth: 4.0, recall: 0.86, trap: 0.6, smart: 0.85, bluff: 0.6, err: 0.02, spec: [], tag: "Has threaded every reel since 1971." },
    critic: { rating: 2600, depth: 4.8, recall: 0.88, trap: 0.65, smart: 0.9, bluff: 0.6, err: 0.015, spec: [] },
    oracle: { rating: 2800, depth: 5.8, recall: 0.9, trap: 0.7, smart: 0.95, bluff: 0.6, err: 0.01, spec: [] },
    claire: { rating: 3000, depth: 7.5, recall: 0.95, trap: 0.8, smart: 1, bluff: 0.6, err: 0.005, spec: [[(d, m) => d.foreign(m) || d.mRating[m] >= 7.0, 0.5]],
              tag: "The best there is. Owns every Criterion box set and remembers every credit.", knows: "Everything, down to the last name in the cast of films you've never heard of. Plays to trap you." },
    rally:  { rating: 1200, depth: 3.6, recall: 0.88, trap: 0.1, smart: 0, bluff: 0, err: 0, spec: [] },
  };
  // ZEN_MARK Zen Garden partner: easy, never challenges, never traps, hands you the friendliest link it knows.
  const ZEN = { id: "zen", name: "Sensei Ren", rating: 600, tag: "Keeper of the garden.", knows: "The well-known ones. Plays gently.", hidden: true,
    tiers: [{ when: any, votes: 300000, pos: 4 }], depth: 0.95, recall: 0.72, trap: 0, smart: 0, bluff: 0, err: 0.08, spec: [],
    lines: { hi: ["Welcome to the garden. No clock here. Take all the time you need.", "Breathe in. Let a name come to you.", "Sit with me a while. We'll build something slow."],
      play: ["A gentle step. Your turn.", "Like water over stones.", "Mm. Peaceful.", "The path goes on.", "No rush at all.", "One stone, then the next."],
      stuck: ["The path ends here for me. Begin a new one.", "I can't see the next stone. A fresh chain, then.", "The mist is thick. You choose where we go."],
      rest: ["Every chain returns to stillness. Begin again.", "No letters in the garden. Just another round.", "Let it go. A new path opens."],
      undo: ["No mistakes in the garden. Only new paths.", "Let's rake that back over.", "Gently. Try again.", "The sand forgives."],
      chal: [""], win: ["A lovely game."], lose: ["A lovely game."] } };
  for (const p of PERSONAS.concat([RALLY])) Object.assign(p, SKILL[p.id] || {});
  const PERSONA = Object.fromEntries(PERSONAS.concat([RALLY, ZEN]).map(p => [p.id, p]));
  const LEGACY = { easy: "diane", medium: "tyler", hard: "brad" };
  const persona = id => PERSONA[id] || PERSONAS.find(p => p.id === id) || PERSONA[LEGACY[id]] || PERSONAS[2];
  let kcache = new WeakMap();
  const baseObs = db => db._obs || (db._obs = Float32Array.from({ length: db.nM }, (_, m) => Math.log10(1200000 / Math.max(db.mVotes[m], 1000))));
  const linkObs = (db, a, m, pos) => baseObs(db)[m] + 0.3 * (pos == null ? db.inMovie(a, m) : pos);
  function knowledge(db, p) {           // per movie: this bot's effective depth for that film (its depth plus any specialty bonus)
    let byP = kcache.get(db); if (!byP) kcache.set(db, byP = {});
    if (byP[p.id]) return byP[p.id];
    const K = new Float32Array(db.nM), spec = p.spec || [];
    for (let m = 0; m < db.nM; m++) { let bonus = 0; for (const [when, b] of spec) if (when(db, m)) { if (Math.abs(b) > Math.abs(bonus)) bonus = b; } K[m] = p.depth + bonus; }
    return (byP[p.id] = K);
  }
  let seedOf = id => { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  function roll(a, m, seed) { let h = (Math.imul(a + 1, 2654435761) ^ Math.imul(m + 7, 2246822519) ^ seed) >>> 0; h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
  const knowP = (D, o) => 1 / (1 + Math.exp((o - D) / 0.22));
  function botKnows(db, p, a, m, pos) {
    if (pos == null) pos = db.inMovie(a, m); if (pos < 0) return false;
    const D = knowledge(db, p)[m], o = linkObs(db, a, m, pos);
    return roll(a, m, p._seed || (p._seed = seedOf(p.id))) < knowP(D, o);
  }
  function botOptions(db, s, id) {
    const p = persona(id), opts = options(db, s); if (!opts) return null;
    const last = s.ch[s.ch.length - 1], li = itemIdx(db, last);
    return opts.filter(x => last[0] === "a" ? botKnows(db, p, li, x) : botKnows(db, p, x, li));
  }
  let openers = new WeakMap();
  function openerPool(db, p) {
    let byP = openers.get(db); if (!byP) openers.set(db, byP = {});
    if (byP[p.id]) return byP[p.id];
    const pool = [];
    for (let a = 0; a < Math.min(db.nA, 6000); a++) {
      const f = db.filmsOf(a); let n = 0;
      for (let j = 0; j < f.length && n < 4; j++) if (botKnows(db, p, a, f[j], db.posIn(a, j))) n++;
      if (n >= 4) pool.push(a);
    }
    pool.sort((x, y) => db.aPop[y] - db.aPop[x]);
    return (byP[p.id] = pool.slice(0, 60 + Math.round((p.rating || 1000) / 8)));
  }
  let openersM = new WeakMap();
  function openerPoolM(db, p) {
    let byP = openersM.get(db); if (!byP) openersM.set(db, byP = {});
    if (byP[p.id]) return byP[p.id];
    const pool = [];
    for (let m = 0; m < db.nM; m++) { const c = db.castOf(m); if (c.length < 4) continue; let n = 0; for (let j = 0; j < c.length && n < 4; j++) if (botKnows(db, p, c[j], m, j)) n++; if (n >= 4) pool.push(m); }
    pool.sort((x, y) => db.mVotes[y] - db.mVotes[x]);
    return (byP[p.id] = pool.slice(0, 60 + Math.round((p.rating || 1000) / 8)));
  }
  function wrongGuess(db, s, rnd) {
    const kind = needKind(s), last = s.ch[s.ch.length - 1], li = itemIdx(db, last);
    for (let t = 0; t < 40; t++) {
      if (kind === "m") { const m = Math.floor(rnd() * Math.min(db.nM, 400)); if (db.inMovie(li, m) < 0) return m; }
      else { const a = Math.floor(rnd() * Math.min(db.nA, 400)); if (db.inMovie(a, li) < 0) return a; }
    }
    return null;
  }
  function botTurn(db, s, id, rnd) {
    rnd = rnd || Math.random;
    const p = persona(id);
    if (s.ch.length === 0 && needKind(s) === "m") {
      const used = new Set((s.ru || []).concat(Object.values(s.fu || {}))), fu = s.fu || {};
      const pool = openerPoolM(db, p).filter(m => !used.has("m" + db.mId[m]) && !(db.mFr[m] && fu[db.mFr[m]]));
      return pool.length ? { act: "play", idx: pool[Math.floor(rnd() * pool.length)] } : { act: "concede" };
    }
    if (s.ch.length === 0) {
      const pool = openerPool(db, p).filter(a => !(s.ru && s.ru.includes("a" + db.aId[a])));
      return pool.length ? { act: "play", idx: pool[Math.floor(rnd() * pool.length)] } : { act: "concede" };
    }
    // In the Daily the Usher is a feeder: it knows everything and never misses, so how hard it gets is up to you.
    const known = s.daily ? (options(db, s) || []) : botOptions(db, s, id).filter(x => rnd() < recallChance(db, s, p, x));
    if (known.length) return { act: "play", idx: pick(db, s, p, known, rnd) };
    if (s.sk < MAX_STRIKES - 1 && rnd() < p.err) { const w = wrongGuess(db, s, rnd); if (w != null) return { act: "wrong", idx: w }; }
    if (s.st === "chal" || s.rally || s.sk > 0) return { act: "concede" };
    // Challenge or fold? A smart bot sizes up the prompt (a big star has lots of easy answers, a deep cut few);
    // a weak one just guesses.
    if (rnd() < (p.smart || 0)) {
      const last = s.ch[s.ch.length - 1], li = itemIdx(db, last), opts = options(db, s) || [];
      const easy = opts.filter(x => (last[0] === "a" ? linkObs(db, li, x) : linkObs(db, x, li)) < 1.8).length;
      return easy <= 1 && rnd() < 0.85 ? { act: "challenge" } : { act: "concede" };
    }
    return rnd() < p.bluff ? { act: "challenge" } : { act: "concede" };
  }
  // People remember big movies and top-billed stars first: obscure answers are much harder to come up with.
  function recallChance(db, s, p, x) {
    const last = s.ch[s.ch.length - 1], li = itemIdx(db, last);
    const m = last[0] === "a" ? x : li, a = last[0] === "a" ? li : x;
    const D = knowledge(db, p)[m], rel = Math.max(0, linkObs(db, a, m) - D + 1.2);   // links near the edge of what it knows are harder to come up with
    return Math.pow(p.recall, 1 + rel);
  }
  function pick(db, s, p, known, rnd) {
    const kind = needKind(s), ranked = rankOptions(db, kind, known);
    // how many well-known answers each candidate move leaves the next player
    const ease = () => ranked.slice(0, 20).map(x => {
      const key = kind + (kind === "m" ? db.mId[x] : db.aId[x]);
      const fu = Object.assign({}, s.fu || {}); if (kind === "m" && db.mFr[x]) fu[db.mFr[x]] = key;
      const nxt = options(db, { ch: s.ch.concat([key]), fu, ru: s.ru }) || [];
      const bar = s.rally ? 150000 : 60000;
      const easy = nxt.filter(y => kind === "m" ? db.mVotes[x] >= bar && db.inMovie(y, x) < 5 : db.mVotes[y] >= bar && db.inMovie(x, y) < 5).length;
      return [easy + rnd() * 1.5, x];
    });
    if (s.daily || s.zen) {
      // Daily: always hand the player the most playable link, so they decide how rare to go. Easy = a big movie
      // with this actor near the top of the billing (the same obscurity scale the bots use).
      // Baseball rosters are deep, so "most answers" meant handing over journeymen: there, hand over the best-known name instead.
      const mlb = db.sp === "mlb", pool = mlb ? (kind === "a" ? ranked.slice().sort((x, y) => db.aPop[y] - db.aPop[x]) : ranked).slice(0, 25) : ranked.slice(0, 60);
      const sc = pool.map((x, j) => {
        const key = kind + (kind === "m" ? db.mId[x] : db.aId[x]);
        const fu = Object.assign({}, s.fu || {}); if (kind === "m" && db.mFr[x]) fu[db.mFr[x]] = key;
        const nxt = options(db, { ch: s.ch.concat([key]), fu, ru: s.ru }) || [];
        const easy = nxt.filter(y => (kind === "m" ? linkObs(db, y, x) : linkObs(db, x, y)) < 1.5).length;
        return [mlb ? Math.min(easy, 3) * 2 + (25 - j) / 5 + rnd() * 0.8 : Math.min(easy, 12) + rnd() * 1.5, x];
      }).sort((u, v) => v[0] - u[0]);
      return sc[0][1];
    }
    if (s.rally) {
      // Rally: starts as a friendly feeder (hands you the most playable link) and turns into a trapper as your score climbs
      const turns = (s.mv && s.mv[0]) || 0, trap = s.daily ? Math.min(0.35, Math.max(0, (turns - 4) * 0.06)) : Math.min(0.9, Math.max(0, (turns - 10) * 0.03));
      const sc = ease().sort((u, v) => u[0] - v[0]);
      return rnd() < trap ? sc[0][1] : sc[sc.length - 1][1];
    }
    if (rnd() >= p.trap) return ranked[Math.floor(rnd() * Math.min(3, ranked.length))];
    const sc = ease().sort((u, v) => u[0] - v[0]);   // trap: the move that leaves you the fewest well-known answers
    return sc[0][1];
  }
  function resetKnowledge() { kcache = new WeakMap(); openers = new WeakMap(); openersM = new WeakMap(); }
  function line(id, kind, rnd) { const L = persona(id).lines[kind] || []; return L.length ? L[Math.floor((rnd || Math.random)() * L.length)] : ""; }

  /* ------------------------------------------------------------ link encoding
     Hash must be letters/digits/hyphens only: deflate the JSON, then base62. */
  const B62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  // 4 bytes -> 6 base62 digits (62^6 > 2^32); first char = number of zero pad bytes.
  function toB62(bytes) {
    const pad = (4 - bytes.length % 4) % 4, buf = new Uint8Array(bytes.length + pad);
    buf.set(bytes);
    let out = String(pad);
    for (let i = 0; i < buf.length; i += 4) {
      let v = ((buf[i] * 256 + buf[i + 1]) * 256 + buf[i + 2]) * 256 + buf[i + 3], chunk = "";
      for (let k = 0; k < 6; k++) { chunk = B62[v % 62] + chunk; v = Math.floor(v / 62); }
      out += chunk;
    }
    return out;
  }
  function fromB62(str) {
    const pad = +str[0], body = str.slice(1);
    if (!(pad >= 0 && pad <= 3) || body.length % 6) throw new Error("bad link");
    const out = new Uint8Array(body.length / 6 * 4);
    for (let i = 0, o = 0; i < body.length; i += 6, o += 4) {
      let v = 0;
      for (let k = 0; k < 6; k++) { const d = B62.indexOf(body[i + k]); if (d < 0) throw new Error("bad link"); v = v * 62 + d; }
      if (v > 0xffffffff) throw new Error("bad link");
      for (let k = 3; k >= 0; k--) { out[o + k] = v % 256; v = Math.floor(v / 256); }
    }
    return out.subarray(0, out.length - pad);
  }

  async function pipe(bytes, stream) {
    const s = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  function packState(s) {
    // keep links short: drop the previous round's chain detail beyond what the receiver needs
    const t = clone(s); if (t.lr) { t.lr.ch = t.lr.ch.slice(-40); t.lr.cb = t.lr.cb.slice(-40); }
    return t;
  }
  async function encode(s) {
    const json = new TextEncoder().encode(JSON.stringify(packState(s)));
    return "m1-" + toB62(await pipe(json, new CompressionStream("deflate-raw")));
  }
  async function decode(h) {
    h = (h || "").replace(/^#/, "");
    if (!h.startsWith("m1-")) return null;
    const raw = await pipe(fromB62(h.slice(3)), new DecompressionStream("deflate-raw"));
    const s = JSON.parse(new TextDecoder().decode(raw));
    if (!s || s.v !== 1 || !Array.isArray(s.p) || !Array.isArray(s.ch)) throw new Error("bad link");
    return s;
  }

  root.Marquee = { TIERS, ERAS, DAILY_TURNS, TURN_PTS, WRAP_PTS, SCORE_V2_FROM, rarity, salience, dailyNumber, dailyDate, newDaily, eraFor, dailyScore, LETTERS, MAX_LETTERS, LIFE_WORDS, lives, lifeWord, MAX_STRIKES, PERSONAS, persona, line, knowledge, resetKnowledge, GENRES, TAGS, norm, buildDB, newGame, needKind, options,
    rankOptions, check, play, strike, challenge, concede, timeout, missed, botTurn, botOptions, itemIdx,
    nextAlive, encode, decode, toB62, fromB62 };
})(typeof window !== "undefined" ? window : globalThis);

#!/usr/bin/env python3
"""Zen Garden mode for Marquee (Ball Knower inherits it through its converters).
An easy, calm bot; no clock; no letters (rounds just roll on); undo any of your moves; Japanese garden theme."""
import re, subprocess
ENG = "/home/claude/marquee-site/public/engine.js"
IDX = "/home/claude/marquee-site/public/index.html"


def patch(path, pairs):
    s = open(path).read()
    if "zen" in s and "ZEN_MARK" in s: print(path, "already patched"); return
    for a, b in pairs:
        assert s.count(a) == 1, (path, a[:100], s.count(a))
        s = s.replace(a, b)
    open(path, "w").write(s)


# ------------------------------------------------------------------ engine
patch(ENG, [
    ("  for (const p of PERSONAS.concat([RALLY])) Object.assign(p, SKILL[p.id] || {});\n  const PERSONA = Object.fromEntries(PERSONAS.concat([RALLY]).map(p => [p.id, p]));",
     """  // ZEN_MARK Zen Garden partner: easy, never challenges, never traps, hands you the friendliest link it knows.
  const ZEN = { id: "zen", name: "Sensei Ren", rating: 600, tag: "Keeper of the garden.", knows: "The well-known ones. Plays gently.", hidden: true,
    tiers: [{ when: any, votes: 300000, pos: 4 }], depth: 0.95, recall: 0.72, trap: 0, smart: 0, bluff: 0, err: 0.08, spec: [],
    lines: { hi: ["Welcome to the garden. No clock here. Take all the time you need.", "Breathe in. Let a name come to you.", "Sit with me a while. We'll build something slow."],
      play: ["A gentle step. Your turn.", "Like water over stones.", "Mm. Peaceful.", "The path goes on.", "No rush at all.", "One stone, then the next."],
      stuck: ["The path ends here for me. Begin a new one.", "I can't see the next stone. A fresh chain, then.", "The mist is thick. You choose where we go."],
      rest: ["Every chain returns to stillness. Begin again.", "No letters in the garden. Just another round.", "Let it go. A new path opens."],
      undo: ["No mistakes in the garden. Only new paths.", "Let's rake that back over.", "Gently. Try again.", "The sand forgives."],
      chal: [""], win: ["A lovely game."], lose: ["A lovely game."] } };
  for (const p of PERSONAS.concat([RALLY])) Object.assign(p, SKILL[p.id] || {});
  const PERSONA = Object.fromEntries(PERSONAS.concat([RALLY, ZEN]).map(p => [p.id, p]));"""),
    ("  function endRound(db, s, loser, why, extra) {\n", """  function endRound(db, s, loser, why, extra) {
    if (s.zen) {
      // Zen: nobody takes a letter; the round is noted and the next chain begins
      const n = s.ch.length;
      s.hs.push({ l: loser, why, n });
      s.lr = Object.assign({ loser, why, ch: s.ch.slice(), cb: s.cb.slice(), rd: s.rd, fu: Object.assign({}, s.fu || {}) }, extra || {});
      s.ch = []; s.cb = []; s.cg = null; s.sk = 0; s.fu = {}; s.rd++; s.st = "play"; s.k0 = rollK0(s); s.op = loser; s.tn = loser;
      return s;
    }
"""),
    ("    if (opts.lives && opts.lives !== MAX_LETTERS)", "    if (opts.zen) g.zen = 1;\n    if (opts.lives && opts.lives !== MAX_LETTERS)"),
    ("    if (s.daily) {\n      // Daily: always hand the player the most playable link", "    if (s.daily || s.zen) {\n      // Daily: always hand the player the most playable link"),
])

# ------------------------------------------------------------------ page
BONSAI = ('<svg viewBox="0 0 48 48" width="100%" height="100%"><circle cx="24" cy="24" r="23" fill="#ece3cc"/>'
          '<path d="M6 34c6-3 12-3 18 0s12 3 18 0M8 39c5-2 11-2 16 0s11 2 16 0" fill="none" stroke="#d3c6a6" stroke-width="1.6" stroke-linecap="round"/>'
          '<path d="M14 36h20l-2 5H16z" fill="#6b4f3a"/><path d="M24 36c0-5-1-8-5-11M23 30c2-3 5-4 8-5" fill="none" stroke="#5a3f2c" stroke-width="2.6" stroke-linecap="round"/>'
          '<circle cx="17" cy="21" r="6" fill="#5b7553"/><circle cx="24" cy="16" r="7" fill="#6f8c63"/><circle cx="32" cy="22" r="5.5" fill="#5b7553"/>'
          '<circle cx="30" cy="13" r="1.8" fill="#e8a7b3"/><circle cx="19" cy="15" r="1.5" fill="#e8a7b3"/></svg>')
CSS = r'''
<style id="zenCss">
/* ZEN_MARK Zen Garden */
.zencard{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:12px;align-items:center;width:100%;text-align:left;margin:10px 0 0;padding:14px;border-radius:18px;cursor:pointer;
  border:1px solid #cfc2a0;color:#2f3a33;font-family:inherit;background:repeating-radial-gradient(circle at 92% 120%,#efe7d3 0 9px,#e3d8bd 9px 10px)}
.zencard b{display:block;font:400 26px/1 "Bebas Neue",sans-serif;letter-spacing:.04em;color:#3f5a3c}.zencard span span{font-size:14px;color:#5d655a;line-height:1.35}
.zencard .zen-ic{width:52px;height:52px}.zencard .chev{font-size:26px;color:#6f8c63}
body.zen{color-scheme:light;--bg:#ece4d0;--ink:#2f3a33;--muted:#6b7363;--card:#fbf8f0;--line:#d8ccad;--crimson:#5b7553;--crimson2:#3f5a3c;
  background:repeating-radial-gradient(circle at 88% 104%,#ece4d0 0 15px,#ddd1b4 15px 16.5px) fixed,#ece4d0}
body.zen #game{background:transparent}
body.zen #game .top{background:#2f3a33;color:#f3ecda;border-bottom:3px solid #c8553d}
body.zen #game .top .link{color:#f3ecda}
body.zen #gttl,body.zen #gttl small{color:#f3ecda !important;font-family:"Bebas Neue",sans-serif;letter-spacing:.06em}
body.zen #game .score,body.zen #game .board{background:transparent !important;box-shadow:none !important;border:0 !important}
body.zen #score .prow{background:#fbf8f0 !important;color:#2f3a33 !important;border:1px solid #d8ccad !important;border-radius:14px !important;box-shadow:0 2px 0 #d8ccad !important}
body.zen #score .prow.turn{border-color:#6f8c63 !important;box-shadow:0 0 0 2px #6f8c6366 !important}
body.zen #score .prow .nm{color:#2f3a33 !important;font-family:"Bebas Neue",sans-serif !important}
body.zen #score .zw{font:400 22px/1 "Bebas Neue",sans-serif;color:#5b7553;letter-spacing:.04em}
body.zen .stub{background:#fbf8f0 !important;border-color:#d8ccad !important;color:#2f3a33 !important}
body.zen .stub b,body.zen .stub .t{color:#2f3a33 !important}
body.zen .chain::before{background:#c9bb98 !important}
body.zen #game .dock{background:#f6f0e1 !important;border-top:1px solid #d8ccad !important;color:#2f3a33 !important;box-shadow:0 -6px 20px #0000000d !important}
body.zen #prompt,body.zen #prompt b,body.zen #prompt .who{color:#2f3a33 !important}
body.zen #prompt .who{color:#5b7553 !important}
body.zen #game .inp{background:#fffdf7 !important;border-color:#cfc2a0 !important;color:#2f3a33 !important}
body.zen #game .btn{background:#fffdf7 !important;border-color:#cfc2a0 !important;color:#2f3a33 !important}
body.zen #game .btn.primary{background:#5b7553 !important;border-color:#5b7553 !important;color:#fff !important}
body.zen #game .btn.danger{color:#a2553f !important}
body.zen #undoBtn{color:#3f5a3c !important;font-weight:700}
body.zen #undoBtn:disabled{opacity:.45}
body.zen .note,body.zen .quip{background:#fbf8f0 !important;border-color:#d8ccad !important;color:#2f3a33 !important}
body.zen .quip p{font-style:italic;color:#3f5a3c !important}
body.zen .note h3{color:#3f5a3c !important}
body.zen .chips span{background:#efe7d3 !important;color:#2f3a33 !important}
#zenSky{position:fixed;inset:0;pointer-events:none;z-index:5;overflow:hidden;display:none}
body.zen #zenSky{display:block}
#zenSky i{position:absolute;top:-20px;width:11px;height:9px;border-radius:9px 1px 9px 1px;background:#f2b6c1;opacity:.85;animation:zfall linear infinite}
#zenSky i:nth-child(1){left:8%;animation-duration:13s;animation-delay:-2s}#zenSky i:nth-child(2){left:22%;animation-duration:17s;animation-delay:-9s;background:#f6cdd4}
#zenSky i:nth-child(3){left:37%;animation-duration:15s;animation-delay:-5s}#zenSky i:nth-child(4){left:55%;animation-duration:19s;animation-delay:-12s;background:#f6cdd4}
#zenSky i:nth-child(5){left:68%;animation-duration:14s;animation-delay:-1s}#zenSky i:nth-child(6){left:81%;animation-duration:18s;animation-delay:-7s}
#zenSky i:nth-child(7){left:93%;animation-duration:16s;animation-delay:-14s;background:#f6cdd4}
@keyframes zfall{0%{transform:translate(0,0) rotate(0)}25%{transform:translate(24px,25vh) rotate(90deg)}50%{transform:translate(-10px,50vh) rotate(180deg)}75%{transform:translate(30px,75vh) rotate(270deg)}100%{transform:translate(0,105vh) rotate(360deg)}}
@media (prefers-reduced-motion:reduce){#zenSky{display:none !important}}
</style>
'''
patch(IDX, [
    ("</head>", CSS + "</head>"),
    ('''      <button class="cxcard" id="cxCard">''', f'''      <button class="zencard" id="zenCard"><span class="zen-ic">{BONSAI}</span><span><b>Zen Garden</b><span>An easy, calm partner. No clock, no letters, and you can undo any move.</span></span><span class="chev">›</span></button>
      <button class="cxcard" id="cxCard">'''),
    ('''<div class="acts"><button class="btn" id="chalBtn">Challenge</button>''', '''<div class="acts"><button class="btn hidden" id="undoBtn" title="Take back your last move">↶ Undo</button><button class="btn" id="chalBtn">Challenge</button>'''),
    ('''function botAvatar(id, size) { return `<span class="bav" style="width:${size || 40}px;height:${size || 40}px">${botSVG(id)}</span>`; }''',
     f'''const ZEN_SVG = '{BONSAI}';
function botAvatar(id, size) {{ return `<span class="bav" style="width:${{size || 40}}px;height:${{size || 40}}px">${{id === "zen" ? ZEN_SVG : botSVG(id)}}</span>`; }}'''),
    ('''  if (s.daily) $("score").innerHTML = eraTrackHTML(s);''', '''  document.body.classList.toggle("zen", !!(s.zen && G.mode === "bot"));
  if (s.zen && G.mode === "bot") {
    $("gttl").innerHTML = `Zen Garden<small>Round ${s.rd} · no clock, no letters</small>`;
    const won = i => s.hs.filter(h => h.l !== i).length;
    $("score").innerHTML = s.p.map((name, i) => `<div class="prow${i === s.tn ? " turn" : ""}"><span class="nm">${esc(name)}</span><span class="zw">${won(i)} ${won(i) === 1 ? "round" : "rounds"}</span></div>`).join("");
  } else
  if (s.daily) $("score").innerHTML = eraTrackHTML(s);'''),
    ('''$("back").onclick = () => { clearTimeout(G.botTimer); G.mode = null;''', '''$("back").onclick = () => { clearTimeout(G.botTimer); G.mode = null; document.body.classList.remove("zen");'''),
    ('''async function commit(ns) {
  const prev = G.s;''', '''async function commit(ns) {
  const prev = G.s;
  // Zen: remember the board before each of your moves so you can take it back
  if (prev && prev.zen && G.mode === "bot" && prev.tn === 0) { (G.zu = G.zu || []).push(prev); if (G.zu.length > 80) G.zu.shift(); }'''),
    ('''    G.botTimer = setTimeout(botMove, 900 + Math.random() * 1100);''', '''    G.botTimer = setTimeout(botMove, s.zen ? 1600 + Math.random() * 1400 : 900 + Math.random() * 1100);'''),
    ('''function botMove() {''', '''function zenAfter(prev) {
  const s = G.s;
  if (!s.zen || !prev || prev.rd === s.rd) return;
  const last = s.hs[s.hs.length - 1];
  if (last && last.l === 0) { G.quip = Marquee.line("zen", "rest"); render(); }
}
function startZen() {
  const me = myName() || "You";
  const s = Marquee.newGame([me, "Sensei Ren"], { bot: { i: 1, lv: "zen" }, timer: 0, start: "a", zen: true });
  G.zu = []; G.quip = Marquee.line("zen", "hi");
  startGame("bot", s);
}
function zenUndo() {
  if (!G.s || !G.s.zen || !G.zu || !G.zu.length) return;
  clearTimeout(G.botTimer); hideSugg(); $("q").value = "";
  G.s = G.zu.pop(); store.set("local", { mode: "bot", s: G.s });
  G.quip = Marquee.line("zen", "undo"); render();
  setTimeout(() => { try { $("q").focus(); } catch (e) {} }, 50);
}
function botMove() {'''),
    ('''  if (G.mode === "local" && prev && prev.tn !== s.tn && s.st !== "over") toast(`${s.p[s.tn]}'s turn`);''', '''  if (G.mode === "local" && prev && prev.tn !== s.tn && s.st !== "over") toast(`${s.p[s.tn]}'s turn`);
  if (G.mode === "bot" && s.zen) zenAfter(prev);'''),
    ('''$("chalBtn").onclick = () =>''', '''$("undoBtn").onclick = () => zenUndo();
$("zenCard").onclick = () => startZen();
document.body.insertAdjacentHTML("beforeend", '<div id="zenSky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>');
$("chalBtn").onclick = () =>'''),
    ('''  $("chalBtn").classList.toggle("hidden", !!s.rally);''', '''  $("chalBtn").classList.toggle("hidden", !!s.rally);
  $("undoBtn").classList.toggle("hidden", !s.zen); $("undoBtn").disabled = !(G.zu && G.zu.length);'''),
])
big = max(re.findall(r"<script>([\s\S]*?)</script>", open(IDX).read()), key=len); open("/tmp/mq.js", "w").write(big)
print("index", subprocess.run(["node", "--check", "/tmp/mq.js"], capture_output=True, text=True).stderr[:600] or "ok")
print("engine", subprocess.run(["node", "--check", ENG], capture_output=True, text=True).stderr[:600] or "ok")

# Marquee — the movie chain game

Name an actor. Name a movie they're in. Name someone else in it. Keep the chain alive.

A website you can play from any phone or laptop, with **free "your turn" alerts** (Web Push, no app store, no texting fees).

## What's in here

| Path | What it is |
| --- | --- |
| `public/index.html` | The whole game UI (Daily, Text a friend, Practice vs bots, Rally, Pass & play, Live rooms) |
| `public/engine.js` | Game rules, rarity scoring, bots |
| `public/data/` | IMDb-derived movie and cast lists, plus the Daily schedule |
| `public/sw.js` | Service worker that shows turn alerts |
| `public/shim.js` | Connects live rooms and leaderboards to this site's API |
| `src/worker.js` | Cloudflare Worker: API plus one Durable Object that stores games, rooms, scores and alert subscriptions |
| `wrangler.jsonc` | Cloudflare settings (nothing to fill in) |

## Deploy (free, about 5 minutes)

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Go to **Workers & Pages → Create → Import a repository**, connect GitHub, and pick this repo.
3. Leave the defaults (deploy command `npx wrangler deploy`) and click **Deploy**.
4. Your site is live at `https://marquee.<your-subdomain>.workers.dev`. Every push to `main` redeploys automatically.

There are no keys, secrets or databases to set up. Storage is created on the first deploy, and the alert signing key generates itself on first use.

Optional: add your own domain under the Worker's **Settings → Domains & Routes**.

## Turn alerts

- **Android, Windows, Mac (Chrome, Edge, Firefox, Safari):** tap **Turn on turn alerts** on the home screen and allow notifications.
- **iPhone / iPad (iOS 16.4+):** in Safari, tap **Share → Add to Home Screen**, open Marquee from the Home Screen, then tap **Turn on turn alerts**.

When you finish a turn in a text game, your opponent gets a notification. Tapping it opens the game on their move. If they haven't turned alerts on, send them the short link the game gives you.

## How 1v1 text games work

- Tap **Text a friend** and make the first move. You get a short link like `https://…/#g-el4gi` to send.
- Moves are saved on the server, so the link never changes and an open game updates by itself.
- Your shot clock starts when you first open your turn on your phone. Reopening doesn't reset it.

## Run it locally

```bash
npm install
npm run dev      # http://localhost:8787
```

Cast data: IMDb, non-commercial use.

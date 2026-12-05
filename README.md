# Secret Santa Studio

A fair draw. A private page. A little mystery.

Built at the AI in HR Bootcamp (Mesa School of Business × Talent Mosaic, Dec 2026), from the Day 1 "Secret Santa Studio" build-along brief, with extra features.

## What's in this repo

| Path | What it is |
|---|---|
| `index.html` + `api/ss.js` | **The main app, for Vercel.** Multi-user: everyone joins from their own phone with one link. Pairs are kept on the server, so nobody (not even the host) can see who drew whom until the reveal. |
| `standalone.html` | Runs in any browser with no server. Everything is saved in that one browser, so it suits a demo or a single shared screen. |
| `claude-artifact/index.html` | The version that runs as a shared claude.ai artifact. Not deployed to Vercel (see `.vercelignore`). |

## Deploy on Vercel

1. In Vercel, click **Add New → Project**, import this GitHub repo and click **Deploy**. No build settings are needed.
2. Open the new project, go to the **Storage** tab, and add **Upstash for Redis** (free plan). Connect it to this project. This adds the `KV_REST_API_URL` and `KV_REST_API_TOKEN` environment variables.
3. Optional, for AI gift ideas and hint rewrites: in **Settings → Environment Variables**, add `GEMINI_API_KEY` (a Google AI Studio key). Without it the app uses built-in suggestions.
4. Go to **Deployments** and **Redeploy** so the new variables are picked up.

Open the site, create the exchange, and keep the private host link it gives you.

## How it works

- **Host** creates the exchange (names, teams, budget, gift day, theme, pairs to keep apart) and gets a private host link.
- **Everyone** opens the join link, taps their name and sets a 4–6 digit PIN. They can sign in on another phone with the same PIN. After 8 wrong PINs a name is locked for 15 minutes; the host can "free" a name if someone forgets.
- **The draw** runs on the server: nobody draws themselves, blocked pairs are kept apart, plus optional "no same-team" and "no two-way swaps" rules. If the rules make a draw impossible, it says why in plain words.
- **Each person** sees only their own match, with that person's wishlist, gift ideas within budget, anonymous hints ("Your Secret Santa says…") with replies, a "Help me word this" rewrite, a gift status and a guess-your-Santa game.
- **Reveal day**: the host reveals pairs one at a time with a drumroll, live on everyone's screen. Then thank-you notes and a thank-you wall open.
- Christmas, Diwali and Birthday themes, a countdown to gift day, and copyable invite and reminder messages (or WhatsApp).

## API

All requests are `POST /api/ss` with a JSON body `{ "action": ..., "e": eventId, ... }`. Data lives in Redis under `ss:<eventId>:*`. The host key and PINs are stored only as salted SHA-256 hashes.

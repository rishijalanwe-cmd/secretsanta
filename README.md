# Secret Santa Studio

A fair draw. A private page. A little mystery.

Built at the AI in HR Bootcamp (Mesa School of Business × Talent Mosaic, Dec 2026), from the Day 1 "Secret Santa Studio" build-along brief, with extra features.

## Two versions

| File | Where it runs | Who can use it |
|---|---|---|
| `index.html` | Inside claude.ai only, as a shared artifact. It uses claude.ai's shared database, sign-in and AI. | Everyone the artifact is shared with (as Contributors), each from their own device |
| `standalone.html` | Any browser, no server needed. Just open the file. | One browser: everything is saved locally, so it suits a demo or one shared screen |

Opened outside claude.ai, `index.html` shows a "Sign in to join" message. Use `standalone.html` for that.

## Features

- Fair draw: nobody draws themselves, blocked pairs are kept apart, optional "no same-team" and "no two-way swaps" rules, and a plain-language explanation when the rules make a draw impossible
- The host never sees who drew whom; each person sees only their own match
- Wishlists (up to three items, plus likes and "please no")
- Anonymous hints and replies ("Your Secret Santa says…"), with a "Help me word this" rewrite
- Gift ideas within the budget
- Gift status (bought / wrapped), shown to the host only as counts
- Guess-your-Santa game, scored on reveal day
- Reveal day: pairs revealed one at a time with a drumroll
- Thank-you notes and a thank-you wall after the reveal
- Countdown to gift day, Christmas / Diwali / Birthday themes, invite and reminder messages, WhatsApp sharing

## Notes

- In `index.html`, gift ideas and hint rewrites use Claude through the artifact; if that is unavailable they fall back to built-in suggestions. `standalone.html` always uses the built-in suggestions.
- Pairs are hidden in the interface but not encrypted, so a technical user could inspect the page's stored data.

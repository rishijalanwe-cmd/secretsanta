// Secret Santa Studio API: one serverless function, data in Upstash Redis (Vercel Marketplace).
// Env: KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).
// Optional: GEMINI_API_KEY (and GEMINI_MODEL) for AI gift ideas and hint rewrites.
import crypto from 'node:crypto';

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const env = () => ({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

async function redis(...cmd) {
  const { url, token } = env();
  const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
async function pipe(cmds) {
  const { url, token } = env();
  const r = await fetch(url.replace(/\/$/, '') + '/pipeline', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds) });
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error(j.error || 'pipeline failed');
  return j.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const rid = n => { const b = crypto.randomBytes(n); let s = ''; for (let i = 0; i < n; i++) s += ALPHA[b[i] % ALPHA.length]; return s; };
const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const K = (e, k) => `ss:${e}:${k}`;
const parseJSON = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const hashToObj = arr => { const o = {}; for (let i = 0; arr && i < arr.length; i += 2) o[arr[i]] = arr[i + 1]; return o; };

async function loadCfg(e) {
  if (!/^[a-z0-9]{6,16}$/.test(String(e || ''))) throw new Fail(404, 'This gift exchange link is not valid.');
  const c = parseJSON(await redis('GET', K(e, 'cfg')), null);
  if (!c) throw new Fail(404, 'This gift exchange does not exist any more.');
  return c;
}
async function hostAuth(b) {
  const c = await loadCfg(b.e);
  if (!b.hostKey || sha(c.salt + b.hostKey) !== c.hostHash) throw new Fail(403, 'This host link is not recognised.');
  return c;
}
async function meAuth(b) {
  const c = await loadCfg(b.e);
  const pid = b.token ? await redis('HGET', K(b.e, 'tok'), sha(b.token)) : null;
  if (!pid || !c.people.some(p => p.id === pid)) throw new Fail(401, 'Please pick your name and sign in again.');
  return { c, pid };
}
const pub = (c, claimed) => ({
  name: c.name, budget: c.budget, date: c.date, theme: c.theme, drawn: !!c.drawn, revealed: !!c.revealed,
  people: c.people.map(p => ({ id: p.id, name: p.name, team: p.team, joined: claimed.includes(p.id) })),
});
const nameOf = (c, id) => (c.people.find(p => p.id === id) || {}).name || 'Someone';
const giverOf = (asg, id) => Object.keys(asg).find(g => asg[g] === id);

function parseSetup(b, old) {
  const name = clean(b.name, 60) || 'Secret Santa';
  const budget = Math.min(1000000, Math.max(50, parseInt(b.budget, 10) || 500));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : '2026-12-24';
  const theme = ['christmas', 'diwali', 'birthday'].includes(b.theme) ? b.theme : 'christmas';
  const seen = {}, ppl = [];
  for (const l of String(b.peopleText || '').split('\n').map(x => x.trim()).filter(Boolean)) {
    const i = l.indexOf(','); const nm = clean(i > -1 ? l.slice(0, i) : l, 40), tm = clean(i > -1 ? l.slice(i + 1) : '', 30);
    if (!nm) continue; const k = nm.toLowerCase();
    if (seen[k]) throw new Fail(400, `Two people are called "${nm}". Add a surname or initial so nobody picks the wrong name.`);
    seen[k] = 1; ppl.push({ name: nm, team: tm });
  }
  if (ppl.length < 3) throw new Fail(400, 'Add at least 3 participants, one per line.');
  if (ppl.length > 150) throw new Fail(400, 'Keep it to 150 people per exchange.');
  const oldId = {}; (old ? old.people : []).forEach(p => { oldId[p.name.toLowerCase()] = p.id; });
  const people = ppl.map(p => ({ id: oldId[p.name.toLowerCase()] || rid(8), name: p.name, team: p.team }));
  const idBy = {}; people.forEach(p => { idBy[p.name.toLowerCase()] = p.id; });
  const blocks = [];
  for (const l of String(b.blocksText || '').split('\n').map(x => x.trim()).filter(Boolean)) {
    const ab = l.split(/\s*(?:&|\+|,|\/)\s*/).filter(Boolean);
    if (ab.length !== 2) throw new Fail(400, `I couldn't read "${l}". Write each pair as Name & Name.`);
    const [x, y] = ab.map(s => s.toLowerCase());
    if (!idBy[x] || !idBy[y]) throw new Fail(400, `"${l}" names someone who isn't in the participant list.`);
    if (x === y) throw new Fail(400, `"${l}" pairs a person with themselves.`);
    blocks.push([idBy[x], idBy[y]]);
  }
  return { name, budget, date, theme, people, blocks, sameTeamBlock: !!b.sameTeamBlock, noSwap: !!b.noSwap };
}

function runDraw(c) {
  const ids = c.people.map(p => p.id), n = ids.length;
  const P = id => c.people.find(p => p.id === id);
  if (n < 3) return { error: 'You need at least 3 people for a fair, secret draw.' };
  const team = id => (P(id).team || '').toLowerCase();
  const blocked = (a, b) => c.blocks.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const ok = (g, r) => g !== r && !blocked(g, r) && !(c.sameTeamBlock && team(g) && team(g) === team(r));
  for (const g of ids) if (!ids.some(r => ok(g, r))) return { error: `${P(g).name} isn't allowed to gift anyone with the current rules. Remove a blocked pair or switch off the same-team rule.` };
  for (const r of ids) if (!ids.some(g => ok(g, r))) return { error: `Nobody is allowed to gift ${P(r).name} with the current rules. Remove a blocked pair or switch off the same-team rule.` };
  if (c.sameTeamBlock) { const k = {}; ids.forEach(i => { const t = team(i); if (t) k[t] = (k[t] || 0) + 1; }); for (const t in k) if (k[t] > n - k[t]) return { error: `The "${t}" team has ${k[t]} of the ${n} people, so there aren't enough people outside it. Switch off the same-team rule or add people.` }; }
  for (let at = 0; at < 40; at++) {
    const a = {}, used = new Set(); let steps = 0;
    const order = shuffle(ids.slice()).sort((x, y) => ids.filter(r => ok(x, r)).length - ids.filter(r => ok(y, r)).length);
    const dfs = i => {
      if (i === order.length) return true; const g = order[i];
      for (const r of shuffle(ids.filter(r => !used.has(r) && ok(g, r) && !(c.noSwap && a[r] === g)))) {
        a[g] = r; used.add(r); if (dfs(i + 1)) return true; delete a[g]; used.delete(r); if (++steps > 40000) return false;
      }
      return false;
    };
    if (dfs(0)) return { assign: a };
  }
  return { error: `The rules are too tight for a valid draw${c.noSwap ? '. Try switching off "no two-way swaps"' : ''}${c.sameTeamBlock ? ', relaxing the same-team rule' : ''}${c.blocks.length ? ' or removing a blocked pair' : ''}.` };
}

async function gemini(prompt) {
  const key = process.env.GEMINI_API_KEY; if (!key) return null;
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 1 } }),
    });
    const j = await r.json();
    const txt = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    return JSON.parse(txt);
  } catch { return null; } finally { clearTimeout(t); }
}

const ACT = {
  async create(b) {
    const s = parseSetup(b, null), e = rid(10), hostKey = rid(24), salt = rid(12);
    const c = { ...s, salt, hostHash: sha(salt + hostKey), created: Date.now(), drawn: false, revealed: false, revealOrder: [], revealIndex: 0, revealShown: false, revealDrum: false };
    await redis('SET', K(e, 'cfg'), JSON.stringify(c));
    return { e, hostKey };
  },
  async publicInfo(b) { const c = await loadCfg(b.e); return pub(c, (await redis('HKEYS', K(b.e, 'claim'))) || []); },
  async hostView(b) {
    const c = await hostAuth(b);
    const [claimed, st, msgs, thx] = await pipe([['HKEYS', K(b.e, 'claim')], ['HGETALL', K(b.e, 'st')], ['LRANGE', K(b.e, 'msg'), 0, -1], ['HLEN', K(b.e, 'thx')]]);
    const so = hashToObj(st);
    const out = pub(c, claimed || []);
    out.people = out.people.map(p => { const s = parseJSON(so[p.id], {}); return { ...p, wish: (s.wishlist || []).length > 0, status: s.status || 'none', opened: !!s.opened }; });
    return { ...out, sameTeamBlock: c.sameTeamBlock, noSwap: c.noSwap, blocks: c.blocks.map(([x, y]) => [nameOf(c, x), nameOf(c, y)]),
      hints: (msgs || []).map(m => parseJSON(m, {})).filter(m => m.by === 'giver').length, thanks: thx || 0 };
  },
  async updateSetup(b) {
    const c = await hostAuth(b); if (c.drawn) throw new Fail(400, 'Undo the draw before editing the setup.');
    const s = parseSetup(b, c); await redis('SET', K(b.e, 'cfg'), JSON.stringify({ ...c, ...s })); return { ok: true };
  },
  async draw(b) {
    const c = await hostAuth(b); if (c.drawn) return { ok: true };
    const r = runDraw(c); if (r.error) return { error: r.error };
    c.drawn = true; c.drawnAt = Date.now();
    await pipe([['SET', K(b.e, 'asg'), JSON.stringify(r.assign)], ['SET', K(b.e, 'cfg'), JSON.stringify(c)]]);
    return { ok: true };
  },
  async undoDraw(b) {
    const c = await hostAuth(b); if (c.revealed) throw new Fail(400, 'The reveal has already started.');
    const st = hashToObj(await redis('HGETALL', K(b.e, 'st')));
    if (Object.values(st).some(v => parseJSON(v, {}).opened)) throw new Fail(400, 'Someone has already opened their gift box, so the draw can no longer be undone.');
    c.drawn = false; await pipe([['DEL', K(b.e, 'asg')], ['DEL', K(b.e, 'msg')], ['SET', K(b.e, 'cfg'), JSON.stringify(c)]]); return { ok: true };
  },
  async release(b) {
    await hostAuth(b); const pid = String(b.pid || '');
    const toks = hashToObj(await redis('HGETALL', K(b.e, 'tok')));
    const cmds = [['HDEL', K(b.e, 'claim'), pid], ['DEL', K(b.e, 'fail:' + pid)]];
    for (const t in toks) if (toks[t] === pid) cmds.push(['HDEL', K(b.e, 'tok'), t]);
    await pipe(cmds); return { ok: true };
  },
  async startReveal(b) {
    const c = await hostAuth(b); if (!c.drawn) throw new Fail(400, 'Run the draw first.');
    const asg = parseJSON(await redis('GET', K(b.e, 'asg')), {});
    Object.assign(c, { revealed: true, revealOrder: shuffle(Object.keys(asg)), revealIndex: 0, revealShown: false, revealDrum: false });
    await redis('SET', K(b.e, 'cfg'), JSON.stringify(c)); return { ok: true };
  },
  async revealStep(b) {
    const c = await hostAuth(b); if (!c.revealed) throw new Fail(400, 'Start the reveal first.');
    if (b.step === 'drum') Object.assign(c, { revealDrum: true });
    else if (b.step === 'show') Object.assign(c, { revealShown: true, revealDrum: false });
    else if (b.step === 'next') Object.assign(c, { revealIndex: (c.revealIndex || 0) + 1, revealShown: false, revealDrum: false });
    else if (b.step === 'restart') Object.assign(c, { revealIndex: 0, revealShown: false, revealDrum: false });
    await redis('SET', K(b.e, 'cfg'), JSON.stringify(c)); return { ok: true };
  },
  async deleteEvent(b) {
    const c = await hostAuth(b);
    await pipe([...['cfg', 'asg', 'st', 'claim', 'tok', 'msg', 'thx'].map(k => ['DEL', K(b.e, k)]), ...c.people.map(p => ['DEL', K(b.e, 'fail:' + p.id)])]);
    return { ok: true };
  },
  async claim(b) {
    const c = await loadCfg(b.e), pid = String(b.pid || '');
    if (!c.people.some(p => p.id === pid)) throw new Fail(400, 'That name is not in this exchange.');
    if (!/^\d{4,6}$/.test(String(b.pin || ''))) throw new Fail(400, 'Choose a PIN of 4 to 6 digits.');
    const won = await redis('HSETNX', K(b.e, 'claim'), pid, sha(c.salt + pid + b.pin));
    if (!won) throw new Fail(409, 'That name has already joined. If it is yours, use your PIN to sign in.');
    const token = rid(32); await redis('HSET', K(b.e, 'tok'), sha(token), pid);
    return { token, pid };
  },
  async login(b) {
    const c = await loadCfg(b.e), pid = String(b.pid || '');
    if (!c.people.some(p => p.id === pid)) throw new Fail(400, 'That name is not in this exchange.');
    const [h, fails] = await pipe([['HGET', K(b.e, 'claim'), pid], ['GET', K(b.e, 'fail:' + pid)]]);
    if (Number(fails) >= 8) throw new Fail(429, 'Too many wrong PINs. Wait 15 minutes, or ask the host to free your name.');
    if (!h) throw new Fail(400, 'That name has not joined yet.');
    if (h !== sha(c.salt + pid + b.pin)) { await pipe([['INCR', K(b.e, 'fail:' + pid)], ['EXPIRE', K(b.e, 'fail:' + pid), 900]]); throw new Fail(401, 'Wrong PIN. Try again.'); }
    const token = rid(32); await pipe([['DEL', K(b.e, 'fail:' + pid)], ['HSET', K(b.e, 'tok'), sha(token), pid]]);
    return { token, pid };
  },
  async me(b) {
    const { c, pid } = await meAuth(b);
    const [claimed, st, asgS, msgs, thx] = await pipe([['HKEYS', K(b.e, 'claim')], ['HGETALL', K(b.e, 'st')], ['GET', K(b.e, 'asg')], ['LRANGE', K(b.e, 'msg'), 0, -1], ['HGETALL', K(b.e, 'thx')]]);
    const so = hashToObj(st), me = c.people.find(p => p.id === pid), mine = parseJSON(so[pid], {});
    const out = { pub: pub(c, claimed || []), me: { id: pid, name: me.name, team: me.team, wishlist: mine.wishlist || [], likes: mine.likes || '', avoid: mine.avoid || '', status: mine.status || 'none', guess: mine.guess || null, opened: !!mine.opened } };
    if (c.drawn) {
      const asg = parseJSON(asgS, {}), to = c.people.find(p => p.id === asg[pid]);
      if (to) {
        const ts = parseJSON(so[to.id], {});
        out.match = { name: to.name, team: to.team, wishlist: ts.wishlist || [], likes: ts.likes || '', avoid: ts.avoid || '' };
        const ms = (msgs || []).map(m => parseJSON(m, {}));
        out.give = ms.filter(m => m.giver === pid).map(m => ({ by: m.by, text: m.text, ts: m.ts }));
        out.recv = ms.filter(m => m.receiver === pid).map(m => ({ by: m.by, text: m.text, ts: m.ts }));
        if (c.revealed) {
          const tx = hashToObj(thx), santa = giverOf(asg, pid);
          out.santa = { name: nameOf(c, santa), guessedRight: !!mine.guess && mine.guess === santa };
          out.myThanks = parseJSON(tx[pid], null);
          out.thanksGot = Object.entries(tx).map(([f, v]) => ({ from: f, ...parseJSON(v, {}) })).filter(t => t.to === pid).map(t => ({ fromName: nameOf(c, t.from), text: t.text }));
        }
      }
    }
    return out;
  },
  async save(b) {
    const { pid } = await meAuth(b);
    const cur = parseJSON(await redis('HGET', K(b.e, 'st'), pid), {});
    if ('wishlist' in b) cur.wishlist = (Array.isArray(b.wishlist) ? b.wishlist : []).map(w => clean(w, 80)).filter(Boolean).slice(0, 3);
    if ('likes' in b) cur.likes = clean(b.likes, 120);
    if ('avoid' in b) cur.avoid = clean(b.avoid, 120);
    if ('status' in b && ['none', 'bought', 'wrapped'].includes(b.status)) cur.status = b.status;
    if ('guess' in b) cur.guess = b.guess && b.guess !== pid ? String(b.guess) : null;
    if (b.opened) cur.opened = true;
    await redis('HSET', K(b.e, 'st'), pid, JSON.stringify(cur)); return { ok: true };
  },
  async note(b) {
    const { c, pid } = await meAuth(b); if (!c.drawn) throw new Fail(400, 'The draw has not happened yet.');
    const text = clean(b.text, 280); if (!text) throw new Fail(400, 'Write something first.');
    if ((await redis('LLEN', K(b.e, 'msg'))) > 5000) throw new Fail(400, 'This exchange has reached its note limit.');
    const asg = parseJSON(await redis('GET', K(b.e, 'asg')), {});
    const m = b.as === 'receiver' ? { giver: giverOf(asg, pid), receiver: pid, by: 'receiver' } : { giver: pid, receiver: asg[pid], by: 'giver' };
    await redis('RPUSH', K(b.e, 'msg'), JSON.stringify({ ...m, text, ts: Date.now() })); return { ok: true };
  },
  async thanks(b) {
    const { c, pid } = await meAuth(b); if (!c.revealed) throw new Fail(400, 'Thank-you notes open after the reveal.');
    const text = clean(b.text, 300); if (!text) throw new Fail(400, 'Write something first.');
    const asg = parseJSON(await redis('GET', K(b.e, 'asg')), {});
    await redis('HSET', K(b.e, 'thx'), pid, JSON.stringify({ to: giverOf(asg, pid), text, ts: Date.now() })); return { ok: true };
  },
  async reveal(b) {
    const c = await loadCfg(b.e); if (!c.revealed) return { revealed: false };
    const [asgS, st] = await pipe([['GET', K(b.e, 'asg')], ['HGETALL', K(b.e, 'st')]]);
    const asg = parseJSON(asgS, {}), so = hashToObj(st), order = c.revealOrder || [], i = c.revealIndex || 0;
    if (i >= order.length) {
      const right = c.people.filter(p => { const s = parseJSON(so[p.id], {}); return s.guess && s.guess === giverOf(asg, p.id); }).length;
      return { revealed: true, done: true, total: order.length, right };
    }
    const g = order[i], r = asg[g], rs = parseJSON(so[r], {});
    let guessLine = '';
    if (c.revealShown) guessLine = rs.guess ? (rs.guess === g ? `🎯 ${nameOf(c, r)} guessed it!` : `${nameOf(c, r)} guessed ${nameOf(c, rs.guess)}`) : `${nameOf(c, r)} didn't guess`;
    return { revealed: true, i, total: order.length, receiver: nameOf(c, r), shown: !!c.revealShown, drum: !!c.revealDrum, giver: c.revealShown ? nameOf(c, g) : null, guessLine };
  },
  async wall(b) {
    const c = await loadCfg(b.e); if (!c.revealed) return { open: false, notes: [] };
    const tx = hashToObj(await redis('HGETALL', K(b.e, 'thx')));
    return { open: true, notes: Object.entries(tx).map(([f, v]) => ({ f, ...parseJSON(v, {}) })).sort((a, b2) => (a.ts || 0) - (b2.ts || 0)).map(t => ({ from: nameOf(c, t.f), to: nameOf(c, t.to), text: t.text })) };
  },
  async ai(b) {
    const { c, pid } = await meAuth(b);
    if (!process.env.GEMINI_API_KEY) return { fallback: true };
    if (b.kind === 'ideas') {
      if (!c.drawn) return { fallback: true };
      const asg = parseJSON(await redis('GET', K(b.e, 'asg')), {}); const ts = parseJSON(await redis('HGET', K(b.e, 'st'), asg[pid]), {});
      const v = await gemini(`Suggest 3 different gift ideas for an office Secret Santa exchange in India.\nBudget: at most ₹${c.budget}, so every idea must cost less than that.\nTheir wishlist: ${(ts.wishlist || []).join('; ') || '(empty)'}\nThings they love: ${ts.likes || '(not given)'}\nPlease avoid: ${ts.avoid || '(nothing)'}\nReply with JSON only: an array of exactly 3 objects with keys "name" (short gift name), "price" (estimated price in rupees, a number within budget) and "why" (one short, warm sentence tied to what they like).`);
      const items = (Array.isArray(v) ? v : []).filter(x => x && x.name).slice(0, 3).map(x => ({ n: clean(x.name, 90), p: Math.min(c.budget, Math.round(Number(x.price) || c.budget)), why: clean(x.why, 160) }));
      return items.length ? { items } : { fallback: true };
    }
    const text = clean(b.text, 280); if (!text) return { fallback: true };
    const v = await gemini(`Rewrite this anonymous Secret Santa hint three different ways so it is funnier and more cryptic. Never reveal or hint at who is sending it (no names, no details about the sender). Keep each under 200 characters, keep the same question or meaning, and you may add one emoji.\nHint: """${text}"""\nReply with JSON only: an array of 3 strings.`);
    const items = (Array.isArray(v) ? v : []).map(x => clean(x, 280)).filter(Boolean).slice(0, 3);
    return items.length ? { items } : { fallback: true };
  },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
    const { url, token } = env();
    if (!url || !token) return res.status(500).json({ error: 'The database is not connected yet. In Vercel, open this project, add Upstash Redis from the Storage tab, then redeploy.' });
    const b = typeof req.body === 'string' ? parseJSON(req.body, {}) : (req.body || {});
    const fn = Object.prototype.hasOwnProperty.call(ACT, b.action) ? ACT[b.action] : null;
    if (!fn) return res.status(400).json({ error: 'Unknown action.' });
    return res.status(200).json(await fn(b));
  } catch (e) {
    if (e instanceof Fail) return res.status(e.status).json({ error: e.message });
    console.error(e);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

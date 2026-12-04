// SchoolOS on a server (SCHOOLOS_CLOUD=1): a password in front of everything, phone notifications
// (web push) and secrets encrypted with a key made from that password.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function cloud({ DIR, log, readJSON, writeJSON }) {
  const PASSWORD = process.env.SCHOOLOS_PASSWORD || '';
  if (PASSWORD.length < 8) throw new Error('Set SCHOOLOS_PASSWORD (8 characters or more) before starting SchoolOS on a server.');
  const SESSIONS = path.join(DIR, 'sessions.json');
  const sha = s => crypto.createHash('sha256').update(String(s)).digest();
  let sessions = readJSON(SESSIONS, {});
  const DAYS = 180;

  /* ---------- login ---------- */
  const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  const https = req => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const ip = req => String(req.headers['fly-client-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  function signedIn(req) {
    const t = cookies(req).sos; if (!t) return false;
    const s = sessions[sha(t).toString('hex')];
    return !!s && Date.now() - s.created < DAYS * 864e5;
  }
  const tries = new Map();   // ip -> [times of failed attempts]
  function limited(req) { const now = Date.now(), list = (tries.get(ip(req)) || []).filter(t => now - t < 15 * 60e3); tries.set(ip(req), list); return list.length >= 8; }
  const page = (msg = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SchoolOS</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="theme-color" content="#000000">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 25% 20%,#2a3170,transparent 55%),radial-gradient(circle at 80% 85%,#5a2350,transparent 55%),#05060c;color:#f5f5f7;font:16px -apple-system,"Segoe UI",Inter,system-ui,sans-serif}
form{width:min(340px,88vw);padding:30px 26px;border-radius:22px;background:rgba(28,28,30,.72);backdrop-filter:blur(30px);-webkit-backdrop-filter:blur(30px);border:1px solid rgba(255,255,255,.08);text-align:center}
img{width:64px;height:64px;border-radius:15px}h1{font-size:22px;margin:14px 0 4px;font-weight:600}p{color:#a1a1a6;margin:0 0 20px;font-size:14px}
input{width:100%;padding:13px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:inherit;font:inherit;outline:none}input:focus{border-color:#0a84ff}
button{margin-top:12px;width:100%;padding:13px;border:0;border-radius:12px;background:#f5f5f7;color:#000;font:inherit;font-weight:600;cursor:pointer}.err{color:#ff6961;margin:12px 0 0}</style></head>
<body><form method="post" action="/login"><img src="/apple-touch-icon.png" alt=""><h1>SchoolOS</h1><p>Enter your SchoolOS password</p>
<input type="password" name="password" autocomplete="current-password" autofocus required><button>Open</button>${msg ? `<p class="err">${msg}</p>` : ''}</form></body></html>`;
  const html = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(body); };
  const PUBLIC = /^\/(login|manifest\.webmanifest|sw\.js|apple-touch-icon\.png|icon-\d+\.png|favicon\.ico)$/;

  // true when the request was answered here (login page, refusal); false when it may continue
  async function gate(req, res, p) {
    if (p === '/login' && req.method === 'POST') {
      if (limited(req)) return html(res, 429, page('Too many tries. Wait 15 minutes.')), true;
      let b = ''; for await (const d of req) { b += d; if (b.length > 4000) break; }
      const given = new URLSearchParams(b).get('password') || '';
      if (!crypto.timingSafeEqual(sha(given), sha(PASSWORD))) { tries.get(ip(req)).push(Date.now()); log('login failed from ' + ip(req)); return html(res, 401, page('Wrong password.')), true; }
      const t = crypto.randomBytes(32).toString('base64url');
      for (const [k, s] of Object.entries(sessions)) if (Date.now() - s.created > DAYS * 864e5) delete sessions[k];
      sessions[sha(t).toString('hex')] = { created: Date.now(), agent: String(req.headers['user-agent'] || '').slice(0, 120) };
      writeJSON(SESSIONS, sessions); log('signed in from ' + ip(req));
      res.writeHead(303, { Location: '/', 'Set-Cookie': `sos=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${https(req) ? '; Secure' : ''}` });
      return res.end(), true;
    }
    if (p === '/login') return html(res, 200, page()), true;
    if (p === '/logout' && req.method === 'POST' && signedIn(req)) {
      delete sessions[sha(cookies(req).sos).toString('hex')]; writeJSON(SESSIONS, sessions);
      res.writeHead(303, { Location: '/login', 'Set-Cookie': 'sos=; Path=/; Max-Age=0' }); return res.end(), true;
    }
    if (PUBLIC.test(p) || signedIn(req)) return false;
    if (p.startsWith('/api/') || req.method !== 'GET') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"Sign in to SchoolOS first."}'), true; }
    res.writeHead(302, { Location: '/login' }); return res.end(), true;
  }

  /* ---------- secrets (the Anthropic API key) ---------- */
  const SALT = path.join(DIR, 'secret.salt');
  if (!fs.existsSync(SALT)) fs.writeFileSync(SALT, crypto.randomBytes(16));
  const key = crypto.scryptSync(PASSWORD, fs.readFileSync(SALT), 32);
  const seal = text => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64'); };
  const open = blob => { const b = Buffer.from(blob, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };

  /* ---------- phone notifications (web push) ---------- */
  const webpush = require('web-push');
  const VAPID = path.join(DIR, 'vapid.json'), SUBS = path.join(DIR, 'push.json');
  let vapid = readJSON(VAPID, null);
  if (!vapid) { vapid = webpush.generateVAPIDKeys(); writeJSON(VAPID, vapid); }
  webpush.setVapidDetails('https://github.com/hdsbvis/SchoolOS', vapid.publicKey, vapid.privateKey);
  let subs = readJSON(SUBS, []);
  function push(n) {
    const body = JSON.stringify(n);
    for (const s of subs) webpush.sendNotification(s, body, { TTL: 6 * 3600, urgency: 'normal' }).catch(e => {
      if (e.statusCode === 404 || e.statusCode === 410) { subs = subs.filter(x => x.endpoint !== s.endpoint); writeJSON(SUBS, subs); log('removed an expired phone subscription'); }
      else log('push failed: ' + (e.statusCode || '') + ' ' + String(e.body || e.message).slice(0, 160));
    });
    if (subs.length) log(`pushed to ${subs.length} device(s): ${n.title}`);
  }
  async function route(req, res, p, send, readBody) {
    if (p === '/api/push/key') return send(res, 200, { key: vapid.publicKey, devices: subs.length }), true;
    if (p === '/api/push/subscribe' && req.method === 'POST') {
      const { sub } = await readBody(req);
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return send(res, 400, { error: 'That is not a push subscription.' }), true;
      subs = subs.filter(x => x.endpoint !== sub.endpoint).concat({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }).slice(-10);
      writeJSON(SUBS, subs); log('phone notifications on for a device (' + subs.length + ' total)');
      return send(res, 200, { ok: true, devices: subs.length }), true;
    }
    if (p === '/api/push/unsubscribe' && req.method === 'POST') {
      const { endpoint } = await readBody(req);
      subs = subs.filter(x => x.endpoint !== endpoint); writeJSON(SUBS, subs);
      return send(res, 200, { ok: true, devices: subs.length }), true;
    }
    return false;
  }

  return { gate, seal, open, push, route, sameOrigin: req => !req.headers.origin || req.headers.origin === `${https(req) ? 'https' : 'http'}://${req.headers.host}` };
};

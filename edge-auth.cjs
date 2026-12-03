// Gets a signed-in MySchool session through Microsoft SSO using a dedicated Edge profile.
// Interactive: opens a small window so the student signs in once ("Stay signed in").
// Silent: reuses that profile headlessly; Microsoft's remembered sign-in completes the SSO.
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http');

const START = 'https://sms.eursc.eu/saml/discover';
const SIGNED_IN = /^https:\/\/sms\.eursc\.eu\/content\//;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = url => new Promise((res, rej) => http.get(url, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let n = 0; const pending = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Could not talk to Edge')); });
  ws.onclose = () => { for (const { rej } of pending.values()) rej(new Error('Edge closed')); pending.clear(); };
  return { ready, close: () => { try { ws.close(); } catch {} }, send: (method, params = {}, ms = 10000, sessionId) => new Promise((res, rej) => { const id = ++n; pending.set(id, { res, rej }); setTimeout(() => { if (pending.delete(id)) rej(new Error('Edge did not answer ' + method)); }, ms); try { ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })); } catch (e) { pending.delete(id); rej(e); } }) };
}

// ticks ADFS's "Keep me signed in" box so the daily sync can sign in without the student
const ticked = new Set();
async function tickKeepSignedIn(client, targetId) {
  if (ticked.has(targetId)) return;
  try {
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true }, 3000);
    const r = await client.send('Runtime.evaluate', { expression: "(()=>{const b=document.getElementById('kmsiInput');if(!b)return false;if(!b.checked)b.click();return true})()", returnByValue: true }, 3000, sessionId);
    if (r?.result?.value) ticked.add(targetId);
  } catch {}
}

/**
 * @returns {Promise<Array<{name:string,value:string}>>} cookies for sms.eursc.eu
 * throws Error with .code = 'NEEDS_SIGNIN' when a silent attempt can't finish on its own
 */
async function getSchoolCookies({ edge, profileDir, interactive = false, timeoutMs, onStatus = () => {} }) {
  fs.mkdirSync(profileDir, { recursive: true });
  const port = 9400 + Math.floor(Math.random() * 400);
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeSidebarV2'];
  if (interactive) args.push(`--app=${START}`, '--window-size=520,760');
  else args.push('--headless=new', '--disable-gpu', START);
  const proc = spawn(edge, args, { windowsHide: !interactive, detached: false });
  let client;
  let cleaned = false;
  const cleanup = async () => { if (cleaned) return; cleaned = true; try { await client?.send('Browser.close', {}, 2000); } catch {} client?.close(); setTimeout(() => { try { proc.kill(); } catch {} }, 1500); };
  try {
    let ver;
    for (let i = 0; i < 40 && !ver; i++) { await sleep(250); ver = await getJSON(`http://127.0.0.1:${port}/json/version`).catch(() => null); }
    if (!ver) throw new Error('Edge did not start.');
    client = cdp(ver.webSocketDebuggerUrl); await client.ready;
    const deadline = Date.now() + (timeoutMs || (interactive ? 5 * 60e3 : 45e3));
    let last = '';
    while (Date.now() < deadline) {
      const { targetInfos } = await client.send('Target.getTargets');
      const pages = targetInfos.filter(t => t.type === 'page');
      if (interactive && !pages.length) throw new Error('The sign-in window was closed.');
      const url = pages.map(p => p.url).find(u => SIGNED_IN.test(u)) || pages[0]?.url || '';
      if (url !== last) { last = url; onStatus(url.replace(/[?#].*$/, '')); }
      if (interactive) for (const pg of pages.filter(p => /^https:\/\/sts\.eursc\.eu\//.test(p.url))) await tickKeepSignedIn(client, pg.targetId);
      if (SIGNED_IN.test(url)) {
        await sleep(800);
        const { cookies } = await client.send('Storage.getCookies');
        await cleanup();
        return cookies.filter(c => /(^|\.)sms\.eursc\.eu$/.test(c.domain)).map(c => ({ name: c.name, value: c.value }));
      }
      await sleep(700);
    }
    const e = new Error(interactive ? 'Sign-in timed out.' : 'MySchool needs you to sign in with Microsoft again. Click "Connect MySchool" in Settings.');
    e.code = 'NEEDS_SIGNIN'; e.lastUrl = last.replace(/[?#].*$/, '');
    throw e;
  } finally { await cleanup(); }
}

module.exports = { getSchoolCookies };

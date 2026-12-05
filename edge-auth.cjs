// Gets a signed-in MySchool session through Microsoft SSO using a dedicated browser profile (Edge on Windows,
// Chromium on a server).
// Interactive: opens a small window so the student signs in once ("Stay signed in").
// Remote (cloud server): the browser runs headless and its screen is streamed to the student's phone or
//   computer, which sends taps and typing back (see opts.remote).
// Silent: reuses that profile headlessly; Microsoft's remembered sign-in completes the SSO.
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http');

const START = 'https://sms.eursc.eu/saml/discover';
const SIGNED_IN = /^https:\/\/sms\.eursc\.eu\/content\//;
const VIEW = { width: 412, height: 780 };   // the remote sign-in screen, phone-sized
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = url => new Promise((res, rej) => http.get(url, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let n = 0; const pending = new Map(), handlers = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    else if (m.method && handlers.has(m.method)) for (const fn of handlers.get(m.method)) try { fn(m.params, m.sessionId); } catch {}
  };
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Could not talk to the browser')); });
  ws.onclose = () => { for (const { rej } of pending.values()) rej(new Error('The browser closed')); pending.clear(); };
  return {
    ready, close: () => { try { ws.close(); } catch {} },
    on: (method, fn) => { if (!handlers.has(method)) handlers.set(method, []); handlers.get(method).push(fn); },
    send: (method, params = {}, ms = 10000, sessionId) => new Promise((res, rej) => { const id = ++n; pending.set(id, { res, rej }); setTimeout(() => { if (pending.delete(id)) rej(new Error('The browser did not answer ' + method)); }, ms); try { ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })); } catch (e) { pending.delete(id); rej(e); } }),
  };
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

// keys the remote sign-in screen can send besides plain text
const KEYS = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

// streams one page's screen to opts.remote and forwards its input; follows the student to a new tab if one opens
function remoteScreen(client, remote) {
  let target = null, sid = null;
  client.on('Page.screencastFrame', (p, s) => {
    if (s !== sid) return;
    client.send('Page.screencastFrameAck', { sessionId: p.sessionId }, 3000, s).catch(() => {});
    remote.frame(p.data, { w: p.metadata.deviceWidth, h: p.metadata.deviceHeight });
  });
  async function follow(pages) {
    const pg = pages.find(p => p.targetId === target) || pages[pages.length - 1];
    if (!pg || pg.targetId === target) return;
    target = pg.targetId;
    try {
      ({ sessionId: sid } = await client.send('Target.attachToTarget', { targetId: target, flatten: true }, 15000));
      await client.send('Emulation.setDeviceMetricsOverride', { ...VIEW, deviceScaleFactor: 2, mobile: true }, 5000, sid).catch(() => {});
      await client.send('Page.enable', {}, 15000, sid);
      await client.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: VIEW.width * 2, maxHeight: VIEW.height * 2, everyNthFrame: 1 }, 15000, sid);
    } catch (e) { target = null; sid = null; throw e; }   // a busy server can be slow to answer: try again next round
  }
  remote.input = async ev => {
    if (!sid) return;
    const s = (m, p) => client.send(m, p, 3000, sid);
    const x = Math.max(0, Math.min(VIEW.width, +ev.x || 0)), y = Math.max(0, Math.min(VIEW.height, +ev.y || 0));
    if (ev.t === 'tap') for (const type of ['mousePressed', 'mouseReleased']) await s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    else if (ev.t === 'scroll') await s('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.max(-2000, Math.min(2000, +ev.dy || 0)) });
    else if (ev.t === 'text' && typeof ev.text === 'string') await s('Input.insertText', { text: ev.text.slice(0, 300) });
    else if (ev.t === 'key' && KEYS[ev.key]) {
      const k = { key: ev.key, code: ev.key, windowsVirtualKeyCode: KEYS[ev.key] };
      await s('Input.dispatchKeyEvent', ev.key === 'Enter' ? { type: 'keyDown', text: '\r', ...k } : { type: 'rawKeyDown', ...k });
      await s('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    }
  };
  return { follow };
}

/**
 * @param {object} o
 * @param {string} o.edge  browser executable (Edge or Chromium)
 * @param {{frame:Function, input?:Function, cancelled?:boolean}} [o.remote]  stream the sign-in instead of opening a window
 * @returns {Promise<Array<{name:string,value:string}>>} cookies for sms.eursc.eu
 * throws Error with .code = 'NEEDS_SIGNIN' when a silent attempt can't finish on its own
 */
// o.signedIn / o.collect let other school pages reuse this: once a page matches signedIn, collect(client, page)
// runs and its answer (anything but null) is returned instead of the cookies.
// o.prepare(client, page) runs on a blank page before it opens startUrl (to watch the first load); it returns the
// session it attached, which then navigates.
async function getSchoolCookies({ edge, profileDir, interactive = false, remote = null, timeoutMs, onStatus = () => {}, startUrl = START, signedIn = SIGNED_IN, collect = null, needsSignin, prepare = null }) {
  if (!edge) throw new Error('No browser found for signing in (Edge or Chromium).');
  fs.mkdirSync(profileDir, { recursive: true });
  const port = 9400 + Math.floor(Math.random() * 400);
  const first = prepare ? 'about:blank' : startUrl;
  const off = ['msEdgeSidebarV2'];
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check'];
  if (process.platform !== 'win32') {   // inside a container on a small server: as few processes and as little memory as possible
    args.push('--no-sandbox', '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking', '--mute-audio', '--renderer-process-limit=2');
    off.push('site-per-process', 'IsolateOrigins', 'Translate', 'MediaRouter');
  }
  args.push('--disable-features=' + off.join(','));
  if (interactive && !remote) args.push(`--app=${first}`, '--window-size=520,760');
  else args.push('--headless=new', '--disable-gpu', `--window-size=${VIEW.width},${VIEW.height}`, first);
  const proc = spawn(edge, args, { windowsHide: !interactive || !!remote, detached: false, stdio: 'ignore' });
  let client;
  let cleaned = false;
  const cleanup = async () => { if (cleaned) return; cleaned = true; if (remote) remote.input = null; try { await client?.send('Browser.close', {}, 2000); } catch {} client?.close(); setTimeout(() => { try { proc.kill(); } catch {} }, 1500); };
  try {
    let ver;
    // up to 60 s: on a small server the browser takes about 10 s to start
    for (let i = 0; i < 240 && !ver; i++) { await sleep(250); ver = await getJSON(`http://127.0.0.1:${port}/json/version`).catch(() => null); }
    if (!ver) throw new Error('The browser did not start.');
    client = cdp(ver.webSocketDebuggerUrl); await client.ready;
    if (prepare) {
      let pg;
      for (let i = 0; i < 120 && !pg; i++) {
        const r = await client.send('Target.getTargets', {}, 30000).catch(() => null);
        const P = (r?.targetInfos || []).filter(t => t.type === 'page' && !/^(edge|chrome):\/\//.test(t.url));
        pg = P.find(t => t.url === 'about:blank') || P[0];
        if (!pg) await sleep(500);
      }
      if (!pg) throw new Error('The browser did not open a page.');
      const sid = await prepare(client, pg);
      await client.send('Page.navigate', { url: startUrl }, 30000, sid);
    }
    const screen = remote && remoteScreen(client, remote);
    const deadline = Date.now() + (timeoutMs || (remote ? 10 * 60e3 : interactive ? 5 * 60e3 : 120e3));
    let last = '', since = Date.now();
    while (Date.now() < deadline) {
      if (remote?.cancelled) throw new Error('Sign-in was cancelled.');
      // a small server can be too busy to answer for a while (Excel loading, swapping): wait, don't give up
      let targetInfos;
      try { ({ targetInfos } = await client.send('Target.getTargets', {}, 30000)); }
      catch (e) { if (/closed/i.test(e.message)) throw e; onStatus('browser busy, waiting'); await sleep(1000); continue; }
      const pages = targetInfos.filter(t => t.type === 'page' && !/^(edge|chrome):\/\//.test(t.url));   // not the browser's own pages (sync prompts and the like)
      if (interactive && !pages.length) throw new Error('The sign-in window was closed.');
      if (screen) await screen.follow(pages).catch(() => {});
      const url = pages.map(p => p.url).find(u => signedIn.test(u)) || pages[0]?.url || '';
      if (url !== last) { last = url; since = Date.now(); onStatus(url.replace(/[?#].*$/, '')); }
      if (interactive) for (const pg of pages.filter(p => /^https:\/\/sts\.eursc\.eu\//.test(p.url))) await tickKeepSignedIn(client, pg.targetId);
      // a silent attempt that sits on a sign-in page won't get anywhere on its own
      if (!interactive && needsSignin?.test(url) && Date.now() - since > 15e3) break;
      if (signedIn.test(url) && collect) {
        const page = pages.find(p => p.url === url);
        const got = await collect(client, page).catch(e => { onStatus('read failed: ' + e.message); return null; });
        if (got === false && !interactive && Date.now() - since > 5e3) break;   // collect says: this is a sign-in page
        if (got != null && got !== false) { await cleanup(); return got; }
        await sleep(1000);
        continue;
      }
      if (signedIn.test(url)) {
        await sleep(800);
        const { cookies } = await client.send('Storage.getCookies');
        await cleanup();
        return cookies.filter(c => /(^|\.)sms\.eursc\.eu$/.test(c.domain)).map(c => ({ name: c.name, value: c.value }));
      }
      await sleep(700);
    }
    const e = new Error(interactive ? 'Sign-in timed out.' : collect ? 'Microsoft 365 needs you to sign in again.' : 'MySchool needs you to sign in with Microsoft again. Press "Connect MySchool" in Settings.');
    e.code = 'NEEDS_SIGNIN'; e.lastUrl = last.replace(/[?#].*$/, '');
    throw e;
  } finally { await cleanup(); }
}

module.exports = { getSchoolCookies, VIEW, sleep };

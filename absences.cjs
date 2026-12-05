// Teachers' daily absences: the school publishes them as a view-only Excel sheet embedded in SharePoint.
// SchoolOS opens that embedded view in its own browser (signed in to Microsoft 365 once, like MySchool) and reads
// the cells Excel Online sends to draw the table. It never downloads the file itself.
const { getSchoolCookies, sleep } = require('./edge-auth.cjs');

// the board for Luxembourg II (Students' Life page); other schools can set their own link with SCHOOLOS_ABSENCES_URL
const BOARD = process.env.SCHOOLOS_ABSENCES_URL || 'https://eursc.sharepoint.com/sites/mam-adm/_layouts/15/Doc.aspx?sourcedoc={f04eb4f1-c5c6-4fbe-8fdb-a797c36d4d3b}&action=embedview&wdAllowInteractivity=False&Item=%27Feuil1%27!A1%3AE50&wdHideGridlines=True';
const ON_SHAREPOINT = /^https:\/\/[a-z0-9-]+\.sharepoint\.com\//;
const MS_LOGIN = /^https:\/\/login\.(microsoftonline|live)\.com\//;
const CELLS = /officeapps\.live\.com\/.*\/(GetContentBundle|GetRangeContentJson)/;

// every {Row, Col, Text} cell anywhere in an Excel Online reply (some parts are JSON inside strings)
function cellsOf(body) {
  const out = [];
  const walk = o => {
    if (typeof o === 'string') { if (o[0] === '{' || o[0] === '[') try { walk(JSON.parse(o)); } catch {} }
    else if (o && typeof o === 'object') { if ('Row' in o && 'Col' in o && 'Text' in o) out.push(o); else for (const k in o) walk(o[k]); }
  };
  try { walk(JSON.parse(body)); } catch {}
  return out;
}

// dd/mm (year left out) → yyyy-mm-dd, picking the year that puts it closest to today
function isoDay(t, now = new Date()) {
  const m = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?$/.exec(String(t).trim()); if (!m) return null;
  const d = +m[1], mo = +m[2]; let y = m[3] ? +m[3] : now.getFullYear(); if (y < 100) y += 2000;
  if (!m[3]) { const t0 = Date.UTC(y, mo - 1, d), n = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()); if (t0 - n > 183 * 864e5) y--; else if (n - t0 > 183 * 864e5) y++; }
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// the sheet: NOMS | DATE | REMPLACANTS | LECONS | SALLES. A teacher's first row has the name and date; the rows
// under it (name left blank) are more lessons of the same teacher. "*" as substitute means no lesson details.
function parseBoard(cells, now = new Date()) {
  const grid = {};
  for (const c of cells) (grid[c.Row] ||= {})[c.Col] = String(c.Text ?? '').trim();
  const rows = Object.keys(grid).map(Number).sort((a, b) => a - b);
  const head = rows.find(r => Object.values(grid[r]).some(t => /^NOMS?$/i.test(t)));
  if (head == null) return null;
  const col = re => +(Object.entries(grid[head]).find(([, t]) => re.test(t)) || [-1])[0];
  const C = { who: col(/^NOMS?$/i), date: col(/^DATES?$/i), sub: col(/^REMPLA/i), lesson: col(/^LE[CÇ]ONS?$/i), room: col(/^SALLES?$/i) };
  const list = []; let cur = null;
  for (const r of rows.filter(r => r > head)) {
    const g = grid[r], v = k => C[k] >= 0 ? g[C[k]] || '' : '';
    if (!Object.values(g).some(Boolean)) continue;
    if (v('who')) cur = { teacher: v('who'), date: isoDay(v('date'), now) || cur?.date || null, lessons: [] };
    if (!cur) continue;
    if (v('who')) list.push(cur);
    const L = v('lesson'), sub = v('sub');
    if (L || (sub && sub !== '*')) {
      const m = /^P?(\d{1,2})\s*\/\s*(.+)$/i.exec(L);
      cur.lessons.push({ period: m ? +m[1] : null, course: (m ? m[2] : L).trim(), substitute: sub === '*' ? '' : sub, room: v('room') });
    }
  }
  return list;
}

// watches the board page from its very first load (no second load: a small server needs all its time for one) and
// catches the cells Excel Online sends to draw the table
function boardReader({ light = false } = {}) {
  let found = null, sid = null;
  const mine = new Set(), reqs = new Map();
  // a regular check needs only the data: skip pictures and fonts. While you sign in, the page stays complete.
  const BLOCK = ['*.png*', '*.jpg*', '*.jpeg*', '*.gif*', '*.svg*', '*.ico*', '*.woff*', '*.ttf*', '*.otf*'];
  const watch = async (client, s) => {
    await client.send('Network.enable', {}, 30000, s).catch(() => {});
    if (light) await client.send('Network.setBlockedURLs', { urls: BLOCK }, 30000, s).catch(() => {});
    await client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, 30000, s).catch(() => {});
  };
  return {
    async prepare(client, page) {
      ({ sessionId: sid } = await client.send('Target.attachToTarget', { targetId: page.targetId, flatten: true }, 30000));
      mine.add(sid);
      client.on('Target.attachedToTarget', async (p, parent) => {   // Excel's frame when it runs in its own process
        if (!mine.has(parent)) return;
        mine.add(p.sessionId);
        await watch(client, p.sessionId);
        client.send('Runtime.runIfWaitingForDebugger', {}, 30000, p.sessionId).catch(() => {});
      });
      client.on('Network.responseReceived', (p, s) => { if (mine.has(s) && CELLS.test(p.response.url)) reqs.set(p.requestId, s); });
      client.on('Network.loadingFinished', async (p, s) => {
        if (!reqs.has(p.requestId)) return;
        const r = await client.send('Network.getResponseBody', { requestId: p.requestId }, 60000, reqs.get(p.requestId)).catch(() => null);
        if (!r) return;
        const list = parseBoard(cellsOf(r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body));
        if (list && (!found || list.length >= found.length)) found = list;
      });
      await watch(client, sid);
      return sid;
    },
    // null: not yet · false: SharePoint's "Please sign in to view this file" page · a list: done
    async collect(client) {
      if (found) { await sleep(1500); return found; }   // a moment for a second, fuller block
      const look = await client.send('Runtime.evaluate', { expression: '({ href: location.href, ready: document.readyState, frame: !!document.querySelector("iframe") })', returnByValue: true }, 30000, sid).catch(() => null);
      const here = look?.result?.value;
      if (here && ON_SHAREPOINT.test(here.href) && !/Authenticate\.aspx/i.test(here.href) && here.ready === 'complete' && !here.frame) return false;
      return null;
    },
  };
}

/** @returns {Promise<Array<{teacher, date, lessons:[{period, course, substitute, room}]}>>} */
async function fetchAbsences({ edge, profileDir, interactive = false, remote = null, onStatus }) {
  // to sign in, start at SharePoint's own sign-in address: its "Please sign in" page uses a pop-up that a
  // streamed browser can't show. Afterwards Microsoft sends the browser on to the board.
  const signin = new URL('/_layouts/15/Authenticate.aspx?Source=' + encodeURIComponent(BOARD), BOARD).href;
  const r = boardReader({ light: !interactive });
  return getSchoolCookies({ edge, profileDir, interactive, remote, onStatus, startUrl: interactive ? signin : BOARD, signedIn: ON_SHAREPOINT, needsSignin: MS_LOGIN, prepare: r.prepare, collect: r.collect, timeoutMs: interactive ? undefined : 4 * 60e3 });
}

module.exports = { fetchAbsences, parseBoard, cellsOf, isoDay, BOARD };

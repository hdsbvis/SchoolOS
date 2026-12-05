// SchoolOS server.
// On a computer: http://127.0.0.1:4723, only reachable from that computer.
// On a server (SCHOOLOS_CLOUD=1): listens on $PORT for everyone, behind the SchoolOS password (cloud.cjs),
//   keeps its data in $SCHOOLOS_DATA and syncs by itself during the day. See docs/CLOUD.md.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { syncWith, syncReports, sessionFromCookies, courseLanguage } = require('./sync.cjs');
const { getSchoolCookies, VIEW } = require('./edge-auth.cjs');

const CLOUD = !!process.env.SCHOOLOS_CLOUD;
const PORT = +(CLOUD && process.env.PORT) || +process.env.SCHOOLOS_PORT || 4723;
const ROOT = __dirname;
const DIR = path.resolve(process.env.SCHOOLOS_DATA || ROOT);   // where everything personal is kept
fs.mkdirSync(DIR, { recursive: true });
const DATA = path.join(DIR, 'data.json');
const STATE = path.join(DIR, 'state.json');
const LOG = path.join(DIR, 'sync.log');
const GUIDES = CLOUD ? path.join(DIR, 'guides') : path.join(os.homedir(), 'Documents', 'SchoolOS Study Guides');
const EDGE = [process.env.SCHOOLOS_BROWSER, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(f => f && fs.existsSync(f));
const CLAUDE = [path.join(os.homedir(), '.local', 'bin', 'claude.exe')].find(f => fs.existsSync(f)) || 'claude';
const NO_SANDBOX = process.platform === 'win32' ? [] : ['--no-sandbox', '--disable-dev-shm-usage'];
fs.mkdirSync(GUIDES, { recursive: true });

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 1)); fs.renameSync(f + '.tmp', f); };
const log = m => { const line = `[${new Date().toISOString()}] ${m}\n`; fs.appendFileSync(LOG, line); process.stdout.write(line); };
let state = readJSON(STATE, { done: {}, guides: [], lastSync: null, lastError: null });
const saveState = () => writeJSON(STATE, state);
const C = CLOUD ? require('./cloud.cjs')({ DIR, log, readJSON, writeJSON }) : null;

/* ---------- secrets: Windows DPAPI (current user only) on a computer, AES with the SchoolOS password on a server ---------- */
function ps(script, input) {
  return new Promise((res, rej) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('close', c => c === 0 ? res(out.trim()) : rej(new Error(err || 'powershell failed')));
    p.stdin.end(input || '');
  });
}
const seal = async (file, text) => fs.writeFileSync(file, C ? C.seal(text) : await ps('$i=[Console]::In.ReadToEnd(); ConvertTo-SecureString $i -AsPlainText -Force | ConvertFrom-SecureString', text));
const unseal = async file => !fs.existsSync(file) ? null : C ? C.open(fs.readFileSync(file, 'utf8')) : ps(`$s = Get-Content -Raw '${file}' | ConvertTo-SecureString; [Net.NetworkCredential]::new('', $s).Password`);

/* ---------- sync ---------- */
const SYNC_PROFILE = path.join(DIR, 'myschool-profile');
const SESSION_FILE = path.join(DIR, 'session.json');
let syncing = null, syncMsg = '', lastTry = 0;
// the remote sign-in screen on a server: frames go to whoever has the sign-in open, taps and typing come back
const remote = { listeners: new Set(), last: null, input: null, cancelled: false,
  frame(data, meta) { this.last = { data, ...meta }; this.emit({ type: 'frame', data, ...meta }); },
  emit(ev) { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const r of this.listeners) try { r.write(line); } catch { this.listeners.delete(r); } } };
async function runSync(reason, interactive = false) {
  if (syncing) return syncing;
  syncing = (async () => { await null;
    try {
      if (!interactive && !state.connected) throw Object.assign(new Error('Connect MySchool in Settings to start syncing.'), { code: 'NEEDS_SIGNIN' });
      log(`sync start (${reason})`); lastTry = Date.now();
      syncMsg = interactive ? 'Waiting for you to sign in…' : 'Signing in to MySchool…';
      let session = null;
      const saved = !interactive && readJSON(SESSION_FILE, null);
      if (saved) { try { session = await sessionFromCookies(saved); log('  reused saved MySchool session'); } catch { log('  saved session expired'); } }
      if (!session) {
        if (interactive && CLOUD) { remote.cancelled = false; remote.last = null; }
        let cookies;
        if (absBrowser) await absBrowser.catch(() => {});   // one browser at a time
        try { cookies = await getSchoolCookies({ edge: EDGE, profileDir: SYNC_PROFILE, interactive, remote: interactive && CLOUD ? remote : null, onStatus: u => log('  page: ' + u) }); }
        finally { if (interactive && CLOUD) remote.emit({ type: 'end' }); }
        session = await sessionFromCookies(cookies);
        writeJSON(SESSION_FILE, cookies);
      }
      state.connected = true; state.needsSignin = false; saveState();
      const data = await syncWith(session, m => { syncMsg = m; });
      const old = readJSON(DATA, null);
      if (!data.assignments.length && old?.assignments?.length) { // never wipe known work because one page failed to parse
        log('  no graded work found this time, keeping the previous list');
        Object.assign(data, { courses: old.courses, assignments: old.assignments, grades: old.grades });
      }
      if (old && old.diary?.length) { // mark what appeared since the last real sync
        const known = new Set((old.assignments || []).map(a => a.id));
        data.assignments.forEach(a => { if (!known.has(a.id)) a.isNew = true; });
        const knownG = new Set((old.grades || []).map(g => g.id + g.grade));
        data.grades.forEach(g => { if (!knownG.has(g.id + g.grade)) g.isNew = true; });
      }
      if (!data.timetable?.length && old?.timetable?.length) data.timetable = old.timetable; // keep the timetable if it could not be read this time
      if (old && old.diary?.length) try { X.markChanges(data, old); } catch (e) { log('timetable compare failed: ' + e.message); }
      writeJSON(DATA, data);
      if (old && old.diary?.length) try { X.afterSync(data); } catch (e) { log('notify failed: ' + e.message); }
      state.lastSync = data.updated; state.lastError = null; saveState();
      log(`sync ok: ${data.assignments.length} assignments, ${data.grades.length} grades, ${data.diary.length} diary entries`);
      try { await refreshRecords(session); } catch (e) { log('reports skipped: ' + e.message); }
    } catch (e) {
      if (e.code === 'NEEDS_SIGNIN' && state.connected) state.needsSignin = true;
      if (e.debugHtml) { fs.writeFileSync(path.join(DIR, 'debug-page.html'), e.debugHtml); log('  saved page for debugging: ' + e.debugUrl); }
      state.lastError = e.message; saveState(); log('sync failed: ' + e.message + (e.lastUrl ? ' (stopped at ' + e.lastUrl + ')' : ''));
    } finally { syncing = null; syncMsg = ''; }
  })();
  return syncing;
}
const stale = () => !state.lastSync || Date.now() - new Date(state.lastSync) > 20 * 3600e3;

/* ---------- teachers' absences (the school's board on SharePoint, needs a Microsoft 365 sign-in) ---------- */
const ABS = require('./absences.cjs');
const ABS_FILE = path.join(DIR, 'absences.json'), ABS_PROFILE = path.join(DIR, 'absences-profile');
let absBusy = null, absBrowser = null;
const absState = () => (state.absences ||= {});
async function refreshAbsences(reason, interactive = false) {
  if (absBusy) return absBusy;
  absBusy = (async () => { await null;
    const st = absState();
    try {
      if (!interactive && !st.connected) return;
      while (syncing) await syncing;   // one browser at a time (a small server has little memory)
      log(`absences (${reason})`); st.lastTry = Date.now();
      if (interactive && CLOUD) { remote.cancelled = false; remote.last = null; }
      let list;
      try { list = await (absBrowser = ABS.fetchAbsences({ edge: EDGE, profileDir: ABS_PROFILE, interactive, remote: interactive && CLOUD ? remote : null, onStatus: u => log('  page: ' + u) })); }
      finally { absBrowser = null; if (interactive && CLOUD) remote.emit({ type: 'end' }); }
      writeJSON(ABS_FILE, { updated: new Date().toISOString(), list });
      Object.assign(st, { connected: true, needsSignin: false, lastError: null, updated: new Date().toISOString() });
      notifyAbsences(list);
      log(`absences ok: ${list.length} teachers`);
    } catch (e) {
      Object.assign(st, { lastError: e.message, needsSignin: e.code === 'NEEDS_SIGNIN' && !!st.connected });
      log('absences failed: ' + e.message + (e.lastUrl ? ' (stopped at ' + e.lastUrl + ')' : ''));
    } finally { saveState(); absBusy = null; }
  })();
  return absBusy;
}
// a notice once per lesson of yours that has a teacher away (today or later)
function notifyAbsences(list) {
  const st = absState(), courses = readJSON(DATA, {}).courses || {}, today = new Date().toLocaleDateString('sv');
  const seen = new Set((st.notified || []).filter(k => k.slice(0, 10) >= today));
  const fresh = [];
  for (const t of list) for (const l of t.lessons) {
    const k = `${t.date}|${l.course}|${l.period}`;
    if (!t.date || t.date < today || !courses[l.course] || seen.has(k)) continue;
    seen.add(k); fresh.push({ ...l, date: t.date, subject: courses[l.course].subject || l.course });
  }
  st.notified = [...seen].slice(-200);
  if (!fresh.length) return;
  const day = d => d === today ? 'today' : new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'long' });
  const line = l => `${l.subject}, period ${l.period ?? '?'} ${day(l.date)}${l.substitute ? ' · substitute' : ''}${l.room ? ' · room ' + l.room : ''}`;
  try { X.notify(fresh.length === 1 ? `Teacher absent: ${fresh[0].subject}` : `${fresh.length} of your lessons have a teacher absent`, fresh.slice(0, 4).map(line).join(' · ')); } catch (e) { log('notify failed: ' + e.message); }
}
// weekdays: every hour 06–18; otherwise every 4 hours 08–21 (the board for Monday goes up over the weekend)
const absDue = () => {
  const st = absState(), d = new Date(), h = d.getHours(), wk = d.getDay() > 0 && d.getDay() < 6;
  if (!st.connected || st.needsSignin || absBusy || Date.now() - (st.lastTry || 0) < 20 * 60e3) return false;
  return wk ? h >= 6 && h < 19 && Date.now() - new Date(st.updated || 0) > 55 * 60e3 : h >= 8 && h < 22 && Date.now() - new Date(st.updated || 0) > 4 * 3600e3;
};

/* ---------- AI study guides ---------- */
const jobs = {};
const slug = s => s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 50);
function buildPrompt(a, data, mode, language, extra) {
  const c = data.courses?.[a.course] || {};
  const recent = (data.diary || []).filter(e => e.course === a.course && e.date <= a.due && e.notes)
    .sort((x, y) => y.date.localeCompare(x.date)).slice(0, 12)
    .map(e => `- ${e.date}: ${e.notes.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
  const pastGrades = (data.grades || []).filter(g => g.course === a.course).map(g => `${g.title}: ${g.grade}/10`).join('; ');
  const task = mode === 'solve'
    ? `Help the student complete this task. Work through it fully: explain the approach, then give a complete worked solution / model answer the student can learn from and check their own work against. Where the task needs the student's own book page or worksheet that you can't see, explain how to solve that type of exercise with 3-5 fully worked examples of the same kind.`
    : `Create a complete LEARNING GUIDE the student can study from to ace this ${a.type.toLowerCase()}. Include: (1) a one-paragraph "what this is about", (2) the key concepts explained clearly with examples, (3) formulas / vocabulary / dates / definitions as a compact cheat-sheet table, (4) common mistakes to avoid, (5) 8-12 practice questions of increasing difficulty, then (6) an answer key with short explanations, (7) a 3-day study plan up to the due date.`;
  const yr = (String(data.className || a.course).match(/S(d)/) || [, '5'])[1];
  return `You are an excellent, encouraging tutor for a Secondary ${yr} (S${yr}, about ${+yr + 10}-${+yr + 11} years old) student at the European School ${data.school || 'Luxembourg II'}.

ASSIGNMENT
Subject: ${a.subject} (course ${a.course})
Title: ${a.title}
Type: ${a.type}
Due: ${a.due}
Teacher: ${c.teacher || 'unknown'}
${a.details ? 'Teacher instructions: ' + a.details.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 2500) : ''}

COURSE SYLLABUS (from the school): ${(c.description || 'not provided').slice(0, 1800)}

WHAT WAS COVERED IN RECENT LESSONS (course diary, newest first):
${recent || '- not available'}

Student's previous marks in this course: ${pastGrades || 'none yet'}

TASK
${task}
${extra ? '\nExtra request from the student: ' + extra : ''}

Write in ${language}. Use the terminology the course uses (the course is taught in ${courseLanguage(a.course)}).
Base the content on the syllabus and recent lessons above; if the topic is ambiguous, cover the most likely topics for this course and year (course code ${a.course}; the leading S1–S7 is the secondary year).

OUTPUT FORMAT — VERY IMPORTANT
Reply with ONLY an HTML fragment (no <html>, <head>, <body>, no markdown, no code fences). Allowed tags: h1, h2, h3, p, ul, ol, li, strong, em, table, thead, tbody, tr, th, td, blockquote, code, hr, div. Start with a single <h1> title. You may use <div class="box">…</div> for key-idea callouts and <div class="tip">…</div> for tips. Put the answer key under an <h2> containing the word "Answer" or "Lösung" or "Solution". Use math as plain text/unicode (e.g. x², √, ≤).`;
}
const guideCss = `@page{size:A4;margin:18mm 16mm}*{box-sizing:border-box}body{font-family:"SF Pro Text",-apple-system,"Segoe UI Variable Text","Segoe UI",Inter,sans-serif;color:#1d1d1f;font-size:11pt;line-height:1.55;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.cover{border-radius:14px;padding:22px 26px;margin-bottom:22px;background:linear-gradient(135deg,#000,#2c2c2e 70%,#48484a);color:#fff}
.cover .k{font-size:9pt;letter-spacing:.14em;text-transform:uppercase;opacity:.65}.cover .m{opacity:.75;font-size:10pt;margin-top:6px}
h1{font-size:24pt;letter-spacing:-.02em;margin:6px 0 0;line-height:1.15}.content>h1:first-child{display:none}
h2{font-size:15pt;margin:26px 0 8px;padding-bottom:6px;border-bottom:1px solid #e5e5ea;letter-spacing:-.01em;break-after:avoid}h3{font-size:12pt;margin:18px 0 6px;break-after:avoid}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:10pt;break-inside:avoid}th,td{border:1px solid #e5e5ea;padding:6px 9px;text-align:left;vertical-align:top}th{background:#f5f5f7}
.box{background:#f5f5f7;border-left:3px solid #1d1d1f;border-radius:8px;padding:10px 14px;margin:12px 0;break-inside:avoid}.tip{background:#fffbe6;border-left:3px solid #e6b400;border-radius:8px;padding:10px 14px;margin:12px 0;break-inside:avoid}
blockquote{margin:10px 0;padding:6px 14px;border-left:3px solid #c7c7cc;color:#3a3a3c}code{background:#f2f2f7;padding:1px 5px;border-radius:4px}li{margin:3px 0}
.foot{margin-top:30px;color:#8e8e93;font-size:8.5pt;border-top:1px solid #e5e5ea;padding-top:8px}`;
function cleanFragment(s) {
  s = s.replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '');
  const i = s.indexOf('<'); if (i > 0) s = s.slice(i);
  return s.replace(/<(script|style|iframe)[\s\S]*?<\/\1>/gi, '').replace(/\son\w+="[^"]*"/gi, '');
}
function startJob(a, data, mode, language, extra) {
  const id = Date.now().toString(36);
  const job = jobs[id] = { id, assignmentId: a.id, title: a.title, subject: a.subject, mode, status: 'thinking', started: Date.now(), chars: 0 };
  const prompt = buildPrompt(a, data, mode, language, extra);
  (async () => {
    let out;
    try {
      out = await generate(prompt, job);
    } catch (e) { job.status = 'error'; job.error = String(e.message || e).slice(0, 400); log(`ai failed (${job.engine}): ${job.error}`); return; }
    try {
      job.status = 'pdf';
      const base = `${a.due} ${slug(a.subject)} - ${slug(a.title)}${mode === 'solve' ? ' (help)' : ''}`;
      const htmlFile = path.join(GUIDES, base + '.html'), pdfFile = path.join(GUIDES, base + '.pdf');
      const c = data.courses?.[a.course] || {};
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${base}</title><style>${guideCss}</style></head><body>
<div class="cover"><div class="k">${mode === 'solve' ? 'Task help' : 'Learning guide'} · ${a.subject}</div><h1>${(cleanFragment(out).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [, a.title])[1]}</h1>
<div class="m">${a.type} · due ${new Date(a.due).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${c.teacher ? ' · ' + c.teacher : ''}</div></div>
<div class="content">${cleanFragment(out)}</div><div class="foot">Generated by SchoolOS with Claude on ${new Date().toLocaleString('en-GB')}. Double-check against your class notes.</div></body></html>`;
      fs.writeFileSync(htmlFile, html);
      await new Promise(r => execFile(EDGE, ['--headless=new', '--disable-gpu', ...NO_SANDBOX, '--no-pdf-header-footer', `--user-data-dir=${path.join(DIR, 'pdf-profile')}`, `--print-to-pdf=${pdfFile}`, pathToFileURL(htmlFile).href], { windowsHide: true, timeout: 90000 }, () => r()));
      const g = { id, assignmentId: a.id, title: a.title, subject: a.subject, mode, due: a.due, created: new Date().toISOString(), html: path.basename(htmlFile), pdf: fs.existsSync(pdfFile) ? path.basename(pdfFile) : null };
      state.guides = [g, ...state.guides.filter(x => x.html !== g.html)]; saveState();
      Object.assign(job, { status: 'done', guide: g });
      log('ai guide created: ' + base);
    } catch (e) { job.status = 'error'; job.error = e.message; }
  })();
  return job;
}

// Engine 1: Anthropic API key saved in Settings (streams, so progress is live)
const API_KEY_FILE = path.join(DIR, 'apikey.secret');
const saveApiKey = k => seal(API_KEY_FILE, k);
const loadApiKey = () => unseal(API_KEY_FILE);
async function generateWithApi(apiKey, prompt, job) {
  const Anthropic = require('@anthropic-ai/sdk').default;
  const client = new Anthropic({ apiKey, baseURL: 'https://api.anthropic.com' }); // never send the key to a gateway set in the environment
  const stream = client.beta.messages.stream({
    model: 'claude-opus-5-5',
    max_tokens: 64000,
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // if a safety classifier declines, the API retries on a fallback model
    messages: [{ role: 'user', content: prompt }],
  });
  job.text = '';
  stream.on('text', d => { job.text += d; job.chars = job.text.length; job.status = 'writing'; });
  let msg;
  try { msg = await stream.finalMessage(); }
  catch (e) {
    if (e.status === 401) throw new Error('Your Anthropic API key was rejected. Check it in Settings.');
    if (e.status === 429) throw new Error('Rate limited by the Anthropic API. Try again in a minute.');
    if (e.status === 402 || /credit/i.test(e.message)) throw new Error('Your Anthropic account has no credit left.');
    throw e;
  }
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request' + (msg.stop_details?.explanation ? ': ' + msg.stop_details.explanation : '.'));
  return msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
}

// Engine 2: the Claude Code CLI on this computer (uses your Claude login)
// Runs with the Claude login only (--setting-sources project skips personal settings such as a custom
// model or gateway, which don't work when another program calls Claude).
function runCli(prompt, { timeoutMs = 6 * 60e3, onData = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE)/i.test(k)));
    fs.mkdirSync(GUIDES, { recursive: true });
    // stream-json + partial messages gives the text as it is written (for the live preview)
    const p = spawn(CLAUDE, ['-p', '--setting-sources', 'project', '--model', 'claude-opus-5-5', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'], { cwd: GUIDES, windowsHide: true, env });
    let buf = '', text = '', result = null, isError = false, err = '';
    const killer = setTimeout(() => { err += '\nTimed out.'; p.kill(); }, timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.type === 'stream_event' && j.event?.type === 'content_block_delta' && j.event.delta?.type === 'text_delta') { text += j.event.delta.text; onData(text); }
        else if (j.type === 'result') { result = typeof j.result === 'string' ? j.result : ''; isError = !!j.is_error; }
      }
    });
    p.stderr.on('data', d => err += d);
    p.on('error', e => { clearTimeout(killer); reject(new Error('Could not start Claude: ' + e.message)); });
    p.on('close', code => {
      clearTimeout(killer);
      const out = result || text;
      if (code === 0 && !isError && out.trim()) return resolve(out);
      const msg = ((isError && result) || err.trim() || buf.trim() || 'exit ' + code);
      if (/oauth|authenticat|log ?in|401|credential|expired/i.test(msg)) return reject(Object.assign(new Error('Your Claude login on this computer has expired. Open a terminal, run "claude", type /login and sign in, then press "Check again" in Settings.'), { code: 'CLI_LOGIN' }));
      reject(new Error('The Claude app on this computer could not answer (' + msg.slice(0, 200) + ').'));
    });
    p.stdin.end(prompt);
  });
}

// cached engine check so Settings shows whether the local Claude actually works
const cli = { state: 'unknown', error: '', checkedAt: null, running: null };
function checkCli() {
  if (cli.running) return cli.running;
  if (CLAUDE === 'claude') { Object.assign(cli, { state: 'missing', error: 'Claude Code is not installed on this computer.' }); return Promise.resolve(); }
  cli.state = 'checking';
  cli.running = runCli('Reply with exactly: OK', { timeoutMs: 90e3 })
    .then(() => { Object.assign(cli, { state: 'ready', error: '' }); setTimeout(maybeSummary, 1000); })
    .catch(e => Object.assign(cli, { state: e.code === 'CLI_LOGIN' ? 'signed-out' : 'error', error: e.message }))
    .finally(() => { cli.checkedAt = new Date().toISOString(); cli.running = null; log('ai engine check: ' + cli.state); });
  return cli.running;
}

function generateWithCli(prompt, job) {
  return runCli(prompt, { timeoutMs: 12 * 60e3, onData: out => { job.text = out; job.chars = out.length; job.status = 'writing'; } })
    .then(out => { if (cli.state !== 'ready') Object.assign(cli, { state: 'ready', error: '' }); return out; })
    .catch(e => { if (e.code === 'CLI_LOGIN') Object.assign(cli, { state: 'signed-out', error: e.message }); throw e; });
}

// whichever engine is available: API key first, else the Claude app on this computer
async function generate(prompt, job) {
  const key = await loadApiKey();
  job.engine = key ? 'api' : 'cli';
  const out = key ? await generateWithApi(key, prompt, job) : await generateWithCli(prompt, job);
  if (!out.trim()) throw new Error('Claude returned an empty answer.');
  return out;
}
const engineAvailable = () => fs.existsSync(API_KEY_FILE) || cli.state === 'ready';

/* ---------- term reports + teacher feedback summary ---------- */
const RECORDS = path.join(DIR, 'records.json');
const REPORTS_DIR = path.join(DIR, 'reports');
let summaryJob = null;
function summaryPrompt(rec, data) {
  const fmtGrades = (r, s) => r.kind === 'interim' ? `mark ${s.grades.mark ?? '–'}` : Object.entries(s.grades).map(([k, v]) => `${k} ${v}`).join(', ');
  const blocks = [...rec.reports].reverse().map(r => {
    const head = `### ${r.year} · ${r.term} · class ${r.className || '?'}${r.classTeacher ? ' · class teacher ' + r.classTeacher : ''}${r.decision ? ' · promoted to ' + r.decision : ''}`;
    if (r.kind === 'primary') return head + '\n' + (r.notes || []).map(n => `- ${n.section} (${n.label}): ${n.text}`).join('\n');
    return head + '\n' + (r.subjects || []).map(s => `- ${s.name} — ${s.teacher || 'teacher ?'} — ${fmtGrades(r, s)}${s.comment ? ' — "' + s.comment + '"' : ''}`).join('\n');
  }).join('\n\n');
  return `Below are all of a student's school reports at the European School ${data?.school || 'Luxembourg II'}, oldest first: primary school (P1-P5, skill ratings "+" to "++++" with written remarks) and secondary school (S1-S7). In secondary, semester reports give A (class work), B (exam) and the year mark; interim (autumn/spring) reports give one mark. From S4 marks are 0-10 (pass 5); in S1-S3 marks are letters A (best) to FX (fail). Comments are in German, English or French.

The student is ${data?.studentFull || 'the student'}, now in ${data?.className || 'S5'}. Write a summary FOR THE STUDENT of what their teachers have thought of them over the years. Be honest and specific, warm but not flattering. Include:
1. A short overall portrait (3-4 sentences): what teachers consistently say.
2. "What teachers praise": recurring strengths, with 3-5 short quotes (original language, English translation in brackets) and the year.
3. "What teachers keep asking for": recurring advice / weaknesses, with quotes and years. Say whether each has improved over time.
4. "Subject by subject": a table with columns Subject | Trend in marks | What teachers say (one line each), for current subjects.
5. "How it changed over the years": primary → lower secondary → now, in a few sentences.
6. "Three things to focus on this year", concrete and practical, based on the most recent reports.

Write in English. Reply with ONLY an HTML fragment (no <html>, <head>, <body>, no markdown fences). Allowed tags: h2, h3, p, ul, ol, li, strong, em, table, thead, tbody, tr, th, td, blockquote, div. Use <div class="box">…</div> for the overall portrait. Do not add a top-level title.

REPORTS
${blocks}`;
}
function startSummary(reason) {
  if (summaryJob && !['done', 'error'].includes(summaryJob.status)) return summaryJob;
  const rec = readJSON(RECORDS, null);
  if (!rec?.reports?.length) throw new Error('No term reports synced yet.');
  const id = 'summary-' + Date.now().toString(36);
  const job = summaryJob = jobs[id] = { id, kind: 'summary', title: 'What my teachers think', subject: 'All school years', mode: 'summary', status: 'thinking', started: Date.now(), chars: 0 };
  log(`teacher summary start (${reason})`);
  (async () => {
    try {
      const out = await generate(summaryPrompt(rec, readJSON(DATA, {})), job);
      const fresh = readJSON(RECORDS, rec);
      fresh.summary = { html: cleanFragment(out), created: new Date().toISOString(), basedOn: rec.reports.map(r => r.id), engine: job.engine };
      writeJSON(RECORDS, fresh);
      job.status = 'done'; log('teacher summary done');
    } catch (e) { job.status = 'error'; job.error = String(e.message || e).slice(0, 400); log('teacher summary failed: ' + job.error); }
  })();
  return job;
}
async function refreshRecords(session) {
  const rec = await syncReports(session, REPORTS_DIR, m => { syncMsg = m; });
  const old = readJSON(RECORDS, {});
  rec.summary = old.summary || null;
  writeJSON(RECORDS, rec);
  log(`reports ok: ${rec.reports.length} term reports`);
  maybeSummary();
}
// write the teacher summary when it is missing or new reports arrived, as soon as an engine works
function maybeSummary() {
  const rec = readJSON(RECORDS, null);
  if (!rec?.reports?.length || !engineAvailable()) return;
  if (!rec.summary || rec.summary.basedOn?.join() !== rec.reports.map(r => r.id).join()) startSummary(rec.summary ? 'new report' : 'first time');
}

/* ---------- http ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
// ---------- desktop apps ----------
// tools\appscan.exe lists the desktop shortcuts with their icons; only those exact files can be opened.
const APPSCAN = path.join(ROOT, 'tools', 'appscan.exe');
let apps = { at: 0, list: [] }, appsScan = null;
function scanApps(force) {
  if (CLOUD || process.platform !== 'win32') return Promise.resolve([]);   // no desktop on a server
  if (!force && Date.now() - apps.at < 30000) return Promise.resolve(apps.list);
  if (appsScan) return appsScan;
  appsScan = new Promise(resolve => {
    execFile(APPSCAN, [], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 30000, encoding: 'utf8' }, (err, out) => {
      appsScan = null;
      if (err) { log('app scan failed: ' + err.message); return resolve(apps.list); }
      try {
        const list = JSON.parse(out).map(a => ({ ...a, id: require('crypto').createHash('sha1').update(a.path.toLowerCase()).digest('hex').slice(0, 12) }));
        list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        // SCHOOLOS_APPS_ONLY="Google Chrome,Steam": show only these (used for the demo screenshots)
        const only = (process.env.SCHOOLOS_APPS_ONLY || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        apps = { at: Date.now(), list: only.length ? list.filter(a => only.includes(a.name.toLowerCase())) : list };
      } catch (e) { log('app scan parse failed: ' + e.message); }
      resolve(apps.list);
    });
  });
  return appsScan;
}
function openApp(a) {
  // explorer opens .lnk / .url / .exe exactly like a double-click on the desktop
  spawn('explorer.exe', [a.path], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

const readBody = req => new Promise(r => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
function serveFile(res, file, dir) {
  const f = path.resolve(dir, file);
  if (!f.startsWith(path.resolve(dir)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, { error: 'not found' });
  send(res, 200, fs.readFileSync(f), MIME[path.extname(f).toLowerCase()] || 'application/octet-stream');
}

// on a computer only SchoolOS's own pages may change things; on a server, only pages from the same address
const foreign = req => !!req.headers.origin && (C ? !C.sameOrigin(req) : !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(req.headers.origin));
const X = require('./extras.cjs')({ ROOT, DIR, CLOUD, foreign, push: C?.push, state, saveState, log, generate, jobs, readJSON, writeJSON, DATA, send, readBody, engineAvailable, courseLanguage });

const server = http.createServer(async (req, res) => {
  // on a computer: only accept requests addressed to this machine (blocks DNS-rebinding)
  if (!CLOUD && !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) return send(res, 403, { error: 'forbidden' });
  const u = new URL(req.url, 'http://127.0.0.1'); let p;
  try { p = decodeURIComponent(u.pathname); } catch { return send(res, 400, { error: 'bad address' }); }
  try {
    if (req.method === 'POST' && foreign(req)) return send(res, 403, { error: 'forbidden' });
    if (C && await C.gate(req, res, p)) return;
    if (C && p.startsWith('/api/push/') && await C.route(req, res, p, send, readBody)) return;
    if (p.startsWith('/api/') && await X.route(req, res, u, p)) return;
    if (p === '/api/signin/view' && CLOUD) {   // the remote sign-in screen (server only)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`data: ${JSON.stringify({ type: 'hello', active: !!remote.input, view: VIEW })}\n\n`);
      if (remote.last && remote.input) res.write(`data: ${JSON.stringify({ type: 'frame', ...remote.last })}\n\n`);
      remote.listeners.add(res); const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20e3);
      req.on('close', () => { remote.listeners.delete(res); clearInterval(ping); });
      return;
    }
    if (p === '/api/signin/input' && CLOUD && req.method === 'POST') { const b = await readBody(req); try { await remote.input?.(b); } catch {} return send(res, 200, { ok: !!remote.input }); }
    if (p === '/api/signin/cancel' && CLOUD && req.method === 'POST') { remote.cancelled = true; return send(res, 200, { ok: true }); }
    if (p === '/api/profile' && req.method === 'POST') {
      // first-run setup: the name SchoolOS greets you with, and whether setup is finished
      const b = await readBody(req);
      state.profile = state.profile || {};
      if (typeof b.name === 'string') state.profile.name = b.name.replace(/[<>]/g, '').trim().slice(0, 40);
      if (typeof b.setupDone === 'boolean') state.profile.setupDone = b.setupDone;
      if (typeof b.school === 'string') state.profile.school = b.school.replace(/[<>]/g, '').trim().slice(0, 40);
      saveState();
      return send(res, 200, { ok: true, profile: state.profile });
    }
    if (p === '/api/prefs' && req.method === 'GET') return send(res, 200, state.prefs || {});
    if (p === '/api/prefs' && req.method === 'POST') {
      // look-and-feel settings only: short strings, numbers and booleans
      const b = await readBody(req), prefs = {};
      for (const [k, v] of Object.entries(b).slice(0, 60)) {
        if (!/^[a-zA-Z]{1,24}$/.test(k)) continue;
        if (typeof v === 'boolean' || (typeof v === 'number' && isFinite(v))) prefs[k] = v;
        else if (typeof v === 'string' && v.length <= 40) prefs[k] = v;
      }
      state.prefs = prefs; saveState();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/apps') {
      const list = await scanApps(u.searchParams.has('refresh'));
      return send(res, 200, list.map(({ id, name, icon }) => ({ id, name, icon })));
    }
    if (p === '/api/apps/open' && req.method === 'POST') {
      const b = await readBody(req), a = (await scanApps(false)).find(x => x.id === b.id);
      if (!a || !fs.existsSync(a.path)) return send(res, 404, { error: 'That app is no longer on your desktop' });
      openApp(a); log('opened app: ' + a.name);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/data') return send(res, 200, { ...readJSON(DATA, { assignments: [], grades: [], courses: {}, diary: [] }), done: state.done });
    if (p === '/api/status') return send(res, 200, { syncing: !!syncing, syncMsg, lastSync: state.lastSync, lastError: state.lastError, hasLogin: !!state.connected, needsSignin: !!state.needsSignin, hasApiKey: fs.existsSync(API_KEY_FILE), guidesDir: CLOUD ? 'On your SchoolOS server' : GUIDES, cloud: CLOUD, claude: CLAUDE !== 'claude', cli: { state: cli.state, error: cli.error, checkedAt: cli.checkedAt }, ...X.statusInfo(), profile: { name: state.profile?.name || '', school: state.profile?.school || '', setupDone: state.profile ? !!state.profile.setupDone : !!state.connected } });
    if (p === '/api/ai/check' && req.method === 'POST') { checkCli(); return send(res, 200, { ok: true }); }
    if (p === '/api/sync' && req.method === 'POST') { runSync('manual'); return send(res, 202, { ok: true }); }
    if (p === '/api/absences' && req.method === 'GET') { const st = absState(); return send(res, 200, { ...readJSON(ABS_FILE, { list: [] }), connected: !!st.connected, needsSignin: !!st.needsSignin, lastError: st.lastError || null, busy: !!absBusy }); }
    if (p === '/api/absences/refresh' && req.method === 'POST') { refreshAbsences('manual'); return send(res, 202, { ok: true }); }
    if (p === '/api/absences/connect' && req.method === 'POST') {
      if (absBusy || (CLOUD && syncing)) return send(res, 409, { error: 'SchoolOS is busy right now. Try again in a minute.' });
      refreshAbsences('connect', true); return send(res, 200, { ok: true, remote: CLOUD });
    }
    if (p === '/api/absences/disconnect' && req.method === 'POST') {
      state.absences = {}; saveState();
      try { fs.rmSync(ABS_PROFILE, { recursive: true, force: true }); fs.rmSync(ABS_FILE, { force: true }); } catch {}
      return send(res, 200, { ok: true });
    }
    if (p === '/api/connect' && req.method === 'POST') {
      if (syncing) return send(res, 409, { error: 'A sync is already running.' });
      if (CLOUD && absBusy) return send(res, 409, { error: 'SchoolOS is reading the absence board. Try again in a minute.' });
      runSync('connect', true); return send(res, 200, { ok: true, remote: CLOUD });
    }
    if (p === '/api/disconnect' && req.method === 'POST') {
      state.connected = false; state.needsSignin = false; saveState();
      try { fs.rmSync(SYNC_PROFILE, { recursive: true, force: true }); fs.rmSync(SESSION_FILE, { force: true }); } catch {}
      return send(res, 200, { ok: true });
    }
    if (p === '/api/done' && req.method === 'POST') { const b = await readBody(req); if (b.done) state.done[b.id] = true; else delete state.done[b.id]; saveState(); return send(res, 200, { ok: true }); }
    if (p === '/api/ai' && req.method === 'POST') {
      const b = await readBody(req), data = readJSON(DATA, {});
      const a = (data.assignments || []).find(x => x.id === b.id);
      if (!a) return send(res, 404, { error: 'Assignment not found' });
      return send(res, 200, startJob(a, data, b.mode === 'solve' ? 'solve' : 'learn', b.language || courseLanguage(a.course), (b.extra || '').slice(0, 1000)));
    }
    if (p === '/api/ai/prompt') {
      const data = readJSON(DATA, {}), a = (data.assignments || []).find(x => x.id === u.searchParams.get('id'));
      if (!a) return send(res, 404, { error: 'Assignment not found' });
      const mode = u.searchParams.get('mode') === 'solve' ? 'solve' : 'learn';
      const prompt = buildPrompt(a, data, mode, u.searchParams.get('language') || courseLanguage(a.course), (u.searchParams.get('extra') || '').slice(0, 1000))
        .replace(/OUTPUT FORMAT — VERY IMPORTANT[\s\S]*$/, 'Format it nicely with headings, tables and bullet points so I can export it as a PDF.');
      return send(res, 200, { prompt });
    }
    if (p === '/api/apikey' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.key) { try { fs.unlinkSync(API_KEY_FILE); } catch {} return send(res, 200, { ok: true }); }
      if (!/^sk-ant-/.test(b.key.trim())) return send(res, 400, { error: 'That does not look like an Anthropic API key (sk-ant-…).' });
      await saveApiKey(b.key.trim()); return send(res, 200, { ok: true });
    }
    if (p === '/api/ai/jobs') return send(res, 200, { jobs: Object.values(jobs).map(({ text, ...j }) => ({ ...j, elapsed: Math.round((Date.now() - j.started) / 1000) })), guides: state.guides });
    if (p === '/api/ai/preview') { // live preview of a guide/summary while Claude writes it
      const j = jobs[u.searchParams.get('id')];
      if (!j) return send(res, 404, { error: 'No such job' });
      return send(res, 200, { status: j.status, chars: j.chars || 0, engine: j.engine, error: j.error, html: cleanFragment(j.text || ''), css: u.searchParams.has('css') ? guideCss : undefined });
    }
    if (p === '/api/records') {
      const rec = readJSON(RECORDS, { reports: [], summary: null });
      const ids = rec.reports.map(r => r.id).join();
      return send(res, 200, { ...rec, summaryOutdated: !!rec.summary && rec.summary.basedOn?.join() !== ids, summaryJob: summaryJob && { id: summaryJob.id, status: summaryJob.status, error: summaryJob.error }, engine: engineAvailable() });
    }
    if (p === '/api/records/summary' && req.method === 'POST') {
      if (!engineAvailable()) return send(res, 400, { error: 'No AI engine is working yet. Check Settings › AI engine.' });
      return send(res, 200, startSummary('manual'));
    }
    if (/^\/reports\/\d+\.pdf$/.test(p)) return serveFile(res, p.slice(9), REPORTS_DIR);
    if (p === '/api/guides/delete' && req.method === 'POST') {
      const b = await readBody(req), g = state.guides.find(x => x.id === b.id);
      if (g) { for (const f of [g.html, g.pdf].filter(Boolean)) try { fs.unlinkSync(path.join(GUIDES, f)); } catch {} state.guides = state.guides.filter(x => x !== g); saveState(); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/open-folder' && req.method === 'POST' && !CLOUD) { spawn('explorer.exe', [GUIDES], { detached: true }); return send(res, 200, { ok: true }); }
    if (p.startsWith('/guides/')) return serveFile(res, p.slice(8), GUIDES);
    return serveFile(res, p === '/' ? 'index.html' : p.slice(1), path.join(ROOT, 'app'));
  } catch (e) { log('error ' + e.stack); send(res, 500, { error: e.message }); }
});

if (process.argv.includes('--sync-only')) {
  // if the app server is already running, let it do the sync so its state stays consistent
  fetch(`http://127.0.0.1:${PORT}/api/sync`, { method: 'POST' })
    .then(() => process.exit(0))
    .catch(() => runSync('scheduled').then(() => process.exit(0)));
} else {
  server.on('error', e => { if (e.code === 'EADDRINUSE') { console.log('already running'); process.exit(0); } throw e; });
  // a computer syncs once a day; a server every few hours between 06:00 and 22:00 (its TZ), never at night
  const every = Math.max(1, +process.env.SCHOOLOS_SYNC_HOURS || 3);
  const due = () => !CLOUD ? stale() : new Date().getHours() >= 6 && new Date().getHours() < 22 && state.connected && !state.needsSignin && Date.now() - lastTry > 45 * 60e3 && (!state.lastSync || Date.now() - new Date(state.lastSync) > every * 3600e3 - 5 * 60e3);
  server.listen(PORT, CLOUD ? '0.0.0.0' : '127.0.0.1', () => {
    log(CLOUD ? `SchoolOS server (cloud) on port ${PORT}, data in ${DIR}` : 'SchoolOS server on http://127.0.0.1:' + PORT);
    if (due()) setTimeout(() => runSync('startup'), 1500);
    if (!CLOUD) setTimeout(() => { if (!fs.existsSync(API_KEY_FILE)) checkCli(); }, 20e3);
    setInterval(() => { if (due()) runSync(CLOUD ? 'scheduled' : 'daily'); }, (CLOUD ? 10 : 30) * 60e3);
    setTimeout(() => { if (absDue()) refreshAbsences('startup'); }, 60e3);
    setInterval(() => { if (absDue()) refreshAbsences('scheduled'); }, 10 * 60e3);
    X.start();
  });
}

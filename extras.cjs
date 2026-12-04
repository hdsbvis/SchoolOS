// SchoolOS extras: Windows notifications, auto-update, flashcards, practice tests, wallpaper,
// media keys and a small key-value store for the app's own settings (widgets, study plan, focus stats).
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');

const REPO = 'hdsbvis/SchoolOS';
const VERSION = (() => { try { return require('./package.json').version; } catch { return '0.0.0'; } })();
const AUMID = 'SchoolOS';

module.exports = function extras(ctx) {
  const { ROOT, DIR = ROOT, CLOUD = false, foreign, push, state, saveState, log, generate, jobs, readJSON, writeJSON, DATA, send, readBody, engineAvailable, courseLanguage } = ctx;
  const STORE = path.join(DIR, 'store.json');
  const WALL = path.join(DIR, 'wallpaper');
  let store = readJSON(STORE, {});
  const prefs = () => state.prefs || {};

  /* ---------- Windows notifications (toasts) ---------- */
  const icon = [path.join(ROOT, 'tools', 'SchoolOS.ico'), path.join(ROOT, 'launcher', 'SchoolOS.ico')].find(f => fs.existsSync(f)) || '';
  const xa = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  // opts.launch: schoolos: link opened when the toast is clicked; opts.actions: [{ label, uri }] buttons (max 3)
  function toastXml(title, body, opts = {}) {
    const acts = (opts.actions || []).slice(0, 3).map(a => `<action content="${xa(a.label)}" activationType="protocol" arguments="${xa(a.uri)}"/>`).join('');
    return `<toast activationType="protocol" launch="${xa(opts.launch || 'schoolos:open')}"><visual><binding template="ToastGeneric"><text>${xa(title)}</text><text>${xa(body)}</text></binding></visual>${acts ? '<actions>' + acts + '</actions>' : ''}</toast>`;
  }
  // Open SchoolOS windows listen here (/api/events). Windows hides toast pop-ups while an app is fullscreen,
  // and SchoolOS usually is, so the app shows the same notification itself when it's on screen.
  const listeners = new Set();
  function broadcast(ev) { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const r of listeners) try { r.write(line); } catch { listeners.delete(r); } }
  setInterval(() => { for (const r of listeners) try { r.write(': ping\n\n'); } catch { listeners.delete(r); } }, 25e3).unref();
  function notify(title, body, opts) {
    if (prefs().notify === false) return;
    broadcast({ type: 'notice', title: String(title).slice(0, 120), body: String(body).slice(0, 300), launch: opts?.launch || 'schoolos:open', actions: (opts?.actions || []).slice(0, 3) });
    if (push) { push({ title: String(title).slice(0, 120), body: String(body).slice(0, 300), launch: opts?.launch || 'schoolos:open', actions: (opts?.actions || []).slice(0, 2) }); return; }   // on a server: to phones
    if (process.env.SCHOOLOS_NO_TOASTS || process.platform !== 'win32') return;
    // the AppUserModelId registry key makes the toast show "SchoolOS" and its icon instead of "PowerShell"
    const script = `$ErrorActionPreference='Stop'
$j = [Console]::In.ReadToEnd() | ConvertFrom-Json
$k = 'HKCU:\\Software\\Classes\\AppUserModelId\\${AUMID}'
if (!(Test-Path $k)) { New-Item $k -Force | Out-Null }
Set-ItemProperty $k DisplayName 'SchoolOS'
if ($j.icon) { Set-ItemProperty $k IconUri $j.icon }
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml($j.xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${AUMID}').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    p.on('error', () => {}); p.stderr.on('data', d => log('toast failed: ' + String(d).trim().slice(0, 200)));
    p.stdin.end(JSON.stringify({ xml: toastXml(String(title).slice(0, 120), String(body).slice(0, 300), opts), icon }));
    log('notified: ' + title);
  }

  // after every sync: new grades and new assignments
  const enc = encodeURIComponent;
  function afterSync(data) {
    const g = (data.grades || []).filter(x => x.isNew), a = (data.assignments || []).filter(x => x.isNew);
    if (g.length === 1) notify(`New grade in ${g[0].subject}: ${g[0].grade}/10`, g[0].title || '', { launch: 'schoolos:tab?grades' });
    else if (g.length > 1) notify(`${g.length} new grades`, g.slice(0, 4).map(x => `${x.subject} ${x.grade}`).join(' · '), { launch: 'schoolos:tab?grades' });
    if (a.length === 1) notify(`New: ${a[0].subject}`, `${a[0].title} · due ${a[0].due}`, { launch: 'schoolos:assignment?' + enc(a[0].id), actions: [{ label: 'Open', uri: 'schoolos:assignment?' + enc(a[0].id) }, { label: 'Mark done', uri: 'schoolos:done?' + enc(a[0].id) }] });
    else if (a.length) notify(`${a.length} new assignments`, a.slice(0, 4).map(x => x.subject + ': ' + x.title).join(' · '), { launch: 'schoolos:tab?assignments' });
    const ch = data.changes || [];
    const when = l => new Date(l.start).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const subj = l => data.courses?.[l.course]?.subject || l.course;
    if (ch.length === 1) notify(ch[0].kind === 'room' ? `Room change: ${subj(ch[0])}` : `Cancelled: ${subj(ch[0])}`, ch[0].kind === 'room' ? `${when(ch[0])} is now in ${ch[0].room} (was ${ch[0].roomWas})` : `${when(ch[0])} is no longer on your timetable`, { launch: 'schoolos:tab?calendar' });
    else if (ch.length > 1) notify(`${ch.length} timetable changes`, ch.slice(0, 4).map(c => `${subj(c)} ${when(c)}: ${c.kind === 'room' ? 'room ' + c.room : 'cancelled'}`).join(' · '), { launch: 'schoolos:tab?calendar' });
  }
  // compare the new timetable with the last one for the coming 7 days: room changes and lessons that disappeared
  function markChanges(data, old) {
    const now = Date.now(), until = now + 7 * 864e5;
    const neu = data.timetable || [], prev = old?.timetable || [];
    data.changes = [];
    if (!neu.length || !prev.length) return;
    const key = l => l.course + '|' + l.start;
    const before = new Map(prev.map(l => [key(l), l]));
    const lastNew = Math.max(...neu.map(l => +new Date(l.start)));
    for (const l of neu) {
      const t = +new Date(l.start), o = before.get(key(l));
      if (o?.roomWas && o.room === l.room) l.roomWas = o.roomWas;   // keep the note until the lesson is over
      if (t < now || t > until || !o || !o.room || !l.room || o.room === l.room) continue;
      l.roomWas = o.room;
      data.changes.push({ kind: 'room', course: l.course, start: l.start, room: l.room, roomWas: o.room });
    }
    const now7 = new Set(neu.map(key));
    for (const o of prev) {
      const t = +new Date(o.start);
      if (t < now || t > until || t > lastNew || now7.has(key(o))) continue;
      data.changes.push({ kind: 'cancelled', course: o.course, start: o.start, room: o.room });
    }
    data.cancelled = (old.cancelled || []).filter(c => +new Date(c.start) > now).concat(data.changes.filter(c => c.kind === 'cancelled'));
  }
  // once a day after 16:00: what is due tomorrow and tests in the next 3 days
  function dailyReminder() {
    const now = new Date(), day = now.toISOString().slice(0, 10);
    if (now.getHours() < 16 || state.remindedOn === day) return;
    const data = readJSON(DATA, null); if (!data) return;
    const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    const tmr = new Date(now); tmr.setDate(tmr.getDate() + 1);
    const in3 = new Date(now); in3.setDate(in3.getDate() + 3);
    const open = (data.assignments || []).filter(x => !state.done?.[x.id]);
    const due = open.filter(x => x.due === iso(tmr));
    const tests = open.filter(x => /test|exam|quiz|klausur|prüf/i.test(x.type + ' ' + x.title) && x.due > iso(tmr) && x.due <= iso(in3));
    state.remindedOn = day; saveState();
    if (due.length) notify(due.length === 1 ? `Due tomorrow: ${due[0].subject}` : `${due.length} things due tomorrow`, due.map(x => x.subject + ': ' + x.title).join(' · '));
    if (tests.length) notify(`Test soon: ${tests[0].subject}`, tests.map(x => `${x.subject} on ${new Date(x.due).toLocaleDateString('en-GB', { weekday: 'long' })}`).join(' · '));
  }

  /* ---------- auto-update from GitHub releases ---------- */
  const newer = (a, b) => { const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
  const installed = () => !CLOUD && fs.existsSync(path.join(ROOT, 'Uninstall SchoolOS.exe'));
  let updating = null;
  async function checkUpdate() {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'SchoolOS-updater', Accept: 'application/vnd.github+json' } });
      if (!r.ok) throw new Error('GitHub answered ' + r.status);
      const j = await r.json(), asset = (j.assets || []).find(x => /^SchoolOS-Setup\.exe$/i.test(x.name));
      const was = state.update?.latest;
      state.update = { latest: String(j.tag_name || '').replace(/^v/, ''), url: asset?.browser_download_url || null, size: asset?.size || 0, notes: String(j.body || '').slice(0, 3000), page: j.html_url, checkedAt: new Date().toISOString() };
      state.update.available = !!asset && newer(state.update.latest, VERSION);
      saveState();
      if (state.update.available && was !== state.update.latest) notify(`SchoolOS ${state.update.latest} is available`, 'Open Settings to update. It takes about a minute.');
      if (state.update.available && prefs().autoUpdate && installed()) installUpdate().catch(e => log('auto-update failed: ' + e.message));
    } catch (e) { state.update = { ...(state.update || {}), error: e.message, checkedAt: new Date().toISOString() }; saveState(); }
    return state.update;
  }
  async function installUpdate() {
    if (updating) return updating;
    if (!installed()) throw new Error('This copy was not installed with SchoolOS-Setup.exe. Download the new version from GitHub instead.');
    const u = state.update;
    if (!u?.available || !u.url) throw new Error('No update available.');
    const host = new URL(u.url).hostname;
    if (host !== 'github.com') throw new Error('Unexpected download address.');
    updating = (async () => {
      log('downloading update ' + u.latest);
      const r = await fetch(u.url, { headers: { 'User-Agent': 'SchoolOS-updater' } });
      if (!r.ok) throw new Error('Download failed (' + r.status + ')');
      const okHost = /(^|\.)github(usercontent)?\.com$/.test(new URL(r.url).hostname);
      if (!okHost) throw new Error('Unexpected download address.');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 1e6 || buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error('The download is not a valid installer.');
      const file = path.join(os.tmpdir(), `SchoolOS-Setup-${u.latest}.exe`);
      fs.writeFileSync(file, buf);
      log('installing update ' + u.latest);
      // the installer closes this server and the app window, replaces the program files (your data stays) and reopens SchoolOS
      spawn(file, ['--silent', '--update', '--dir', ROOT], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return { ok: true };
    })();
    try { return await updating; } finally { setTimeout(() => { updating = null; }, 60000); }
  }

  /* ---------- AI: flashcards, practice tests and marking ---------- */
  state.decks = state.decks || []; state.quizzes = state.quizzes || [];
  function context(a, data) {
    const c = data.courses?.[a.course] || {};
    const recent = (data.diary || []).filter(e => e.course === a.course && e.date <= a.due && e.notes)
      .sort((x, y) => y.date.localeCompare(x.date)).slice(0, 12)
      .map(e => `- ${e.date}: ${e.notes.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
    const year = (String(data.className || a.course).match(/S\d/) || ['S5'])[0];
    return `The student is in ${year} at the European School ${data.school || 'Luxembourg II'}.
Subject: ${a.subject} (course ${a.course}, taught in ${courseLanguage(a.course)})
Assessment: ${a.title} (${a.type}, due ${a.due})
${a.details ? 'Teacher instructions: ' + a.details.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 2000) : ''}
Syllabus: ${(c.description || 'not provided').slice(0, 1500)}
Recent lessons (newest first):
${recent || '- not available'}`;
  }
  const json = s => { const i = Math.min(...['[', '{'].map(c => s.indexOf(c)).filter(i => i >= 0)); const j = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}')); if (!isFinite(i) || j < i) throw new Error('Claude did not return the expected format. Try again.'); return JSON.parse(s.slice(i, j + 1)); };
  function aiJob(kind, a, prompt, onDone) {
    const id = kind + '-' + Date.now().toString(36);
    const job = jobs[id] = { id, kind, assignmentId: a?.id, title: a?.title || 'Practice test', subject: a?.subject || '', mode: kind, status: 'thinking', started: Date.now(), chars: 0 };
    (async () => {
      try { const out = await generate(prompt, job); job.result = onDone(json(out)); job.status = 'done'; log(`${kind} ready: ${job.title}`); }
      catch (e) { job.status = 'error'; job.error = String(e.message || e).slice(0, 400); log(`${kind} failed: ${job.error}`); }
    })();
    return job;
  }
  function startCards(a, data, lang) {
    const prompt = `${context(a, data)}

Write 24 flashcards that cover exactly what this student needs to know for this assessment: definitions, key facts, formulas, vocabulary, typical question types. Front: a short question or term. Back: a precise answer (max 40 words). Write in ${lang}.
Reply with ONLY a JSON array, no other text: [{"q":"…","a":"…"}]`;
    return aiJob('cards', a, prompt, cards => {
      const deck = { id: Date.now().toString(36), assignmentId: a.id, title: a.title, subject: a.subject, due: a.due, created: new Date().toISOString(), cards: cards.filter(c => c && c.q && c.a).slice(0, 60).map((c, i) => ({ i, q: String(c.q).slice(0, 400), a: String(c.a).slice(0, 800) })) };
      state.decks = [deck, ...state.decks.filter(d => d.assignmentId !== a.id)].slice(0, 40); saveState();
      return deck.id;
    });
  }
  function startQuiz(a, data, lang) {
    const prompt = `${context(a, data)}

Write a realistic practice test in the style of a European Schools ${/A-?test/i.test(a.title) ? 'A-test' : 'B-test'} for this assessment: 10 questions, mixing 5 multiple-choice questions and 5 open questions (short calculations, explanations or definitions), increasing in difficulty. Give points per question (total 40). For open questions give a model answer and what a full-mark answer must contain. Write in ${lang}.
Reply with ONLY JSON, no other text:
{"title":"…","questions":[{"type":"mc","q":"…","options":["…","…","…","…"],"answer":0,"points":2,"explain":"…"},{"type":"open","q":"…","answer":"model answer","rubric":"what earns the points","points":6}]}`;
    return aiJob('quiz', a, prompt, q => {
      const quiz = { id: Date.now().toString(36), assignmentId: a.id, title: q.title || a.title, subject: a.subject, due: a.due, created: new Date().toISOString(), attempts: [],
        questions: (q.questions || []).slice(0, 20).map((x, i) => ({ i, type: x.type === 'mc' && Array.isArray(x.options) ? 'mc' : 'open', q: String(x.q || ''), options: x.type === 'mc' ? (x.options || []).map(String).slice(0, 6) : undefined, answer: x.type === 'mc' ? +x.answer || 0 : String(x.answer || ''), rubric: x.rubric ? String(x.rubric) : undefined, explain: x.explain ? String(x.explain) : undefined, points: Math.max(1, Math.min(20, +x.points || 2)) })) };
      state.quizzes = [quiz, ...state.quizzes.filter(z => z.assignmentId !== a.id)].slice(0, 30); saveState();
      return quiz.id;
    });
  }
  function startMarking(quiz, answers) {
    const attempt = { at: new Date().toISOString(), answers, marks: [], status: 'marking' };
    quiz.questions.forEach((q, i) => { if (q.type === 'mc') attempt.marks[i] = { score: +answers[i] === q.answer ? q.points : 0, max: q.points, feedback: +answers[i] === q.answer ? 'Correct.' : 'The answer is: ' + (q.options?.[q.answer] || '') + (q.explain ? '. ' + q.explain : '') }; });
    quiz.attempts.unshift(attempt); quiz.attempts = quiz.attempts.slice(0, 10); saveState();
    const open = quiz.questions.filter(q => q.type === 'open');
    const finish = () => { attempt.total = attempt.marks.reduce((s, m) => s + (m?.score || 0), 0); attempt.max = quiz.questions.reduce((s, q) => s + q.points, 0); attempt.status = 'done'; saveState(); };
    if (!open.length) { finish(); return { attempt: 0, done: true }; }
    const prompt = `You are marking a student's practice test (${quiz.subject}: ${quiz.title}). Be fair, like a European Schools teacher. For each open question give a score (0 to the max points, halves allowed) and one or two sentences of feedback addressed to the student: what was right, what was missing.

${open.map(q => `QUESTION ${q.i} (max ${q.points} points): ${q.q}
Model answer: ${q.answer}
${q.rubric ? 'Full marks need: ' + q.rubric : ''}
Student's answer: ${String(answers[q.i] || '').slice(0, 3000) || '(left empty)'}`).join('\n\n')}

Reply with ONLY a JSON array, no other text: [{"i":<question number>,"score":<number>,"feedback":"…"}]`;
    const job = aiJob('mark', { id: quiz.assignmentId, title: quiz.title, subject: quiz.subject }, prompt, res => {
      for (const r of res) { const q = quiz.questions[+r.i]; if (q && q.type === 'open') attempt.marks[q.i] = { score: Math.max(0, Math.min(q.points, +r.score || 0)), max: q.points, feedback: String(r.feedback || '') }; }
      open.forEach(q => { if (!attempt.marks[q.i]) attempt.marks[q.i] = { score: 0, max: q.points, feedback: 'Not marked.' }; });
      finish(); return quiz.id;
    });
    const fail = setInterval(() => { if (job.status === 'error') { attempt.status = 'error'; attempt.error = job.error; saveState(); clearInterval(fail); } if (job.status === 'done') clearInterval(fail); }, 1000);
    return { attempt: 0, job: job.id };
  }

  /* ---------- media keys (music widget) ---------- */
  const VK = { play: 0xB3, next: 0xB0, prev: 0xB1 };
  function mediaKey(k) {
    const vk = VK[k]; if (!vk || process.platform !== 'win32') return;
    const script = `Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; [W.K]::keybd_event(${vk},0,1,[UIntPtr]::Zero); [W.K]::keybd_event(${vk},0,3,[UIntPtr]::Zero)`;
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }).on('error', () => {});
  }

  const bigBody = (req, max) => new Promise((res, rej) => { const parts = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { rej(new Error('That file is too big (max 12 MB).')); req.destroy(); } else parts.push(d); }); req.on('end', () => { try { res(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch { res({}); } }); });
  const findA = id => { const data = readJSON(DATA, {}); return { data, a: (data.assignments || []).find(x => x.id === id) }; };

  /* ---------- routes ---------- */
  async function route(req, res, u, p) {
    const post = req.method === 'POST';
    if (p === '/api/store' && !post) { const k = u.searchParams.get('k'); return send(res, 200, k ? store[k] ?? null : store), true; }
    if (p === '/api/store' && post) {
      const b = await readBody(req);
      if (!/^[a-z]{2,20}$/i.test(b.k || '')) return send(res, 400, { error: 'bad key' }), true;
      if (JSON.stringify(b.v ?? null).length > 300000) return send(res, 400, { error: 'too big' }), true;
      if (b.v == null) delete store[b.k]; else store[b.k] = b.v;
      writeJSON(STORE, store); return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/wallpaper' && !post) {
      const f = ['.jpg', '.png', '.webp', '.gif'].map(e => WALL + e).find(f => fs.existsSync(f));
      if (!f) return send(res, 404, { error: 'none' }), true;
      res.writeHead(200, { 'Content-Type': 'image/' + path.extname(f).slice(1).replace('jpg', 'jpeg'), 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(f)); return true;
    }
    if (p === '/api/wallpaper' && post) {
      const b = await bigBody(req, 12 * 1024 * 1024);
      for (const e of ['.jpg', '.png', '.webp', '.gif']) try { fs.unlinkSync(WALL + e); } catch {}
      if (!b.data) return send(res, 200, { ok: true }), true;
      const m = String(b.data).match(/^data:image\/(jpeg|png|webp|gif);base64,(.+)$/);
      if (!m) return send(res, 400, { error: 'Pick a JPG, PNG, WebP or GIF image.' }), true;
      fs.writeFileSync(WALL + '.' + m[1].replace('jpeg', 'jpg'), Buffer.from(m[2], 'base64'));
      return send(res, 200, { ok: true }), true;
    }
    // calls that change the computer itself only come from SchoolOS (its own pages or the app window), never from a website
    const isForeign = foreign(req);
    if (p === '/api/events' && !post) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': hello\n\n'); listeners.add(res); req.on('close', () => listeners.delete(res));
      return true;
    }
    if (p === '/api/quit' && post) { if (isForeign || CLOUD) return send(res, 403, { error: 'no' }), true; send(res, 200, { ok: true }); log('quit from the app'); setTimeout(() => process.exit(0), 200); return true; }
    if (p === '/api/autostart') { if (post && (isForeign || CLOUD)) return send(res, 403, { error: 'no' }), true; const b = post ? await readBody(req) : {}; return send(res, 200, await autostart(post ? !!b.on : undefined)), true; }
    if (p === '/api/backup' && !post) { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="SchoolOS backup ${new Date().toISOString().slice(0, 10)}.json"` }); res.end(JSON.stringify(backup())); return true; }
    if (p === '/api/restore' && post) { if (isForeign) return send(res, 403, { error: 'no' }), true; try { restore(await bigBody(req, 20e6)); return send(res, 200, { ok: true }), true; } catch (e) { return send(res, 400, { error: e.message }), true; } }
    if (p === '/api/media' && post) { const b = await readBody(req); mediaKey(b.key); return send(res, 200, { ok: true }), true; }
    if (p === '/api/notify/test' && post) { notify('SchoolOS notifications are on', 'You will hear about new grades, new homework and what is due tomorrow.'); return send(res, 200, { ok: true }), true; }
    if (p === '/api/update' && !post) return send(res, 200, { version: VERSION, installed: installed(), ...(state.update || {}) }), true;
    if (p === '/api/update/check' && post) return send(res, 200, { version: VERSION, installed: installed(), ...(await checkUpdate()) }), true;
    if (p === '/api/update/install' && post) { try { return send(res, 200, await installUpdate()), true; } catch (e) { return send(res, 400, { error: e.message }), true; } }
    if (p === '/api/study') return send(res, 200, { decks: state.decks, quizzes: state.quizzes, engine: engineAvailable() }), true;
    if ((p === '/api/ai/cards' || p === '/api/ai/quiz') && post) {
      if (!engineAvailable()) return send(res, 400, { error: 'No AI engine is working yet. Check Settings › AI engine.' }), true;
      const b = await readBody(req), { data, a } = findA(b.id);
      if (!a) return send(res, 404, { error: 'Assignment not found' }), true;
      const lang = b.language || courseLanguage(a.course);
      return send(res, 200, p.endsWith('cards') ? startCards(a, data, lang) : startQuiz(a, data, lang)), true;
    }
    if (p === '/api/quiz/submit' && post) {
      const b = await readBody(req), quiz = state.quizzes.find(z => z.id === b.id);
      if (!quiz) return send(res, 404, { error: 'Practice test not found' }), true;
      if (quiz.questions.some(q => q.type === 'open') && !engineAvailable()) return send(res, 400, { error: 'Marking open answers needs the AI engine (Settings › AI engine).' }), true;
      return send(res, 200, startMarking(quiz, Array.isArray(b.answers) ? b.answers.slice(0, 20).map(x => typeof x === 'number' ? x : String(x ?? '').slice(0, 4000)) : [])), true;
    }
    if (p === '/api/study/delete' && post) {
      const b = await readBody(req);
      state.decks = state.decks.filter(d => d.id !== b.id); state.quizzes = state.quizzes.filter(z => z.id !== b.id); saveState();
      return send(res, 200, { ok: true }), true;
    }
    return false;
  }

  function dueCounts() {
    const data = readJSON(DATA, null); if (!data) return null;
    const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    const t = new Date(), m = new Date(); m.setDate(m.getDate() + 1);
    const open = (data.assignments || []).filter(x => !state.done?.[x.id]);
    return { today: open.filter(x => x.due === iso(t)).length, tomorrow: open.filter(x => x.due === iso(m)).length };
  }

  /* ---------- start with Windows (only for an installed copy) ---------- */
  const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const EXE = path.join(ROOT, 'SchoolOS.exe');
  function reg(args) {
    return new Promise(res => { const p = spawn('reg.exe', args, { windowsHide: true }); let out = ''; p.stdout.on('data', d => out += d); p.on('error', () => res({ code: 1, out })); p.on('close', code => res({ code, out })); });
  }
  async function autostart(on) {
    if (on === true) await reg(['add', RUN, '/v', 'SchoolOS', '/t', 'REG_SZ', '/d', '"' + EXE + '"', '/f']);
    if (on === false) await reg(['delete', RUN, '/v', 'SchoolOS', '/f']);
    const q = await reg(['query', RUN, '/v', 'SchoolOS']);
    return { available: fs.existsSync(EXE) && installed(), on: q.code === 0 && q.out.toLowerCase().includes(EXE.toLowerCase()) };
  }

  /* ---------- backup and restore of everything that can't be synced again ---------- */
  const BACKUP_STATE = ['prefs', 'profile', 'done', 'decks', 'quizzes'];
  function backup() {
    const out = { app: 'SchoolOS', version: VERSION, created: new Date().toISOString(), state: {}, store };
    for (const k of BACKUP_STATE) if (state[k] !== undefined) out.state[k] = state[k];
    const w = ['jpg', 'png', 'webp', 'gif'].map(e => WALL + '.' + e).find(f => fs.existsSync(f));
    if (w) out.wallpaper = 'data:image/' + path.extname(w).slice(1).replace('jpg', 'jpeg') + ';base64,' + fs.readFileSync(w).toString('base64');
    return out;
  }
  function restore(b) {
    if (!b || b.app !== 'SchoolOS' || typeof b.state !== 'object') throw new Error('This is not a SchoolOS backup file.');
    for (const k of BACKUP_STATE) if (b.state[k] !== undefined) state[k] = b.state[k];
    if (b.store && typeof b.store === 'object') { store = b.store; writeJSON(STORE, store); }
    const m = String(b.wallpaper || '').match(/^data:image\/(jpeg|png|webp|gif);base64,(.+)$/);
    if (m) { for (const e of ['jpg', 'png', 'webp', 'gif']) try { fs.unlinkSync(WALL + '.' + e); } catch {} fs.writeFileSync(WALL + '.' + m[1].replace('jpeg', 'jpg'), Buffer.from(m[2], 'base64')); }
    saveState();
  }

  function start() {
    setTimeout(checkUpdate, 15e3);
    setInterval(checkUpdate, 12 * 3600e3);
    setInterval(dailyReminder, 10 * 60e3); setTimeout(dailyReminder, 60e3);
  }
  return { route, afterSync, start, notify, VERSION, markChanges, statusInfo: () => ({ version: VERSION, root: ROOT, cloud: CLOUD, update: state.update || null, due: dueCounts() }) };
};

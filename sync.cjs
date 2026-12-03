// SchoolOS — MySchool sync engine (no dependencies, Node 18+)
const BASE = 'https://sms.eursc.eu';

const SUBJECTS = { BIO: 'Biology', CHI: 'Chemistry', ECO: 'Economics', EPM: 'Sport', GEO: 'Geography', HIS: 'History', 'L1-': 'German L1', 'L2-': 'English L2', 'L3-': 'French L3', 'L4-': 'Luxembourgish L4', MA4: 'Maths', MA5: 'Maths', MA3: 'Maths', PHY: 'Physics', RPR: 'Religion', ART: 'Art', MUS: 'Music', ICT: 'ICT', PHI: 'Philosophy', LAT: 'Latin' };
const LANGS = { DE: 'German', EN: 'English', FR: 'French', LU: 'Luxembourgish' };
const subjectName = code => { const k = Object.keys(SUBJECTS).find(k => code.slice(2).startsWith(k)); return k ? SUBJECTS[k] : code; };
const courseLanguage = code => { const m = code.match(/(DE|EN|FR|LU)[A-Z]?$/); return m ? LANGS[m[1]] : 'English'; };

/* ---------- tiny cookie-aware HTTP client ---------- */
class Session {
  constructor() { this.jar = new Map(); }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of list) { const [pair] = c.split(';'); const i = pair.indexOf('='); this.jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim()); }
  }
  async req(path, opts = {}, hops = 0) {
    const res = await fetch(path.startsWith('http') ? path : BASE + path, {
      ...opts, redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SchoolOS/1.0', Cookie: this.cookieHeader(), ...(opts.headers || {}) }
    });
    this.store(res);
    if (res.status >= 300 && res.status < 400 && res.headers.get('location') && hops < 8) {
      const loc = new URL(res.headers.get('location'), BASE).toString();
      return this.req(loc, { method: 'GET', binary: opts.binary }, hops + 1);
    }
    if (opts.binary) return { status: res.status, url: res.url, type: res.headers.get('content-type') || '', buf: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, url: res.url, text: await res.text() };
  }
}

/* ---------- HTML helpers ---------- */
const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d));
const text = html => decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
const rows = html => [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => text(c[1])));
const iso = d => { const m = d.match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
// keep a safe subset of formatting for diary text
function sanitize(html) {
  return html
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1>/gi, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<(\/?)(\w+)([^>]*)>/g, (m, sl, tag, attrs) => {
      tag = tag.toLowerCase();
      if (!['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'a', 'span', 'div', 'table', 'tr', 'td', 'th', 'tbody'].includes(tag)) return '';
      if (tag === 'h1' || tag === 'h2' || tag === 'h3') tag = 'h4';
      if (tag === 'a' && !sl) { const href = (attrs.match(/href=["'](https?:[^"']+)["']/i) || [])[1]; return href ? `<a href="${href}" target="_blank" rel="noopener">` : '<a>'; }
      return `<${sl}${tag}>`;
    })
    .replace(/(<p>\s*<\/p>|\s{2,})/g, ' ').trim();
}
const hash = s => { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };

/* ---------- sync ---------- */
async function login(email, password, diag = () => {}) {
  const s = new Session();
  const page = await s.req('/login');
  diag(`login page ${page.status}, cookies: ${[...s.jar.keys()].join(',') || 'none'}`);
  // same check the MySchool page runs: some accounts must use Microsoft single sign-on
  if (/@eursc\.eu$/i.test(email)) throw new Error('This account signs in with Microsoft (SSO). SchoolOS can only sync accounts that use a MySchool password.');
  try {
    const sso = await s.req('/custom/euroschool/content/sso_api.php', { method: 'POST', body: new URLSearchParams({ action: 'CheckSsoLoginRequired', username: email }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' } });
    diag(`sso check ${sso.status}: ${sso.text.slice(0, 120)}`);
    if (/"data"\s*:\s*(true|1|"1")/.test(sso.text)) throw new Error('This account signs in with Microsoft (SSO). SchoolOS can only sync accounts that use a MySchool password.');
  } catch (e) { if (/SSO/.test(e.message)) throw e; }
  const body = new URLSearchParams({ 'login[user_email]': email, 'login[user_password]': password, 'login[login]': '' });
  const res = await fetch(BASE + '/login_check', { method: 'POST', body, redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: BASE + '/login', Origin: BASE, Cookie: s.cookieHeader(), 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SchoolOS/1.0' } });
  s.store(res);
  const loc = res.headers.get('location') || '';
  diag(`login_check ${res.status} -> ${loc || '(no redirect)'}`);
  if (loc) await s.req(new URL(loc, BASE).toString());
  const dash = await s.req('/content/common/dashboard.php');
  diag(`dashboard ${dash.status} url=${dash.url} loginForm=${/login_form/.test(dash.text)}`);
  if (/login_form|\/login_check/.test(dash.text) || /\/login$/.test(dash.url)) {
    const msg = text((dash.text.match(/<div class="message-wrapper">([\s\S]*?)<\/div>/) || [, ''])[1]).slice(0, 160);
    throw new Error('MySchool rejected the login' + (msg ? ` ("${msg}")` : '') + '. Check your email and password in Settings.');
  }
  return s;
}

async function sync({ email, password }, log = () => {}, diag = () => {}) {
  log('Signing in to MySchool…');
  return syncWith(await login(email, password, diag), log);
}

async function syncWith(s, log = () => {}) {
  log('Reading courses and teachers…');
  const gPage = await s.req('/content/studentui/grades_details.php');
  let options = [...gPage.text.matchAll(/<option\s[^>]*value\s*=\s*["']?(\d+)["']?[^>]*>([^<]+)<\/option>/gi)].map(m => ({ id: m[1], code: decode(m[2]).trim() }));
  if (!options.length) options = [...gPage.text.matchAll(/course_id=(\d+)[^>]*>\s*([^<]{3,40})</gi)].map(m => ({ id: m[1], code: decode(m[2]).trim() }));
  options = options.filter((o, i, a) => o.code && a.findIndex(x => x.id === o.id) === i);
  if (!options.length) { const e = new Error('Could not read the course list from MySchool.'); e.debugHtml = gPage.text; e.debugUrl = gPage.url; throw e; }
  const studentFull = (text(gPage.text).match(/\n\s*([^\n:]+): exercise summary/) || [])[1] || '';
  const courses = {};
  for (const o of options) courses[o.code] = { id: o.id, code: o.code, subject: subjectName(o.code), language: courseLanguage(o.code), teacher: '', email: '', description: '' };

  const info = await s.req('/content/studentui/student_info.php');
  let cur = null, classInfo = {};
  for (const r of rows(info.text)) {
    if (r.length === 1 && courses[r[0]]) { cur = courses[r[0]]; continue; }
    if (r.length >= 2) {
      const [k, v] = r;
      if (/^Class teacher/i.test(k)) classInfo.classTeacher = v;
      if (/^Class$/i.test(k)) classInfo.className = v;
      if (cur && /Course teacher/i.test(k)) { const m = v.match(/^(.*?)\s*\(([^)]+@[^)]+)\)/); cur.teacher = m ? m[1].trim() : v; cur.email = m ? m[2].toLowerCase() : ''; }
      if (cur && /Course description/i.test(k)) cur.description = v;
    }
  }

  log('Reading graded exercises…');
  const assignments = [], grades = [];
  for (const o of options) {
    const p = await s.req('/content/studentui/grades_details.php?course_id=' + o.id);
    const c = courses[o.code];
    for (const r of rows(p.text)) {
      if (r.length < 6 || !iso(r[0])) continue;
      const [date, type, title, weight, actual] = r;
      const id = hash(o.code + '|' + iso(date) + '|' + title);
      const m = actual.match(/([\d.,]+)\s*\/\s*([\d.,]+)/);
      const a = { id, course: o.code, subject: c.subject, title, type, due: iso(date), weight: +weight || 1 };
      if (m) {
        const v = +m[1].replace(',', '.'), mx = +m[2].replace(',', '.');
        a.grade = +(v / mx * 10).toFixed(2); a.raw = `${m[1]} / ${m[2]}`;
        grades.push({ id, course: o.code, subject: c.subject, title, type, date: iso(date), grade: a.grade, raw: a.raw, weight: a.weight });
      }
      assignments.push(a);
    }
  }

  log('Reading the course diary…');
  const dRes = await s.req('/data/common_handler.php?action=Course_Diary::AJAX_U_FetchDiary', {
    method: 'POST', body: new URLSearchParams({ course_id: '0', filter_options: 'true', date: '' }),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }
  });
  const diary = [];
  for (const block of dRes.text.split(/<h3>/i).slice(1)) {
    const head = block.match(/^([^<]*)<\/h3>/i); if (!head) continue;
    const hm = head[1].match(/(\d{2}\/\d{2}\/\d{4})\s*-\s*(\S+)/); if (!hm) continue;
    const entry = { date: iso(hm[1]), course: hm[2].trim(), notes: '', assignments: [], files: [] };
    for (const sec of block.split(/<h4>/i).slice(1)) {
      const [title, ...rest] = sec.split(/<\/h4>/i); const body = rest.join('');
      if (/Diar/i.test(title)) entry.notes = sanitize(body.replace(/<\/div>\s*$/, ''));
      else if (/Assign/i.test(title)) entry.assignments = text(body).split('\n').map(x => x.trim()).filter(Boolean);
      else if (/File/i.test(title)) entry.files = [...body.matchAll(/<a[^>]*href=(["'])(.+?)\1[^>]*>([\s\S]*?)<\/a>/gi)].map(m => ({ name: text(m[3]) || decodeURIComponent(m[2].split('?')[0].split('/').pop()), url: new URL(decode(m[2]), BASE).toString() }));
    }
    if (!entry.files.length) { const ft = (text(block).match(/Files\s+([^\n]+)/) || [])[1]; if (ft) entry.files = ft.split(/\s+/).filter(f => /\.\w{2,4}$/.test(f)).map(n => ({ name: n })); }
    diary.push(entry);
  }
  // attach diary notes for the assignment's own day
  for (const a of assignments) {
    const d = diary.find(e => e.course === a.course && e.date === a.due && e.notes);
    if (d) a.details = d.notes;
    const f = diary.find(e => e.course === a.course && e.date === a.due && e.files.length);
    if (f) a.files = f.files;
  }

  // teacher's own description of each upcoming exercise (the "Exercise details" popup on the dashboard)
  log('Reading exercise instructions…');
  try { await addExerciseDetails(s, assignments, courses); } catch (e) { log('Exercise details skipped: ' + e.message); }

  // the timetable: MySchool's own iCal feed behind the "My Schedule" page
  log('Reading your timetable…');
  let tt = { lessons: [], school: '' };
  try { tt = await syncTimetable(s); } catch (e) { log('Timetable skipped: ' + e.message); }

  log('Done.');
  return {
    student: studentFull.split(/\s+/)[0] || 'Student', studentFull, school: tt.school || 'Luxembourg II', timetable: tt.lessons, className: classInfo.className || '', classTeacher: classInfo.classTeacher || '',
    gradeMax: 10, updated: new Date().toISOString(), courses, assignments, grades, diary
  };
}

// Lessons for the school year from the iCal link on "My Schedule". Lesson events have the course code as
// their title (e.g. S5PHYDEA); the other events (exercises) are already covered by the assignments.
async function syncTimetable(s) {
  const page = await s.req('/content/studentui/calendar_for_students.php');
  const school = ((text(page.text).match(/([A-Z][\w .'-]{2,40}?)\s+Year\s+20\d\d-\d\d/) || [])[1] || '').trim();
  const href = (page.text.match(/href="([^"]*schedule_ical\.php[^"]*)"/) || [])[1];
  if (!href) return { lessons: [], school };
  const ics = await s.req(decode(href));
  return { lessons: parseIcs(ics.text), school };
}
function parseIcs(ics) {
  const when = v => {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/); if (!m) return null;
    return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? 'Z' : ''}`).toISOString();
  };
  const out = [];
  for (const block of ics.replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1)) {
    const f = k => ((block.match(new RegExp('^' + k + '(?:;[^:\\r\\n]*)?:(.*)$', 'm')) || [])[1] || '').trim();
    if (!/-Course-/.test(f('UID')) || /CANCELLED/i.test(f('STATUS'))) continue;
    const start = when(f('DTSTART')), end = when(f('DTEND'));
    if (start && end) out.push({ course: f('SUMMARY'), room: f('LOCATION').replace(/\\,/g, ','), start, end });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

const AJAX = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' };
const post = (s, action, fields) => s.req('/data/common_handler.php?action=' + action, { method: 'POST', headers: AJAX, body: new URLSearchParams(fields) });

// Upcoming exercises from the dashboard block, each with the teacher's "General comment" and files.
// Opening a detail marks it read on MySchool, so anything that was unread is set back to unread afterwards.
async function addExerciseDetails(s, assignments, courses) {
  const fn = 'DashletList::BuildExerciseBlockForStudents';
  const list = await post(s, 'Dashlet::AJAX_U_BuildDashlet&fn=' + fn, { function_name: fn, dashlet_id: '7' });
  const rowsRe = /<tr id='sedb_(\d+)_(\d+)' class='([^']*)'[^>]*>([\s\S]*?)<\/tr>/g;
  for (const m of list.text.matchAll(rowsRe)) {
    const [, exId, userId, cls, inner] = m;
    const cells = [...inner.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => text(c[1]));
    const [type, code, due, title] = cells;
    if (!iso(due) || !title) continue;
    const ids = { exercise_id: exId, user_id: userId };
    const d = await post(s, 'AssignedExercise::AJAX_U_GetStudentExercise', ids);
    if (/\bunread\b/.test(cls)) await post(s, 'AssignedExercise::AJAX_U_MarkStudentStudentExerciseUnread', ids).catch(() => {});
    const field = label => (d.text.match(new RegExp(`<label[^>]*>${label}</label><hr class='clear' />([\\s\\S]*?)</div></div>`)) || [])[1] || '';
    const comment = sanitize(field('General comment')).trim();
    const files = [...d.text.matchAll(/<a[^>]*href=(["'])(.+?)\1[^>]*>([\s\S]*?)<\/a>/gi)].map(f => ({ name: text(f[3]) || 'File', url: new URL(decode(f[2]), BASE).toString() }));
    let a = assignments.find(x => x.course === code && x.due === iso(due) && x.title === title)
         || assignments.find(x => x.course === code && x.title === title);
    if (!a) { // homework that isn't in the gradebook yet
      const c = courses[code] || {};
      a = { id: hash(code + '|' + iso(due) + '|' + title), course: code, subject: c.subject || subjectName(code), title, type, due: iso(due), weight: 1 };
      assignments.push(a);
    }
    a.exerciseId = exId;
    if (text(comment)) a.details = comment + (a.details && a.details !== comment ? '<h4>From the course diary</h4>' + a.details : '');
    if (files.length) a.files = [...files, ...(a.files || [])];
  }
}

// Term reports: downloads each PDF once into `dir`, then parses all of them.
async function syncReports(s, dir, log = () => {}) {
  const fs = require('fs'), path = require('path');
  const { listReports, parseReport } = require('./reports.cjs');
  fs.mkdirSync(dir, { recursive: true });
  const page = await s.req('/content/studentui/term_reports.php');
  const list = listReports(page.text);
  if (!list.length) throw new Error('No term reports found on MySchool.');
  const reports = [];
  for (const [i, m] of list.entries()) {
    const file = path.join(dir, m.id + '.pdf');
    if (!fs.existsSync(file)) {
      log(`Downloading term report ${i + 1} of ${list.length}…`);
      const r = await s.req('/data/common_handler.php?action=Student_Report::AJAX_U_Download&report_id=' + m.id + '&is_transcript=0', { binary: true });
      if (!/pdf/i.test(r.type) && r.buf.slice(0, 4).toString() !== '%PDF') continue;
      fs.writeFileSync(file, r.buf);
    }
    try { reports.push(parseReport(fs.readFileSync(file), m)); }
    catch (e) { reports.push({ ...m, kind: 'unreadable', error: e.message, subjects: [], skills: [], notes: [] }); }
  }
  return { updated: new Date().toISOString(), reports };
}

// Session from cookies captured after Microsoft sign-in (see edge-auth.cjs)
async function sessionFromCookies(cookies) {
  const s = new Session();
  for (const c of cookies) s.jar.set(c.name, c.value);
  const dash = await s.req('/content/common/dashboard.php');
  if (/login_form/.test(dash.text) || /\/login$/.test(dash.url)) { const e = new Error('MySchool session expired.'); e.code = 'NEEDS_SIGNIN'; throw e; }
  return s;
}

module.exports = { parseIcs, syncTimetable, sync, syncWith, syncReports, sessionFromCookies, subjectName, courseLanguage, hash };

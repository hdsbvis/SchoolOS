/* SchoolOS extras: timetable, widgets, study planner, grade tools, Bac estimate, flashcards, practice tests,
   focus mode, quick launcher, lock screen, wallpaper, year in review, updates and school choice.
   Loaded after the main script, so it uses its helpers ($, D, P, STATUS, api, show, openSheet, …). */

/* ---------- shared ---------- */
const pad2 = n => String(n).padStart(2, '0');
const dkey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const TT = () => D.timetable || [];
const subjOf = code => D.courses?.[code]?.subject || String(code).replace(/^S\d/, '');
const hm = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: is12() });
const lessonsOn = key => TT().map((l, i) => ({ ...l, i })).filter(l => dkey(new Date(l.start)) === key);
const testsOn = key => D.assignments.filter(a => a.due === key && isTest(a));
let STORE = {};
const saveStore = k => api('/api/store', { k, v: STORE[k] ?? null });

window.SCHOOLS = [
  { n: 'Alicante', lat: 38.37, lon: -0.42 }, { n: 'Bergen', lat: 52.67, lon: 4.70 },
  { n: 'Brussels I', lat: 50.80, lon: 4.37 }, { n: 'Brussels II', lat: 50.85, lon: 4.44 }, { n: 'Brussels III', lat: 50.81, lon: 4.39 }, { n: 'Brussels IV', lat: 50.89, lon: 4.33 },
  { n: 'Frankfurt', lat: 50.13, lon: 8.67 }, { n: 'Karlsruhe', lat: 49.02, lon: 8.37 },
  { n: 'Luxembourg I', lat: 49.63, lon: 6.16 }, { n: 'Luxembourg II', lat: 49.61, lon: 6.07 },
  { n: 'Mol', lat: 51.22, lon: 5.08 }, { n: 'Munich', lat: 48.10, lon: 11.65 }, { n: 'Varese', lat: 45.81, lon: 8.82 }
];
const mySchool = () => SCHOOLS.find(s => s.n === (STATUS.profile?.school || D.school)) || SCHOOLS.find(s => s.n === 'Luxembourg II');

/* ---------- wallpaper (wraps applyPrefs so every preference change also updates it) ---------- */
document.body.insertAdjacentHTML('afterbegin', '<div class="wall" id="wall"></div>');
function applyWall(p) {
  const r = document.documentElement; r.dataset.wall = p.wall || 'none';
  if (p.wall === 'image') r.style.setProperty('--wall-img', `url("/api/wallpaper?t=${STORE.wallAt || 0}")`);
}
{ const base = applyPrefs; applyPrefs = function (p) { base(p); applyWall(p); }; }
applyWall(P);

/* ---------- study planner ---------- */
const PLAN_STEPS = [
  { off: -6, ic: '📘', label: 'Learn it: read or make your learning guide', kind: 'learn' },
  { off: -4, ic: '🃏', label: 'Flashcards: go through the key facts', kind: 'cards' },
  { off: -2, ic: '📝', label: 'Practice test: answer it like the real thing', kind: 'quiz' },
  { off: -1, ic: '⚡', label: 'Quick review of what you got wrong, then sleep early', kind: 'review' }
];
function planFor(a) {
  const n = dayDiff(a.due); if (n < 1 || n > 21) return [];
  // enough time: fixed days before the test. Less time: squeeze the most useful steps into the days left
  const picks = n >= 6 ? PLAN_STEPS.map((s, j) => [j, n + s.off]) : (n >= 4 ? [0, 1, 2, 3] : n === 3 ? [0, 2, 3] : n === 2 ? [0, 3] : [3]).map((j, k, arr) => [j, arr.length === 1 ? 0 : Math.round(k * (n - 1) / (arr.length - 1))]);
  return picks.map(([j, d]) => { const s = PLAN_STEPS[j], id = a.id + ':' + s.off; return { ...s, id, a, date: dkey(addDays(today, d)), done: !!STORE.plan?.[id] }; });
}
const planAll = () => D.assignments.filter(a => isTest(a) && isOpen(a) && !STORE.planOff?.[a.id]).flatMap(planFor);
function togglePlan(id) { STORE.plan = STORE.plan || {}; if (STORE.plan[id]) delete STORE.plan[id]; else STORE.plan[id] = 1; saveStore('plan'); renderWidgets(); renderCal(); if (calMode === 'week') renderWeek(); }
function runPlanStep(s) {
  if (s.kind === 'learn') return askAI(s.a.id, 'learn');
  if (s.kind === 'cards') return studyFor(s.a.id, 'cards');
  if (s.kind === 'quiz') return studyFor(s.a.id, 'quiz');
  openSheet('a', s.a.id);
}
window.calExtras = key => planAll().filter(s => s.date === key).map(s => `<div class="ev study ${s.done ? 'done' : ''}" data-open="plan:${esc(s.id)}" title="${esc(s.label)}">${s.ic} ${esc(s.a.subject)}</div>`).join('');

/* ---------- widgets ---------- */
const WIDGETS = {
  today: { n: 'Timetable', w2: true }, next: { n: 'Next lesson' }, countdown: { n: 'Next test' }, plan: { n: 'Study plan' },
  weather: { n: 'Weather' }, todo: { n: 'To-do' }, focus: { n: 'Focus' }, music: { n: 'Music' },
  streak: { n: 'Study streak' }, goals: { n: 'Goals' }, absences: { n: 'Teacher absences', w2: true }
};
let wEditing = false;
const wList = () => (STORE.widgets || ['today', 'countdown', 'plan']).filter(k => WIDGETS[k]);
function nextSchoolDay() { for (let i = 0; i < 10; i++) { const k = dkey(addDays(today, i)); const L = lessonsOn(k); if (L.length && (i > 0 || new Date(L.at(-1).end) > new Date())) return { key: k, L, i }; } return null; }
function lessonHTML(l) {
  const now = Date.now(), s = new Date(l.start), e = new Date(l.end), cur = s <= now && now < e;
  const test = testsOn(dkey(s)).some(a => a.course === l.course);
  const moved = l.roomWas && l.roomWas !== l.room, away = absentFor(l);
  return `<div class="les ${e < now ? 'past' : ''} ${cur ? 'now' : ''} ${test ? 'has-test' : ''} ${moved ? 'moved' : ''} ${away ? 'away' : ''}" style="${cur ? `--p:${((now - s) / (e - s) * 100).toFixed(1)}%` : ''}" data-open="lesson:${l.i}" title="${esc(subjOf(l.course) + (test ? ' · test today' : '') + (moved ? ' · room changed, was ' + l.roomWas : '') + (away ? ' · teacher absent (absence board)' : ''))}"><b>${esc(subjOf(l.course))}</b><span>${hm(l.start)}${l.room ? ' · ' + (moved ? '<em>' + esc(l.room) + '</em>' : esc(l.room)) : ''}${away ? ' · <b class="away-tag">teacher away</b>' : ''}</span></div>`;
}
// lessons that disappeared from the timetable since the last sync (cancelled)
const cancelledOn = k => (D.cancelled || []).filter(c => dkey(new Date(c.start)) === k);
const W = {
  today() {
    if (!TT().length) return `<div class="grow sm">Your timetable shows up here after the next sync.</div><div class="wfoot"><button class="btn small" onclick="$('#syncBtn').click()">Sync now</button></div>`;
    const d = nextSchoolDay(); if (!d) return `<div class="big">No lessons</div><div class="sm">Nothing in the next 10 days. Enjoy the break.</div>`;
    const label = d.i === 0 ? 'Today' : d.i === 1 ? 'Tomorrow' : fmt(d.key, { weekday: 'long' });
    let html = '', prev = null;
    for (const l of d.L) { if (prev && new Date(l.start) - new Date(prev.end) >= 15 * 6e4) html += '<div class="gap"></div>'; html += lessonHTML(l); prev = l; }
    for (const c of cancelledOn(d.key)) html += `<div class="les cancelled" title="No longer on your timetable"><b>${esc(subjOf(c.course))}</b><span>${hm(c.start)} · cancelled</span></div>`;
    return `<div class="sm" style="margin:-4px 0 10px">${label} · ${d.L.length} lessons · ${hm(d.L[0].start)}–${hm(d.L.at(-1).end)}</div><div class="tt">${html}</div>`;
  },
  next() {
    const now = Date.now(), L = TT().map((l, i) => ({ ...l, i })), cur = L.find(l => new Date(l.start) <= now && now < new Date(l.end)), nx = L.find(l => new Date(l.start) > now);
    if (!cur && !nx) return `<div class="sm">${TT().length ? 'No more lessons this year.' : 'Sync to load your timetable.'}</div>`;
    const mins = t => { const m = Math.round((new Date(t) - now) / 6e4); return m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : Math.round(m / 1440) + ' days'; };
    const l = cur || nx;
    return `<div class="grow click" data-open="lesson:${l.i}"><div class="big">${esc(subjOf(l.course))}</div><div class="sm">${l.room ? 'Room ' + esc(l.room) + ' · ' : ''}${hm(l.start)}–${hm(l.end)}</div></div><div class="wfoot sm">${cur ? `Now · ends in ${mins(cur.end)}${nx ? ` · then ${esc(subjOf(nx.course))}` : ''}` : `Starts in ${mins(nx.start)}`}</div>`;
  },
  countdown() {
    const t = sortedA().find(a => isTest(a) && isOpen(a));
    if (!t) return `<div class="big">No tests</div><div class="sm">Nothing scheduled. Nice.</div>`;
    const n = dayDiff(t.due);
    return `<div class="grow click" data-open="a:${t.id}"><div class="big">${n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'In ' + n + ' days'}</div><div class="sm">${esc(t.subject)} · ${esc(t.title)}</div></div><div class="wfoot"><button class="btn small" data-study="cards:${t.id}">🃏 Cards</button><button class="btn small" data-study="quiz:${t.id}">📝 Test me</button></div>`;
  },
  plan() {
    const k = dkey(today), L = planAll().filter(s => s.date === k);
    if (!L.length) { const nx = planAll().find(s => s.date > k); return `<div class="big" style="font-size:22px">Nothing to revise today</div><div class="sm">${nx ? `Next: ${nx.ic} ${esc(nx.a.subject)} on ${fmt(nx.date, { weekday: 'long' })}` : 'Your revision plan fills in when a test comes up.'}</div>`; }
    return `<div class="grow">${L.map(s => `<div class="plan-row ${s.done ? 'done' : ''}" data-open="plan:${esc(s.id)}"><button class="check ${s.done ? 'on' : ''}" data-plan="${esc(s.id)}"></button><span>${s.ic} <b>${esc(s.a.subject)}</b> · ${esc(s.label.split(':')[0])}</span></div>`).join('')}</div>`;
  },
  weather() {
    const w = weather.data; if (!w) { loadWeather(); return `<div class="sm">Loading the weather…</div>`; }
    const c = w.current, d = w.daily;
    return `<div class="grow"><div class="big">${wIcon(c.weather_code)} ${Math.round(c.temperature_2m)}°</div><div class="sm">${esc(wText(c.weather_code))} · ${esc(mySchool().n)}</div></div><div class="wfoot sm" style="gap:14px">${d.time.slice(0, 3).map((t, i) => `<span>${i ? fmt(t, { weekday: 'short' }) : 'Today'} ${wIcon(d.weather_code[i])} ${Math.round(d.temperature_2m_max[i])}°/${Math.round(d.temperature_2m_min[i])}°${d.precipitation_probability_max[i] >= 40 ? ' ☂' : ''}</span>`).join('')}</div>`;
  },
  todo() {
    const L = STORE.todo || [];
    return `<div class="todo-list grow">${L.length ? L.map((t, i) => `<label class="${t.done ? 'done' : ''}"><input type="checkbox" data-todo="${i}" ${t.done ? 'checked' : ''}><span>${esc(t.t)}</span></label>`).join('') : '<span class="sm" style="margin:0">Nothing on your list.</span>'}</div><div class="wfoot"><input class="input sm" id="todoIn" placeholder="Add something…" maxlength="120">${L.some(t => t.done) ? '<button class="btn small ghost" data-todo-clear="1">Clear done</button>' : ''}</div>`;
  },
  focus() {
    const m = (STORE.focus || {})[dkey(today)] || 0, wk = Object.entries(STORE.focus || {}).filter(([k]) => k > dkey(addDays(today, -7))).reduce((s, [, v]) => s + v, 0);
    return `<div class="grow"><div class="big">${m} min</div><div class="sm">focused today · ${wk} min this week</div></div><div class="wfoot"><button class="btn small primary" onclick="openFocus()">Start focus</button></div>`;
  },
  music() { return `<div class="sm">Controls whatever is playing on this PC.</div><div class="media"><button data-media="prev" title="Previous">⏮</button><button class="main" data-media="play" title="Play / pause">⏯</button><button data-media="next" title="Next">⏭</button></div>`; },
  streak() {
    const s = studyStats(), max = Math.max(25, ...s.week.map(d => d.min));
    return `<div class="grow"><div class="big">${s.streak ? '🔥 ' + s.streak + (s.streak === 1 ? ' day' : ' days') : 'No streak yet'}</div>
      <div class="sm">${s.streak ? (s.todayDone ? 'Today counts ✓' : 'Study today to keep it going') : `${STUDY_MIN.focus} min of focus or ${STUDY_MIN.cards} flashcards starts one`}${s.best > s.streak ? ` · best ${s.best}` : ''}</div>
      <div class="sbars">${s.week.map(d => `<div title="${esc(d.label)}: ${d.min} min focus, ${d.cards} cards"><i style="height:${Math.max(3, d.min / max * 100)}%" class="${d.ok ? 'ok' : ''}"></i><span>${d.short}</span></div>`).join('')}</div></div>
      <div class="wfoot sm">${s.weekMin} min focus · ${s.weekCards} cards this week</div>`;
  },
  goals() {
    const G = goalRows();
    if (!G.length) return `<div class="grow sm">Set a target average for a subject and see what you need on the next test.</div><div class="wfoot"><button class="btn small" onclick="show('grades')">Set goals</button></div>`;
    return `<div class="grow goal-mini">${G.slice(0, 4).map(g => `<div data-open="s:${esc(g.s)}"><span>${esc(g.s)}</span><b class="${g.ok ? 'ok' : ''}">${g.ok ? '✓ ' + g.cur.toFixed(1) : g.r.need > MAX ? 'out of reach' : 'need ' + g.r.need.toFixed(1)}</b></div>`).join('')}</div><div class="wfoot sm">${G.filter(g => g.ok).length} of ${G.length} goals reached</div>`;
  },
  absences() {
    const A = ABSD; if (!A) { loadAbsences(); return `<div class="sm">Loading…</div>`; }
    if (!A.connected) return `<div class="grow sm">See which teachers are away, from the school's absence board. Sign in once with your school Microsoft 365 account.</div><div class="wfoot"><button class="btn small primary" data-abs="connect" ${A.busy ? 'disabled' : ''}>${A.busy ? 'Signing in…' : 'Connect'}</button></div>`;
    const days = absDays();
    const foot = `<div class="wfoot sm">${A.needsSignin ? '<button class="btn small" data-abs="connect">Sign in again</button>' : ''}<span>${A.busy ? 'Updating…' : A.updated ? 'Updated ' + ago(A.updated) : ''}</span><button class="btn small ghost" data-abs="refresh" title="Check the board now" ${A.busy ? 'disabled' : ''}>↻</button></div>`;
    if (!days.length) return `<div class="grow"><div class="big" style="font-size:22px">No absences</div><div class="sm">${A.lastError && !A.list?.length ? esc(A.lastError) : 'Nobody is on the board for today or later.'}</div></div>${foot}`;
    const { date, list } = days[0];
    const mine = list.flatMap(t => t.lessons.filter(isMine).map(l => ({ ...l, teacher: t.teacher })));
    const lesson = l => `<span class="abs-l ${isMine(l) ? 'mine' : ''}">P${l.period ?? '?'} ${esc(isMine(l) ? subjOf(l.course) : l.course)}${l.room ? ' · ' + esc(l.room) : ''}${l.substitute ? ' · <i>' + esc(l.substitute) + '</i>' : ''}</span>`;
    return `<div class="sm" style="margin:-4px 0 8px">${esc(absDayLabel(date))} · ${list.length} ${list.length === 1 ? 'teacher' : 'teachers'} away${days.length > 1 ? ` · then ${esc(absDayLabel(days[1].date).toLowerCase())}` : ''}</div>
      ${mine.length ? `<div class="abs-mine">${mine.map(l => `<div><b>${esc(subjOf(l.course))}</b> · period ${l.period ?? '?'}${l.room ? ' · ' + esc(l.room) : ''}<span>${l.substitute ? 'Substitute: ' + esc(l.substitute) : 'Teacher absent'}</span></div>`).join('')}</div>` : `<div class="sm abs-none">None of your lessons are affected.</div>`}
      <div class="abs-list grow">${list.map(t => `<div class="abs-t ${t.lessons.some(isMine) ? 'mine' : ''}"><b>${esc(t.teacher)}</b><div>${t.lessons.length ? t.lessons.map(lesson).join('') : '<span class="abs-l">all day</span>'}</div></div>`).join('')}</div>${foot}`;
  }
};

/* ---------- teachers' absences (the school's board, read by the server) ---------- */
var ABSD = null, absLoading = false;   // var: the timetable asks before this line runs
const isMine = l => !!D.courses?.[l.course];
const absDays = () => {
  const k = dkey(today), by = {};
  for (const t of ABSD?.list || []) if (t.date && t.date >= k) (by[t.date] ||= []).push(t);
  return Object.keys(by).sort().map(date => ({ date, list: by[date] }));
};
const absDayLabel = d => d === dkey(today) ? 'Today' : d === dkey(addDays(today, 1)) ? 'Tomorrow' : fmt(d, { weekday: 'long', day: 'numeric', month: 'short' });
// is the teacher of this lesson (from the timetable) on the board for that day?
// when the course has more than one lesson that day, the period number picks the right one: the school's periods
// are the distinct start times across the whole timetable, in order
function absentFor(l) {
  const k = dkey(new Date(l.start));
  const hits = (ABSD?.list || []).filter(t => t.date === k).flatMap(t => t.lessons.filter(x => x.course === l.course));
  if (!hits.length) return false;
  const same = TT().filter(x => x.course === l.course && dkey(new Date(x.start)) === k);
  if (same.length < 2 || hits.some(x => x.period == null)) return true;
  const mod = t => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
  const slots = [...new Set(TT().map(x => mod(x.start)))].sort((a, b) => a - b);
  const p = slots.indexOf(mod(l.start)) + 1;
  return hits.some(x => x.period === p) || !same.some(x => hits.some(h => h.period === slots.indexOf(mod(x.start)) + 1));
}
async function loadAbsences() {
  if (absLoading) return; absLoading = true;
  try { ABSD = await api('/api/absences'); } catch { ABSD = ABSD || { list: [] }; } finally { absLoading = false; }
  renderWidgets(); renderSetExtras();
}
let absWatch = null;
function watchAbsences(after) {
  clearInterval(absWatch);
  absWatch = setInterval(async () => {
    await loadAbsences();
    if (ABSD?.busy) return;
    clearInterval(absWatch); after?.();
  }, 3000);
}
async function connectAbsences() {
  const r = await api('/api/absences/connect', {}); if (r.error) return toast(r.error);
  const done = () => {
    if (ABSD?.connected && !ABSD.lastError) {
      toast('Absence board connected ✓');
      if (!wList().includes('absences')) setWidgets([...wList(), 'absences']);
    } else toast('Could not connect: ' + (ABSD?.lastError || 'sign-in did not finish'));
  };
  if (r.remote) openRemoteSignin({ title: 'Sign in to Microsoft 365', note: 'This is a browser on your SchoolOS server. Sign in with your school email and password (the same as MySchool) and choose "Yes" when it asks to stay signed in. You only do this once.', onEnd: () => watchAbsences(done) });
  else { toast('Sign in with your school email and password (same as MySchool) in the window that just opened'); watchAbsences(done); }
  ABSD = { ...(ABSD || {}), busy: true }; renderWidgets(); renderSetExtras();
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-abs]'); if (!b) return;
  e.stopPropagation();
  const k = b.dataset.abs;
  if (k === 'connect') return connectAbsences();
  if (k === 'refresh') { await api('/api/absences/refresh', {}); ABSD = { ...ABSD, busy: true }; renderWidgets(); renderSetExtras(); return watchAbsences(() => toast(ABSD?.lastError ? 'Could not update: ' + ABSD.lastError : 'Absences updated ✓')); }
  if (k === 'disconnect') { if (!confirm('Disconnect the absence board? SchoolOS forgets the Microsoft 365 sign-in on ' + (CLOUD ? 'your server.' : 'this computer.'))) return; await api('/api/absences/disconnect', {}); await loadAbsences(); toast('Absence board disconnected'); }
});
setInterval(() => { if (document.visibilityState === 'visible') loadAbsences(); }, 10 * 60e3);

/* ---------- study streak: a day counts with 10+ minutes of focus or 10+ flashcards ---------- */
const STUDY_MIN = { focus: 10, cards: 10 };
function studyStats() {
  const F = STORE.focus || {}, C = STORE.cards || {};
  const ok = k => (F[k] || 0) >= STUDY_MIN.focus || (C[k] || 0) >= STUDY_MIN.cards;
  const t = dkey(today), todayDone = ok(t);
  let streak = 0; for (let i = todayDone ? 0 : 1; i < 400 && ok(dkey(addDays(today, -i))); i++) streak++;
  const days = [...new Set([...Object.keys(F), ...Object.keys(C)])].filter(ok).sort();
  let best = 0, run = 0, prev = null;
  for (const k of days) { run = prev && dkey(addDays(new Date(prev + 'T12:00'), 1)) === k ? run + 1 : 1; best = Math.max(best, run); prev = k; }
  const week = [6, 5, 4, 3, 2, 1, 0].map(i => { const d = addDays(today, -i), k = dkey(d); return { k, min: F[k] || 0, cards: C[k] || 0, ok: ok(k), short: d.toLocaleDateString('en-GB', { weekday: 'narrow' }), label: d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) }; });
  return { streak, best: Math.max(best, streak), todayDone, week, weekMin: week.reduce((s, d) => s + d.min, 0), weekCards: week.reduce((s, d) => s + d.cards, 0) };
}

/* ---------- goals: a target average per subject ---------- */
function goalRows() {
  const by = bySubject(), G = STORE.goals || {};
  return Object.keys(G).filter(s => by[s]?.length).sort().map(s => { const L = by[s], cur = avgOf(L), goal = G[s], r = needFor(L, goal, typicalWeight(L)); return { s, goal, cur, r, ok: cur >= goal }; });
}
function setGoal(s, v) { STORE.goals = { ...(STORE.goals || {}) }; if (v) STORE.goals[s] = Math.min(MAX, Math.max(1, +v)); else delete STORE.goals[s]; saveStore('goals'); renderGradeTools(); renderWidgets(); }
window.setGoal = setGoal;
function renderWidgets() {
  const el = $('#widgets'); if (!el) return;
  const list = wList();
  el.classList.toggle('editing', wEditing);
  el.innerHTML = list.map(k => `<div class="card widget ${WIDGETS[k].w2 ? 'w2' : ''}" data-w="${k}" draggable="${wEditing}"><div class="wh"><span>${WIDGETS[k].n}</span><button class="x" data-wremove="${k}" title="Remove">✕</button></div>${(() => { try { return W[k](); } catch (e) { return '<div class="sm">Could not show this.</div>'; } })()}</div>`).join('')
    + (wEditing ? `<div class="card widget add"><b>Add a widget</b><div class="opts">${Object.keys(WIDGETS).filter(k => !list.includes(k)).map(k => `<button class="btn small" data-wadd="${k}">${WIDGETS[k].n}</button>`).join('') || '<span class="sm">All widgets are on.</span>'}</div><button class="btn small primary" data-wdone="1">Done</button></div>` : '');
  $('#wEdit').textContent = wEditing ? 'Done' : 'Edit widgets';
}
const setWidgets = L => { STORE.widgets = L; saveStore('widgets'); renderWidgets(); };
$('#wEdit').onclick = () => { wEditing = !wEditing; renderWidgets(); };
document.addEventListener('click', e => {
  const t = e.target;
  const rm = t.closest('[data-wremove]'); if (rm) { e.stopPropagation(); return setWidgets(wList().filter(k => k !== rm.dataset.wremove)); }
  const add = t.closest('[data-wadd]'); if (add) return setWidgets([...wList(), add.dataset.wadd]);
  if (t.closest('[data-wdone]')) { wEditing = false; return renderWidgets(); }
  const pl = t.closest('[data-plan]'); if (pl) { e.stopPropagation(); return togglePlan(pl.dataset.plan); }
  const md = t.closest('[data-media]'); if (md) { api('/api/media', { key: md.dataset.media }); md.animate([{ transform: 'scale(.9)' }, { transform: 'none' }], { duration: 200 }); return; }
  const st = t.closest('[data-study]'); if (st) { e.stopPropagation(); const [k, id] = st.dataset.study.split(':'); return studyFor(id, k); }
  if (t.closest('[data-todo-clear]')) { STORE.todo = (STORE.todo || []).filter(x => !x.done); saveStore('todo'); return renderWidgets(); }
}, true);
document.addEventListener('change', e => { const c = e.target.closest('[data-todo]'); if (!c) return; STORE.todo[+c.dataset.todo].done = c.checked; saveStore('todo'); renderWidgets(); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'todoIn' && e.target.value.trim()) { STORE.todo = [...(STORE.todo || []), { t: e.target.value.trim() }]; saveStore('todo'); renderWidgets(); $('#todoIn')?.focus(); } });
// drag to reorder while editing
let dragW = null;
document.addEventListener('dragstart', e => { const w = e.target.closest?.('#widgets .widget[data-w]'); if (w && wEditing) { dragW = w.dataset.w; e.dataTransfer.effectAllowed = 'move'; } });
document.addEventListener('dragover', e => { const w = e.target.closest?.('#widgets .widget[data-w]'); if (dragW && w) { e.preventDefault(); $$('#widgets .widget').forEach(x => x.classList.toggle('drag-over', x === w)); } });
document.addEventListener('drop', e => {
  const w = e.target.closest?.('#widgets .widget[data-w]'); if (!dragW || !w) return; e.preventDefault();
  const L = wList().filter(k => k !== dragW); L.splice(L.indexOf(w.dataset.w) + (w.dataset.w === dragW ? 0 : 0), 0, dragW); dragW = null; setWidgets(L);
});
document.addEventListener('dragend', () => { dragW = null; $$('#widgets .widget').forEach(x => x.classList.remove('drag-over')); });
setInterval(() => { if ($('#v-overview').classList.contains('active') && !wEditing && !document.activeElement?.closest?.('#widgets')) renderWidgets(); }, 30000);

/* weather (Open-Meteo, no account needed; only the school's location is sent) */
const weather = { data: null, at: 0, loading: false };
async function loadWeather() {
  if (weather.loading || Date.now() - weather.at < 30 * 6e4) return; weather.loading = true;
  try {
    const s = mySchool();
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${s.lat}&longitude=${s.lon}&current=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3`);
    weather.data = await r.json(); weather.at = Date.now();
  } catch (e) { weather.data = null; }
  weather.loading = false; renderWidgets();
}
const wIcon = c => c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 67 ? '🌧️' : c <= 77 ? '❄️' : c <= 82 ? '🌦️' : c <= 86 ? '🌨️' : '⛈️';
const wText = c => c === 0 ? 'Clear' : c <= 2 ? 'Partly cloudy' : c === 3 ? 'Cloudy' : c <= 48 ? 'Fog' : c <= 57 ? 'Drizzle' : c <= 67 ? 'Rain' : c <= 77 ? 'Snow' : c <= 82 ? 'Showers' : c <= 86 ? 'Snow showers' : 'Thunderstorm';

/* ---------- calendar: week view with the timetable ---------- */
let calMode = 'month', wk = addDays(today, -((today.getDay() + 6) % 7));
$('#calMode').onclick = e => { const b = e.target.closest('button'); if (!b) return; calMode = b.dataset.m; $$('#calMode button').forEach(x => x.classList.toggle('on', x === b)); $('#cal').style.display = calMode === 'month' ? '' : 'none'; $('#week').style.display = calMode === 'week' ? '' : 'none'; calMode === 'week' ? renderWeek() : renderCal(); };
{
  const p = $('#calPrev').onclick, n = $('#calNext').onclick, t = $('#calToday').onclick;
  $('#calPrev').onclick = () => calMode === 'week' ? (wk = addDays(wk, -7), renderWeek()) : p();
  $('#calNext').onclick = () => calMode === 'week' ? (wk = addDays(wk, 7), renderWeek()) : n();
  $('#calToday').onclick = () => calMode === 'week' ? (wk = addDays(today, -((today.getDay() + 6) % 7)), renderWeek()) : t();
}
function renderWeek() {
  const days = [0, 1, 2, 3, 4].map(i => addDays(wk, i)), keys = days.map(dkey);
  $('#calTitle').textContent = `${days[0].toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${days[4].toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const all = keys.flatMap(lessonsOn), H = 52;
  const mins = d => d.getHours() * 60 + d.getMinutes();
  const from = Math.min(8 * 60, ...all.map(l => mins(new Date(l.start)))), to = Math.max(17 * 60, ...all.map(l => mins(new Date(l.end))));
  const h0 = Math.floor(from / 60), h1 = Math.ceil(to / 60), height = (h1 - h0) * H;
  const y = d => (mins(d) - h0 * 60) / 60 * H;
  let html = '<div class="wd"></div>' + days.map((d, i) => `<div class="wd ${d.getTime() === today.getTime() ? 'today' : ''}"><b>${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })}</b>${calExtras(keys[i])}${D.assignments.filter(a => a.due === keys[i]).map(a => `<div class="ev ${isTest(a) ? 'test' : ''}" data-open="a:${a.id}">${esc(a.subject)} · ${esc(a.title)}</div>`).join('')}</div>`).join('');
  html += `<div class="hours" style="height:${height}px">${Array.from({ length: h1 - h0 }, (_, i) => `<span style="top:${i * H}px">${pad2(h0 + i)}:00</span>`).join('')}</div>`;
  html += days.map((d, i) => {
    const now = new Date(), isToday = d.getTime() === today.getTime();
    return `<div class="col" style="height:${height}px;--hour:${H}px">${lessonsOn(keys[i]).map(l => { const s = new Date(l.start), e = new Date(l.end), test = testsOn(keys[i]).some(a => a.course === l.course); return `<div class="les ${test ? 'test' : ''}" style="top:${y(s)}px;height:${Math.max(18, y(e) - y(s) - 2)}px" data-open="lesson:${l.i}"><b>${esc(subjOf(l.course))}</b><span>${hm(l.start)}${l.room ? ' · ' + esc(l.room) : ''}</span></div>`; }).join('')}${isToday && mins(now) >= h0 * 60 && mins(now) <= h1 * 60 ? `<div class="nowline" style="top:${y(now)}px"></div>` : ''}</div>`;
  }).join('');
  $('#week').innerHTML = TT().length ? html : `<div class="empty" style="grid-column:1/-1;border:0"><b>No timetable yet</b>It is downloaded from MySchool on the next sync.</div>`;
}

/* ---------- grade calculator + Bac estimate ---------- */
function needFor(list, target, w) {
  let S = 0, Wt = 0; list.forEach(g => { const k = g.weight || 1; S += g.grade * k; Wt += k; });
  return { need: (target * (Wt + w) - S) / w, best: (S + MAX * w) / (Wt + w), worst: S / (Wt + w), cur: Wt ? S / Wt : 0 };
}
function needText(r, target) {
  if (r.need > MAX) return `Not possible with one test: even a 10 only gets you to <b>${r.best.toFixed(2)}</b>. Aim for that, or plan on two good tests.`;
  if (r.need <= 0) return `You're safe: even a 0 keeps you at <b>${r.worst.toFixed(2)}</b>, which is ${r.worst >= target ? 'still above' : 'close to'} ${target}.`;
  return `<b class="n">${r.need.toFixed(1)} / 10</b>on the next test brings your average from ${r.cur.toFixed(2)} to ${target}.`;
}
const typicalWeight = L => { const t = L.filter(g => /test/i.test(g.type)).map(g => g.weight || 1); return t.length ? t.sort((a, b) => t.filter(x => x === a).length - t.filter(x => x === b).length).pop() : (L[0]?.weight || 1); };
function renderGradeTools() {
  const el = $('#gradeTools'); if (!el) return;
  const by = bySubject(), subs = Object.keys(by).sort();
  const c = STORE.calc || {}, sub = subs.includes(c.sub) ? c.sub : subs[0];
  const L = by[sub] || [], cur = avgOf(L), target = c.target ?? Math.min(MAX, Math.ceil((cur + .3) * 2) / 2), w = c.w ?? typicalWeight(L);
  // Bac: preliminary 50% (A 40% + B 60%), written exams 35%, oral exams 15%
  const tests = D.grades.filter(g => /test|exam/i.test(g.type)), other = D.grades.filter(g => !/test|exam/i.test(g.type));
  const b = STORE.bac || {}, A = +(b.A ?? (other.length ? overallAvg(other) : overallAvg(D.grades)).toFixed(1)), B = +(b.B ?? (tests.length ? overallAvg(tests) : overallAvg(D.grades)).toFixed(1));
  const Wr = +(b.W ?? overallAvg(D.grades).toFixed(1)), O = +(b.O ?? overallAvg(D.grades).toFixed(1));
  const fin = .5 * (.4 * A + .6 * B) + .35 * Wr + .15 * O, stage = +((D.className || '').match(/S(\d)/) || [, 0])[1];
  el.innerHTML = `<div class="card tool"><h3>🎯 What do I need?</h3><div class="sm meta" style="margin:0">The mark you need on your next test to reach a target average.</div>
    ${subs.length ? `<div class="row"><div><label>Subject</label><select class="input" id="cSub">${subs.map(s => `<option ${s === sub ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div><div style="flex:.5"><label>Target average</label><input class="input" id="cTarget" type="number" min="1" max="10" step="0.5" value="${target}"></div><div style="flex:.5"><label>Test weight</label><input class="input" id="cW" type="number" min="1" max="200" step="1" value="${w}"></div></div>
    <div class="answer">${needText(needFor(L, +target, +w || 1), +target)}</div>` : '<div class="answer">Your grades show up here after the first sync.</div>'}</div>
  <div class="card tool"><h3>🎓 European Bac estimate</h3><div class="sm meta" style="margin:0">${stage >= 6 ? 'Based on your marks so far. Change any number to try things out.' : 'A preview: the Bac counts from S6. Uses your current marks as a stand-in.'}</div>
    <div class="row"><div><label>A mark (class work)</label><input class="input" data-bac="A" type="number" min="0" max="10" step="0.1" value="${A}"></div><div><label>B mark (tests)</label><input class="input" data-bac="B" type="number" min="0" max="10" step="0.1" value="${B}"></div><div><label>Written exams</label><input class="input" data-bac="W" type="number" min="0" max="10" step="0.1" value="${Wr}"></div><div><label>Oral exams</label><input class="input" data-bac="O" type="number" min="0" max="10" step="0.1" value="${O}"></div></div>
    <div class="answer"><b class="n">${(fin * 10).toFixed(2)} %</b>${fin >= 5 ? 'A pass' : 'Below the 50% pass mark'} · ${fin.toFixed(2)} / 10
      <div class="bac-bars"><i style="width:${5 * (.4 * A) }%;background:#7cc4ff"></i><i style="width:${5 * (.6 * B)}%;background:#5e8bff"></i><i style="width:${3.5 * Wr}%;background:#a78bfa"></i><i style="width:${1.5 * O}%;background:#f472b6"></i></div>
      <div class="bac-legend"><span><i style="background:#7cc4ff"></i>A 20%</span><span><i style="background:#5e8bff"></i>B 30%</span><span><i style="background:#a78bfa"></i>Written 35%</span><span><i style="background:#f472b6"></i>Oral 15%</span>${Object.keys(b).length ? '<span class="link" data-bac-reset="1" style="cursor:pointer;margin-left:auto">Use my marks</span>' : ''}</div></div></div>`
    + goalsCard(subs);
}
function goalsCard(subs) {
  const G = goalRows(), free = subs.filter(s => !(STORE.goals || {})[s]);
  return `<div class="card tool goals"><h3>🏁 Goals</h3><div class="sm meta" style="margin:0">A target average per subject. SchoolOS tells you what you need on the next test to get there.</div>
    ${G.length ? `<div class="goal-list">${G.map(g => `<div class="goal ${g.ok ? 'ok' : ''}">
      <span class="gs" data-open="s:${esc(g.s)}">${esc(g.s)}</span>
      <div class="gbar"><i style="width:${Math.min(100, g.cur / MAX * 100)}%"></i><b style="left:${g.goal / MAX * 100}%" title="Goal ${g.goal}"></b></div>
      <span class="gv">${g.cur.toFixed(2)} → ${g.goal}</span>
      <span class="gn">${g.ok ? 'Reached ✓' : g.r.need > MAX ? 'Needs 2+ tests' : 'Need ' + g.r.need.toFixed(1)}</span>
      <button class="x" data-goal-del="${esc(g.s)}" title="Remove goal">✕</button></div>`).join('')}</div>` : ''}
    ${free.length ? `<div class="row" style="align-items:flex-end"><div><label>Subject</label><select class="input" id="gSub">${free.map(s => `<option>${esc(s)}</option>`).join('')}</select></div><div style="flex:.45"><label>Target</label><input class="input" id="gVal" type="number" min="1" max="10" step="0.5" value="8"></div><div style="flex:0 0 auto"><button class="btn small primary" id="gAdd">Add goal</button></div></div>` : ''}</div>`;
}
document.addEventListener('click', e => {
  const d = e.target.closest('[data-goal-del]'); if (d) return setGoal(d.dataset.goalDel, null);
  if (e.target.id === 'gAdd') { setGoal($('#gSub').value, +$('#gVal').value); toast('Goal set ✓'); }
  if (e.target.id === 'shGoal') { const s = e.target.closest('[data-subj]').dataset.subj; setGoal(s, +$('#shTarget').value); toast(`Goal for ${s}: ${$('#shTarget').value}`); openSheet('s', s); }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'cTarget' || t.id === 'cW') { STORE.calc = { ...(STORE.calc || {}), [t.id === 'cW' ? 'w' : 'target']: +t.value }; const L = bySubject()[$('#cSub').value] || []; t.closest('.tool').querySelector('.answer').innerHTML = needText(needFor(L, +$('#cTarget').value, +$('#cW').value || 1), +$('#cTarget').value); clearTimeout(t._s); t._s = setTimeout(() => saveStore('calc'), 600); }
  if (t.dataset.bac) { STORE.bac = { ...(STORE.bac || {}), [t.dataset.bac]: +t.value }; clearTimeout(t._s); t._s = setTimeout(() => { saveStore('bac'); const id = t.dataset.bac; renderGradeTools(); const n = $(`[data-bac=${id}]`); n?.focus(); n?.setSelectionRange?.(99, 99); }, 700); }
  if (t.id === 'shTarget' || t.id === 'shW') { const s = t.closest('[data-subj]').dataset.subj, L = bySubject()[s] || []; $('#shNeed').innerHTML = needText(needFor(L, +$('#shTarget').value, +$('#shW').value || 1), +$('#shTarget').value); }
});
document.addEventListener('change', e => { if (e.target.id === 'cSub') { STORE.calc = { sub: e.target.value }; saveStore('calc'); renderGradeTools(); } });
document.addEventListener('click', e => { if (e.target.closest('[data-bac-reset]')) { STORE.bac = {}; saveStore('bac'); renderGradeTools(); } });
window.afterSubjectSheet = (s, body) => {
  const L = bySubject()[s] || []; if (!L.length) return;
  const cur = avgOf(L), goal = (STORE.goals || {})[s], t = goal || Math.min(MAX, Math.ceil((cur + .3) * 2) / 2), w = typicalWeight(L);
  body.insertAdjacentHTML('beforeend', `<div class="blk tool" data-subj="${esc(s)}"><div class="blk-t" style="display:flex;justify-content:space-between"><span>What do I need?</span>${goal ? `<span class="sm">Your goal: <b>${goal}</b></span>` : ''}</div><div class="calc-inline">To reach <input class="input" id="shTarget" type="number" min="1" max="10" step="0.5" value="${t}"> with a test of weight <input class="input" id="shW" type="number" min="1" step="1" value="${w}"> <button class="btn small ghost" id="shGoal">${goal ? 'Update goal' : 'Make this my goal'}</button></div><div class="answer" id="shNeed">${needText(needFor(L, t, w), t)}</div></div>`);
};

/* ---------- assignment sheet: revision plan + study buttons ---------- */
window.afterAssignmentSheet = (a, body) => {
  if (!isTest(a) || !isOpen(a)) return;
  const steps = planFor(a), off = !!STORE.planOff?.[a.id];
  body.insertAdjacentHTML('beforeend', `<div class="blk"><div class="blk-t" style="display:flex;justify-content:space-between"><span>Revision plan</span><span class="link" style="cursor:pointer" data-planoff="${a.id}">${off ? 'Turn on' : 'Turn off'}</span></div>
    ${off ? '<div class="rich empty-r">The plan is off for this test.</div>' : steps.length ? steps.map(s => `<div class="plan-row ${s.done ? 'done' : ''}" data-open="plan:${esc(s.id)}"><button class="check ${s.done ? 'on' : ''}" data-plan="${esc(s.id)}"></button><span><b>${fmt(s.date, { weekday: 'short', day: 'numeric', month: 'short' })}</b> · ${s.ic} ${esc(s.label)}</span></div>`).join('') : '<div class="rich empty-r">The plan starts 3 weeks before the test.</div>'}
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn small" data-study="cards:${a.id}">🃏 Flashcards</button><button class="btn small" data-study="quiz:${a.id}">📝 Practice test</button></div></div>`);
};
document.addEventListener('click', e => { const p = e.target.closest('[data-planoff]'); if (!p) return; STORE.planOff = STORE.planOff || {}; const id = p.dataset.planoff; if (STORE.planOff[id]) delete STORE.planOff[id]; else STORE.planOff[id] = 1; saveStore('planOff'); openSheet('a', id); renderWidgets(); renderCal(); });

/* ---------- flashcards + practice tests ---------- */
let STUDY = { decks: [], quizzes: [], engine: false };
async function loadStudy() { STUDY = await api('/api/study').catch(() => STUDY); renderStudy(); return STUDY; }
function studyFor(id, kind) {
  const have = kind === 'cards' ? STUDY.decks.find(d => d.assignmentId === id) : STUDY.quizzes.find(q => q.assignmentId === id);
  if (have) return openSheet(kind === 'cards' ? 'deck' : 'quiz', have.id);
  makeStudy(id, kind);
}
async function makeStudy(id, kind) {
  const r = await api(kind === 'cards' ? '/api/ai/cards' : '/api/ai/quiz', { id });
  if (r.error) return toast(r.error);
  closeSheet(); show('ai'); toast(kind === 'cards' ? 'Claude is writing your flashcards…' : 'Claude is writing your practice test…');
  pollJobs(); watchStudy();
}
let studyWatch = null;
function watchStudy() {
  clearInterval(studyWatch);
  studyWatch = setInterval(async () => {
    const j = await api('/api/ai/jobs').catch(() => null); if (!j) return;
    const running = j.jobs.filter(x => ['cards', 'quiz', 'mark'].includes(x.mode) && !['done', 'error'].includes(x.status));
    if (!running.length) { clearInterval(studyWatch); await loadStudy(); const q = $('#sheetBody [data-quiz]'); if (q) openSheet('quiz', q.dataset.quiz); }
  }, 2500);
}
const srsOf = d => (STORE.srs = STORE.srs || {})[d.id] = STORE.srs[d.id] || {};
const BOX_DAYS = [0, 1, 2, 4, 8, 16];
const dueCards = d => { const s = srsOf(d), k = dkey(today); return d.cards.filter(c => !s[c.i] || s[c.i].due <= k); };
function renderStudy() {
  const el = $('#studyTools'); if (!el) return;
  const up = sortedA().filter(isOpen), tests = up.filter(isTest), rest = up.filter(a => !isTest(a));
  $('#stHint').textContent = STUDY.engine ? 'Written by Claude from your lessons and syllabus' : 'Needs the AI engine (Settings)';
  el.innerHTML = `<div class="card s-card s-new"><div class="k">New</div><div class="t">Make study material for…</div><select class="input" id="stSel">${tests.length ? `<optgroup label="Tests">${tests.map(a => `<option value="${a.id}">${esc(fmt(a.due) + ' · ' + a.subject + ' — ' + a.title)}</option>`).join('')}</optgroup>` : ''}<optgroup label="Other">${rest.map(a => `<option value="${a.id}">${esc(fmt(a.due) + ' · ' + a.subject + ' — ' + a.title)}</option>`).join('')}</optgroup></select><div class="wfoot"><button class="btn small primary" id="stCards">🃏 Flashcards</button><button class="btn small" id="stQuiz">📝 Practice test</button></div></div>`
    + STUDY.decks.map(d => { const n = dueCards(d).length; return `<div class="card s-card click" data-open="deck:${d.id}"><div class="k">🃏 Flashcards · ${esc(d.subject)}</div><div class="t">${esc(d.title)}</div><div class="meta">${d.cards.length} cards · ${n ? n + ' to review' : 'all reviewed ✓'}</div><div class="wfoot"><button class="btn small ${n ? 'primary' : ''}">Study</button></div></div>`; }).join('')
    + STUDY.quizzes.map(q => { const best = q.attempts.filter(a => a.status === 'done').map(a => a.total / a.max).sort((a, b) => b - a)[0]; return `<div class="card s-card click" data-open="quiz:${q.id}"><div class="k">📝 Practice test · ${esc(q.subject)}</div><div class="t">${esc(q.title)}</div><div class="meta">${q.questions.length} questions${best != null ? ` · best ${(best * 10).toFixed(1)} / 10` : ' · not taken yet'}</div><div class="wfoot"><button class="btn small">${q.attempts.length ? 'Try again' : 'Take test'}</button></div></div>`; }).join('');
  $('#stCards').onclick = () => $('#stSel').value && makeStudy($('#stSel').value, 'cards');
  $('#stQuiz').onclick = () => $('#stSel').value && makeStudy($('#stSel').value, 'quiz');
}
let deckRun = null;
function sheetDeck(id, body, act) {
  const d = STUDY.decks.find(x => x.id === id); if (!d) return;
  if (!deckRun || deckRun.id !== id) { const q = dueCards(d); deckRun = { id, queue: (q.length ? q : d.cards).slice(0, 20).map(c => c.i), pos: 0, res: [] }; }
  const r = deckRun, c = d.cards[r.queue[r.pos]];
  const prog = `<div class="srs-prog">${r.queue.map((_, i) => `<i class="${r.res[i] === true ? 'ok' : r.res[i] === false ? 'bad' : i === r.pos ? 'cur' : ''}"></i>`).join('')}</div>`;
  body.innerHTML = `<div class="meta"><span class="tag">${esc(d.subject)}</span><span class="tag">Flashcards</span><span class="tag">${d.cards.length} cards</span></div><h2>${esc(d.title)}</h2>${prog}` + (c ? `
    <div class="flash" id="flash"><div class="in"><div class="side"><small>Question ${r.pos + 1} / ${r.queue.length}</small>${esc(c.q)}</div><div class="side back"><small>Answer</small>${esc(c.a)}</div></div></div>
    <p class="note" style="text-align:center">Click the card or press Space to flip</p>
    <div class="srs-btns" id="srsBtns" style="visibility:hidden"><button class="btn" data-srs="0">✗ Again</button><button class="btn primary" data-srs="1">✓ Got it</button></div>`
    : `<div class="empty" style="margin-top:20px"><b>Done for now ✓</b>${r.res.filter(Boolean).length} of ${r.res.length} right. The cards you missed come back tomorrow.</div>`);
  act.innerHTML = c ? `<button class="btn ghost" data-deckdel="${d.id}">Delete deck</button>` : `<button class="btn primary" data-deckagain="${d.id}">Study all cards again</button><button class="btn ghost" data-deckdel="${d.id}">Delete deck</button>`;
}
function flip() { const f = $('#flash'); if (!f) return; f.classList.toggle('flip'); $('#srsBtns').style.visibility = 'visible'; }
document.addEventListener('click', async e => {
  if (e.target.closest('#flash')) return flip();
  const s = e.target.closest('[data-srs]');
  if (s && deckRun) {
    const d = STUDY.decks.find(x => x.id === deckRun.id), i = deckRun.queue[deckRun.pos], ok = s.dataset.srs === '1', st = srsOf(d);
    const box = ok ? Math.min(5, (st[i]?.box || 0) + 1) : 0;
    st[i] = { box, due: dkey(addDays(today, ok ? BOX_DAYS[box] : 1)) };
    deckRun.res[deckRun.pos] = ok; deckRun.pos++; saveStore('srs');
    STORE.cards = STORE.cards || {}; const ck = dkey(new Date()); STORE.cards[ck] = (STORE.cards[ck] || 0) + 1; saveStore('cards');
    openSheet('deck', deckRun.id); renderStudy(); return;
  }
  const again = e.target.closest('[data-deckagain]'); if (again) { const d = STUDY.decks.find(x => x.id === again.dataset.deckagain); deckRun = { id: d.id, queue: d.cards.map(c => c.i).slice(0, 30), pos: 0, res: [] }; return openSheet('deck', d.id); }
  const del = e.target.closest('[data-deckdel],[data-quizdel]'); if (del) { await api('/api/study/delete', { id: del.dataset.deckdel || del.dataset.quizdel }); closeSheet(); toast('Deleted'); loadStudy(); }
});
document.addEventListener('keydown', e => { if (e.key === ' ' && $('#flash') && $('#sheet').classList.contains('open') && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); flip(); } });

let quizView = {};
function sheetQuiz(id, body, act) {
  const q = STUDY.quizzes.find(x => x.id === id); if (!q) return;
  const at = quizView[id] === 'new' ? null : q.attempts[0];
  const head = `<div class="meta" data-quiz="${q.id}"><span class="tag">${esc(q.subject)}</span><span class="tag">Practice test</span><span class="tag">${q.questions.reduce((s, x) => s + x.points, 0)} points</span></div><h2>${esc(q.title)}</h2>`;
  if (at && at.status === 'marking') { body.innerHTML = head + `<div class="empty" style="margin-top:20px"><b><i class="live-dot"></i> Claude is marking your answers…</b>This takes about half a minute.</div>`; act.innerHTML = ''; watchStudy(); return; }
  if (at && at.status === 'error') { body.innerHTML = head + `<div class="empty" style="margin-top:20px"><b>Marking failed</b>${esc(at.error || '')}</div>`; act.innerHTML = `<button class="btn primary" data-quiznew="${q.id}">Try again</button>`; return; }
  if (at) {
    const pct10 = at.total / at.max * 10;
    body.innerHTML = head + `<div class="score-big">${pct10.toFixed(1)}<small style="font-size:18px;color:var(--muted)"> / 10</small></div><div class="meta">${at.total} of ${at.max} points · ${new Date(at.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
      <div class="qz">${q.questions.map((x, i) => { const m = at.marks[i] || {}; return `<div class="q"><div class="qt"><span>${i + 1}. ${esc(x.q)}</span><small>${m.score ?? 0} / ${x.points}</small></div>${x.type === 'mc' ? x.options.map((o, k) => `<div class="opt ${k === x.answer ? 'right' : +at.answers[i] === k ? 'wrong' : ''}">${esc(o)}</div>`).join('') : `<div class="fb"><b>Your answer:</b> ${esc(at.answers[i] || '(empty)')}</div><div class="fb"><b>Model answer:</b> ${esc(x.answer)}</div>`}<div class="fb">${esc(m.feedback || '')}</div></div>`; }).join('')}</div>`;
    act.innerHTML = `<button class="btn primary" data-quiznew="${q.id}">Take it again</button><button class="btn ghost" data-quizdel="${q.id}">Delete</button>`;
    return;
  }
  body.innerHTML = head + `<p class="note">Answer like it's the real test. Multiple choice is marked straight away; Claude marks the open answers.</p><div class="qz" id="qzForm">${q.questions.map((x, i) => `<div class="q"><div class="qt"><span>${i + 1}. ${esc(x.q)}</span><small>${x.points} pt</small></div>${x.type === 'mc' ? x.options.map((o, k) => `<label class="opt"><input type="radio" name="q${i}" value="${k}"><span>${esc(o)}</span></label>`).join('') : `<textarea class="input" name="q${i}" placeholder="Your answer"></textarea>`}</div>`).join('')}</div>`;
  act.innerHTML = `<button class="btn primary ai" data-quizsubmit="${q.id}">Hand in</button>`;
}
document.addEventListener('click', async e => {
  const n = e.target.closest('[data-quiznew]'); if (n) { quizView[n.dataset.quiznew] = 'new'; return openSheet('quiz', n.dataset.quiznew); }
  const s = e.target.closest('[data-quizsubmit]'); if (!s) return;
  const q = STUDY.quizzes.find(x => x.id === s.dataset.quizsubmit);
  const answers = q.questions.map((x, i) => x.type === 'mc' ? +($(`#qzForm [name=q${i}]:checked`)?.value ?? -1) : $(`#qzForm [name=q${i}]`).value);
  s.disabled = true;
  const r = await api('/api/quiz/submit', { id: q.id, answers });
  if (r.error) { s.disabled = false; return toast(r.error); }
  delete quizView[q.id]; await loadStudy(); openSheet('quiz', q.id); if (r.job) { toast('Claude is marking your answers…'); watchStudy(); }
});

/* ---------- small sheets: study session, lesson ---------- */
function sheetPlan(id, body, act) {
  const s = planAll().find(x => x.id === id); if (!s) return;
  body.innerHTML = `<div class="meta"><span class="tag">Revision plan</span><span class="tag">${esc(s.a.subject)}</span></div><h2>${s.ic} ${esc(s.label)}</h2><div class="meta" style="margin-top:8px">${fmt(s.date, { weekday: 'long', day: 'numeric', month: 'long' })} · for “${esc(s.a.title)}” on ${fmt(s.a.due, { weekday: 'long', day: 'numeric', month: 'short' })}</div>
    <div class="blk"><div class="blk-t">The whole plan</div>${planFor(s.a).map(x => `<div class="plan-row ${x.done ? 'done' : ''}" data-open="plan:${esc(x.id)}"><button class="check ${x.done ? 'on' : ''}" data-plan="${esc(x.id)}"></button><span><b>${fmt(x.date, { weekday: 'short', day: 'numeric' })}</b> · ${x.ic} ${esc(x.label)}</span></div>`).join('')}</div>`;
  act.innerHTML = `<button class="btn primary ai" id="planGo">${s.kind === 'learn' ? '📘 Learning PDF' : s.kind === 'cards' ? '🃏 Open flashcards' : s.kind === 'quiz' ? '📝 Open practice test' : 'Open the test'}</button><button class="btn" id="planDone">${s.done ? '↺ Not done' : '✓ Done'}</button>`;
  $('#planGo').onclick = () => runPlanStep(s);
  $('#planDone').onclick = () => { togglePlan(s.id); openSheet('plan', s.id); };
}
function sheetLesson(i, body, act) {
  const l = TT()[+i]; if (!l) return;
  const c = D.courses?.[l.course] || {}, key = dkey(new Date(l.start));
  const open = sortedA().filter(a => a.course === l.course && isOpen(a)).slice(0, 4);
  const notes = (D.diary || []).filter(e => e.course === l.course && e.date === key && e.notes);
  body.innerHTML = `<div class="meta"><span class="tag">${esc(l.course)}</span>${l.room ? `<span class="tag">Room ${esc(l.room)}</span>` : ''}</div><h2>${esc(subjOf(l.course))}</h2>
    <div class="meta" style="margin-top:8px">${fmt(key, { weekday: 'long', day: 'numeric', month: 'long' })} · ${hm(l.start)}–${hm(l.end)}</div>
    <div class="blk"><div class="blk-t">Teacher</div>${teacherHTML(c)}</div>
    ${notes.length ? `<div class="blk"><div class="blk-t">In this lesson</div>${notes.map(n => `<div class="lesson">${n.notes}</div>`).join('')}</div>` : ''}
    <div class="blk"><div class="blk-t">Open work in ${esc(subjOf(l.course))}</div>${open.length ? `<div class="list">${open.map(itemHTML).join('')}</div>` : '<div class="rich empty-r">Nothing open.</div>'}</div>`;
  act.innerHTML = c.subject ? `<button class="btn" data-open="s:${esc(c.subject)}">All ${esc(c.subject)} marks</button>` : '';
}

/* ---------- year in review ---------- */
function yearStats() {
  const y0 = new Date(today.getMonth() >= 7 ? today.getFullYear() : today.getFullYear() - 1, 8, 1), k0 = dkey(y0);
  const G = D.grades.filter(g => g.date >= k0), by = {}; G.forEach(g => (by[g.subject] = by[g.subject] || []).push(g));
  const many = Object.values(by).some(L => L.length >= 2);
  const subj = Object.entries(by).filter(([, L]) => L.length >= (many ? 2 : 1)).map(([s, L]) => { const s2 = [...L].sort((a, b) => a.date.localeCompare(b.date)), h = Math.floor(s2.length / 2); return { s, avg: avgOf(L), up: s2.length >= 3 ? meanOf(s2.slice(h)) - meanOf(s2.slice(0, h)) : 0 }; });
  const best = [...subj].sort((a, b) => b.avg - a.avg)[0], imp = [...subj].sort((a, b) => b.up - a.up)[0];
  const A = D.assignments.filter(a => a.due >= k0 && a.due <= dkey(today));
  const lessons = TT().filter(l => l.start >= y0.toISOString() && new Date(l.end) < new Date()).length;
  const focus = Object.entries(STORE.focus || {}).filter(([k]) => k >= k0).reduce((s, [, v]) => s + v, 0);
  return { year: `${y0.getFullYear()}–${String(y0.getFullYear() + 1).slice(2)}`, avg: G.length ? overallAvg(G) : null, grades: G.length, best, imp: imp && imp.up > .15 ? imp : null, tests: A.filter(isTest).length, done: A.filter(a => D.done[a.id]).length, total: A.length, lessons, focus, top: G.length ? Math.max(...G.map(g => g.grade)) : null };
}
function drawYear() {
  const s = yearStats(), W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const x = cv.getContext('2d'), acc = P.accent === '#ffffff' ? '#8fa8ff' : P.accent, font = getComputedStyle(document.body).fontFamily;
  const bg = x.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#0b0b10'); bg.addColorStop(1, '#000'); x.fillStyle = bg; x.fillRect(0, 0, W, H);
  const glow = x.createRadialGradient(W * .8, 150, 10, W * .8, 150, 700); glow.addColorStop(0, acc + '66'); glow.addColorStop(1, 'transparent'); x.fillStyle = glow; x.fillRect(0, 0, W, H);
  const name = STATUS.profile?.name || D.student || 'My';
  x.fillStyle = '#fff'; x.font = `600 34px ${font}`; x.fillText('SchoolOS', 80, 110);
  x.fillStyle = '#9a9aa0'; x.font = `400 30px ${font}`; x.fillText(`${s.year} · ${D.className || ''} · ${D.school || ''}`, 80, 160);
  x.fillStyle = '#fff'; x.font = `700 92px ${font}`; x.fillText(`${name}'s year`, 80, 290);
  x.fillText('in review', 80, 390);
  const tiles = [
    ['Average', s.avg != null ? s.avg.toFixed(2) : '—', '/ 10 across all subjects'],
    ['Best subject', s.best ? s.best.s : '—', s.best ? 'average ' + s.best.avg.toFixed(2) : ''],
    ['Most improved', s.imp ? s.imp.s : '—', s.imp ? '+' + s.imp.up.toFixed(1) + ' since the start' : 'keep going'],
    ['Highest mark', s.top != null ? String(s.top) : '—', `${s.grades} marks this year`],
    ['Tests taken', String(s.tests), `${s.done} tasks ticked off`],
    [s.lessons ? 'Lessons' : 'Focus time', s.lessons ? String(s.lessons) : s.focus + ' min', s.lessons ? `and ${s.focus} min in focus mode` : 'in focus mode']
  ];
  tiles.forEach(([k, v, sub], i) => {
    const cx = 80 + (i % 2) * 470, cy = 470 + Math.floor(i / 2) * 260;
    x.fillStyle = 'rgba(255,255,255,.06)'; x.strokeStyle = 'rgba(255,255,255,.14)'; x.lineWidth = 2;
    x.beginPath(); x.roundRect(cx, cy, 450, 230, 30); x.fill(); x.stroke();
    x.fillStyle = '#9a9aa0'; x.font = `500 26px ${font}`; x.fillText(k.toUpperCase(), cx + 34, cy + 56);
    x.fillStyle = '#fff'; let fs = 70; x.font = `700 ${fs}px ${font}`; while (x.measureText(v).width > 390 && fs > 30) { fs -= 4; x.font = `700 ${fs}px ${font}`; } x.fillText(v, cx + 34, cy + 140);
    x.fillStyle = '#b0b0b6'; x.font = `400 24px ${font}`; x.fillText(sub, cx + 34, cy + 190);
  });
  x.fillStyle = acc; x.fillRect(80, 1268, 60, 6);
  x.fillStyle = '#6e6e73'; x.font = `400 24px ${font}`; x.fillText('Made with SchoolOS · github.com/hdsbvis/SchoolOS', 160, 1280);
  return cv.toDataURL('image/png');
}
function sheetYear(_, body, act) {
  const url = drawYear();
  body.innerHTML = `<div class="meta"><span class="tag">Year in review</span></div><h2>Your year so far</h2><p class="note">A card with this school year's highlights. Save it and share it if you like.</p><div class="yir"><img src="${url}" alt="Your year in review"></div>`;
  act.innerHTML = `<a class="btn primary" href="${url}" download="SchoolOS year in review.png">Save image</a>`;
}
window.SHEETS = { plan: sheetPlan, lesson: sheetLesson, deck: sheetDeck, quiz: sheetQuiz, yir: sheetYear };

/* ---------- focus mode ---------- */
document.body.insertAdjacentHTML('beforeend', `<div class="focus" id="focus"><button class="btn ghost close" id="fClose">Exit ✕</button>
  <div class="task" id="fTask"></div>
  <div class="ring"><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="92" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="5"/><circle id="fArc" cx="100" cy="100" r="92" fill="none" stroke="var(--accent)" stroke-width="5" stroke-linecap="round" stroke-dasharray="578" stroke-dashoffset="0" style="filter:drop-shadow(0 0 8px var(--accent));transition:stroke-dashoffset 1s linear"/></svg><div class="tm"><b id="fTime">25:00</b><span id="fPhase">Focus</span></div></div>
  <div class="ctl"><select class="input" id="fSel"></select></div>
  <div class="ctl"><div class="seg" id="fLen"><button data-l="25" class="on">25 min</button><button data-l="45">45 min</button><button data-l="15">15 min</button></div><button class="btn primary" id="fGo">Start</button><button class="btn ghost" id="fReset">Reset</button></div>
  <div class="stats"><div><b id="fToday">0</b>min today</div><div><b id="fRounds">0</b>rounds</div></div></div>`);
const F = { len: 25, left: 25 * 60, running: false, phase: 'focus', rounds: 0, t: null };
function openFocus(id) {
  const up = sortedA().filter(isOpen);
  $('#fSel').innerHTML = `<option value="">Free study</option>` + up.map(a => `<option value="${a.id}" ${a.id === id ? 'selected' : ''}>${esc(a.subject + ' — ' + a.title)}</option>`).join('');
  $('#focus').classList.add('show'); document.documentElement.classList.add('focusing'); fDraw();
}
window.openFocus = openFocus;
function closeFocus() { $('#focus').classList.remove('show'); document.documentElement.classList.remove('focusing'); }
function fDraw() {
  const tot = (F.phase === 'focus' ? F.len : 5) * 60;
  $('#fTime').textContent = `${pad2(Math.floor(F.left / 60))}:${pad2(F.left % 60)}`;
  $('#fPhase').textContent = F.phase === 'focus' ? (F.running ? 'Focus' : 'Ready') : 'Break';
  $('#fArc').style.strokeDashoffset = 578 * (1 - F.left / tot);
  $('#fGo').textContent = F.running ? 'Pause' : 'Start';
  const a = byId($('#fSel').value); $('#fTask').textContent = a ? `${a.subject} · ${a.title}` : 'Free study';
  $('#fToday').textContent = (STORE.focus || {})[dkey(today)] || 0; $('#fRounds').textContent = F.rounds;
}
function chime() { try { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; o.connect(g); g.connect(c.destination); g.gain.setValueAtTime(.001, c.currentTime); g.gain.exponentialRampToValueAtTime(.2, c.currentTime + .05); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + 1.2); o.start(); o.stop(c.currentTime + 1.3); } catch (e) {} }
function fTick() {
  if (!F.running) return; F.left--;
  if (F.phase === 'focus' && F.left % 60 === 0) { STORE.focus = STORE.focus || {}; const k = dkey(new Date()); STORE.focus[k] = (STORE.focus[k] || 0) + 1; saveStore('focus'); }
  if (F.left <= 0) {
    chime();
    if (F.phase === 'focus') { F.rounds++; F.phase = 'break'; F.left = 5 * 60; toast('Nice work. Take a 5 minute break.'); }
    else { F.phase = 'focus'; F.left = F.len * 60; F.running = false; clearInterval(F.t); toast('Break over. Ready for another round?'); }
  }
  fDraw();
}
$('#fGo').onclick = () => { F.running = !F.running; clearInterval(F.t); if (F.running) F.t = setInterval(fTick, 1000); fDraw(); };
$('#fReset').onclick = () => { F.running = false; clearInterval(F.t); F.phase = 'focus'; F.left = F.len * 60; fDraw(); };
$('#fLen').onclick = e => { const b = e.target.closest('button'); if (!b || F.running) return; F.len = +b.dataset.l; F.left = F.len * 60; F.phase = 'focus'; $$('#fLen button').forEach(x => x.classList.toggle('on', x === b)); fDraw(); };
$('#fSel').onchange = fDraw;
$('#fClose').onclick = () => { closeFocus(); renderWidgets(); };

/* ---------- quick launcher (Ctrl+Space / Ctrl+K) ---------- */
document.body.insertAdjacentHTML('beforeend', `<div class="launcher" id="launcher"><div class="box"><input id="lIn" placeholder="Search apps, homework, subjects, settings…" autocomplete="off" spellcheck="false"><div class="res" id="lRes"></div><div class="hint"><span>↑↓ choose</span><span>Enter open</span><span>Esc close</span></div></div></div>`);
let lItems = [], lSel = 0;
function lAll() {
  const T = (ic, t, s, run, kw = '') => ({ ic, t, s, run, kw });
  const tabs = ['Overview', 'Assignments', 'Grades', 'Records', 'Calendar', 'AI', 'Settings'].map((n, i) => T(String(i + 1), n, 'Tab', () => show(n.toLowerCase()), 'tab go'));
  const cmds = [
    T('↻', 'Sync with MySchool', 'Command', () => $('#syncBtn').click(), 'refresh update'),
    T('◎', 'Focus mode', 'Command', () => openFocus(), 'pomodoro timer study'),
    T('🔒', 'Lock screen', 'Command', () => lock(), 'lock away'),
    T('✦', 'Year in review', 'Command', () => openSheet('yir', ''), 'recap stats'),
    T('▦', 'Week timetable', 'Command', () => { show('calendar'); $('#calMode [data-m=week]').click(); }, 'schedule lessons'),
    T('🃏', 'Flashcards and practice tests', 'Command', () => { show('ai'); setTimeout(() => $('#studyTools')?.scrollIntoView({ behavior: 'smooth' }), 300); }, 'study quiz'),
    T('🎯', 'What do I need? (grade calculator)', 'Command', () => { show('grades'); setTimeout(() => $('#gradeTools')?.scrollIntoView({ behavior: 'smooth' }), 300); }, 'calculator target bac'),
    T('⬆', 'Check for updates', 'Command', () => { show('settings'); checkUpdates(true); }, 'version'),
    T('◫', 'Edit widgets', 'Command', () => { show('overview'); wEditing = true; renderWidgets(); }, 'widgets'),
    ...THEMES.map(t => T('◐', 'Theme: ' + t.n, 'Look', () => { setPref('theme', t.k); renderCustomize(); }, 'theme colour'))
  ];
  const apps = APPS.map(a => ({ ic: a.icon ? `<img src="data:image/png;base64,${a.icon}">` : '▢', t: a.name, s: 'App', html: true, run: () => fetch('/api/apps/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id }) }).then(() => toast('Opening ' + a.name + '…')), kw: 'app open' }));
  const as = sortedA().filter(isOpen).map(a => T(isTest(a) ? '📝' : '•', a.title, `${a.subject} · ${dueLabel(a.due)}`, () => openSheet('a', a.id), 'homework assignment test ' + a.subject));
  const subs = Object.values(D.courses || {}).map(c => T('◆', c.subject, 'Subject · ' + (c.teacher || ''), () => openSheet('s', c.subject), 'subject grades marks'));
  return [...tabs, ...cmds, ...apps, ...as, ...subs];
}
function lRender() {
  const q = $('#lIn').value.toLowerCase().trim(), words = q.split(/\s+/).filter(Boolean);
  const all = lAll();
  lItems = (words.length ? all.filter(i => words.every(w => (i.t + ' ' + i.s + ' ' + i.kw).toLowerCase().includes(w))).sort((a, b) => (b.t.toLowerCase().startsWith(q) - a.t.toLowerCase().startsWith(q))) : all.filter(i => i.s === 'Tab' || i.s === 'Command').slice(0, 14)).slice(0, 40);
  lSel = Math.min(lSel, Math.max(0, lItems.length - 1));
  $('#lRes').innerHTML = lItems.length ? lItems.map((i, k) => `<div class="r ${k === lSel ? 'on' : ''}" data-l="${k}"><span class="ic">${i.html ? i.ic : esc(i.ic)}</span><span class="tx"><b>${esc(i.t)}</b><small>${esc(i.s)}</small></span>${k === lSel ? '<kbd>Enter</kbd>' : ''}</div>`).join('') : '<div class="r"><span class="tx"><small>Nothing found</small></span></div>';
  $('#lRes .r.on')?.scrollIntoView({ block: 'nearest' });
}
function openLauncher() { $('#launcher').classList.add('show'); $('#lIn').value = ''; lSel = 0; lRender(); $('#lIn').focus(); }
function closeLauncher() { $('#launcher').classList.remove('show'); }
function lRun(k) { const i = lItems[k]; if (!i) return; closeLauncher(); closeSheet(); i.run(); }
$('#lIn').oninput = () => { lSel = 0; lRender(); };
$('#lRes').onclick = e => { const r = e.target.closest('[data-l]'); if (r) lRun(+r.dataset.l); };
$('#launcher').onclick = e => { if (e.target.id === 'launcher') closeLauncher(); };
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.code === 'Space' || e.key.toLowerCase() === 'k')) { e.preventDefault(); e.stopPropagation(); return $('#launcher').classList.contains('show') ? closeLauncher() : openLauncher(); }
  if ($('#launcher').classList.contains('show')) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closeLauncher(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); lSel = (lSel + (e.key === 'ArrowDown' ? 1 : -1) + lItems.length) % Math.max(1, lItems.length); return lRender(); }
    if (e.key === 'Enter') { e.preventDefault(); return lRun(lSel); }
    return;
  }
  if (e.key === 'Escape' && $('#focus').classList.contains('show')) { e.stopPropagation(); return closeFocus(); }
}, true);

/* ---------- lock screen ---------- */
document.body.insertAdjacentHTML('beforeend', `<div class="lock" id="lock"><div class="lt" id="lkT"></div><div class="ld" id="lkD"></div><div class="cards" id="lkC"></div><div class="hint">Click or press any key to unlock</div></div>`);
let lastInput = Date.now(), locked = false;
['pointermove', 'pointerdown', 'keydown', 'wheel'].forEach(ev => addEventListener(ev, () => { lastInput = Date.now(); }, true));
function lockDraw() {
  const n = new Date(), h = n.getHours(), h12 = is12();
  $('#lkT').textContent = `${h12 ? h % 12 || 12 : pad2(h)}:${pad2(n.getMinutes())}`;
  $('#lkD').textContent = n.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}
function lock() {
  if (locked) return; locked = true; lockDraw();
  const nx = TT().find(l => new Date(l.end) > new Date()), due = sortedA().find(isOpen);
  $('#lkC').innerHTML = (nx ? `<div class="card"><div class="k">Next lesson</div><b>${esc(subjOf(nx.course))}</b><span>${fmt(dkey(new Date(nx.start)), { weekday: 'short' })} ${hm(nx.start)}${nx.room ? ' · ' + esc(nx.room) : ''}</span></div>` : '')
    + (due ? `<div class="card"><div class="k">Up next</div><b>${esc(due.title)}</b><span>${esc(due.subject)} · ${dueLabel(due.due)}</span></div>` : '');
  $('#lock').classList.add('show'); lock.t = setInterval(lockDraw, 1000);
}
window.lock = lock;
function unlock() { if (!locked) return; locked = false; clearInterval(lock.t); $('#lock').classList.remove('show'); lastInput = Date.now(); }
$('#lock').onclick = unlock;
addEventListener('keydown', e => { if (locked) { e.preventDefault(); e.stopPropagation(); unlock(); } }, true);
setInterval(() => { if (P.lockAfter > 0 && !locked && !F.running && Date.now() - lastInput > P.lockAfter * 6e4) lock(); }, 10000);

/* ---------- settings: desktop, notifications, updates, school ---------- */
const WALLS = [['none', 'None', '#111'], ['drift', 'Drift', 'radial-gradient(circle at 25% 30%,#4b5bd6,transparent 60%),radial-gradient(circle at 80% 70%,#c04b9c,transparent 60%),#05060c'], ['stars', 'Stars', 'radial-gradient(1px 1px at 20% 30%,#fff,transparent),radial-gradient(1px 1px at 70% 60%,#fff,transparent),radial-gradient(1px 1px at 40% 80%,#fff,transparent),#05060f'], ['waves', 'Waves', 'radial-gradient(ellipse at 50% 110%,#3a5bc9,transparent 60%),#02030a'], ['mono', 'Lines', 'repeating-linear-gradient(115deg,#222 0 2px,#0a0a0a 2px 12px)'], ['image', 'My picture', '#1a1a1d']];
let UPD = null, AUTO = { available: false, on: false };

/* ---------- notifications inside the app ----------
   Windows keeps toast pop-ups quiet while an app is fullscreen (SchoolOS usually is), so while SchoolOS is
   on screen it shows each notification itself, with the same buttons. Windows still keeps a copy in its
   notification centre (Win+N). */
function runLink(uri) {
  const m = String(uri).match(/^schoolos:\/*([a-z]+)\/?(?:\?(.*))?$/i); if (!m) return;
  const verb = m[1].toLowerCase(), arg = m[2] ? decodeURIComponent(m[2]) : '';
  if (verb === 'done') return api('/api/done', { id: arg, done: true }).then(() => { toast('Marked as done ✓'); return loadData(); });
  if (verb === 'sync') return $('#syncBtn').click();
  if (verb === 'mini') return window.SchoolOSApp?.send('mini');
  if (verb === 'open') return;
  schoolosCommand(arg ? verb + ':' + arg : verb);
}
function showNotice(n) {
  let box = $('#notices'); if (!box) { box = document.createElement('div'); box.id = 'notices'; document.body.appendChild(box); }
  const el = document.createElement('div'); el.className = 'notice';
  el.innerHTML = `<div class="nh"><span class="glyph">S</span><span>SchoolOS</span><button class="x" title="Dismiss">✕</button></div><b>${esc(n.title)}</b>${n.body ? `<p>${esc(n.body)}</p>` : ''}${n.actions?.length ? `<div class="na">${n.actions.map((a, i) => `<button class="btn small ${i ? 'ghost' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}`;
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 300); };
  el.onclick = e => {
    if (e.target.closest('.x')) return close();
    const b = e.target.closest('[data-i]'); runLink(b ? n.actions[+b.dataset.i].uri : n.launch); close();
  };
  box.prepend(el); while (box.children.length > 4) box.lastChild.remove();
  let t = setTimeout(close, 9000);
  el.onmouseenter = () => clearTimeout(t); el.onmouseleave = () => { t = setTimeout(close, 4000); };
}
(function listen() {
  if (!window.EventSource) return;
  const es = new EventSource('/api/events');
  es.onmessage = e => { try { const n = JSON.parse(e.data); if (n.type === 'notice' && document.visibilityState === 'visible') showNotice(n); } catch {} };
})();
async function checkUpdates(force) {
  UPD = await (force ? api('/api/update/check', {}) : api('/api/update')).catch(() => UPD);
  if (force) toast(UPD?.available ? `SchoolOS ${UPD.latest} is available` : UPD?.error ? 'Could not check: ' + UPD.error : 'SchoolOS is up to date ✓');
  renderSetExtras();
}
// Settings › the absence board
function absSettings() {
  const A = ABSD || {};
  const st = A.busy ? 'Working…' : !A.connected ? 'Not connected' : A.needsSignin ? 'Needs you to sign in again' : A.lastError ? 'Last check failed' : 'Connected ✓';
  const btns = !A.connected || A.needsSignin
    ? `<button class="btn small" data-abs="connect" ${A.busy ? 'disabled' : ''}>${A.connected ? 'Sign in' : 'Connect'}</button>`
    : `<button class="btn small ghost" data-abs="refresh" ${A.busy ? 'disabled' : ''}>Check now</button><button class="btn small ghost" data-abs="disconnect">Disconnect</button>`;
  return `<h4 style="margin-top:20px">Teachers' absence board</h4>
      <div class="cz-row"><span>${st}${A.updated ? ' · updated ' + ago(A.updated) : ''}</span><span style="display:flex;gap:6px">${btns}</span></div>
      <p class="note" style="margin-top:8px">Reads the "Teacher's daily absences" table from the school's SharePoint page and marks your lessons when the teacher is away${CLOUD ? ', with a notification' : ''}. It needs a one-time sign-in with your school Microsoft 365 account; SchoolOS never sees your password. Checked every hour on school days.</p>`;
}
function renderSetExtras() {
  const el = $('#setExtras'); if (!el) return;
  const seg = (k, opts) => `<div class="seg sm">${opts.map(([v, t]) => `<button data-xpk="${k}" data-xpv="${v}" class="${String(P[k]) === String(v) ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  const sw = k => `<button class="switch ${P[k] ? 'on' : ''}" data-xpk="${k}" data-xtoggle="1"></button>`;
  const u = UPD || {};
  el.innerHTML = `<h3 style="font-size:19px;font-weight:600;display:flex;gap:10px;align-items:center"><span class="glyph" style="width:26px;height:26px;font-size:13px">▦</span>Desktop, notifications &amp; updates</h3>
  <div class="ext-grid">
    <div><h4>Wallpaper</h4><div class="walls">${WALLS.map(([k, n, bg]) => `<button class="${P.wall === k ? 'on' : ''}" data-wall="${k}" style="background:${k === 'image' && STORE.wallAt ? `center/cover url('/api/wallpaper?t=${STORE.wallAt}')` : bg}">${n}</button>`).join('')}</div>
      <input type="file" id="wallFile" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none">
      <h4 style="margin-top:20px">Lock screen</h4>
      <div class="cz-row"><span>Lock after</span>${seg('lockAfter', [[0, 'Off'], [5, '5 min'], [10, '10'], [15, '15'], [30, '30']])}</div>
      <div class="cz-row"><span>Shows the time and what's next</span><button class="btn small ghost" onclick="lock()">Lock now</button></div></div>
    <div><h4>Notifications</h4>
      <div class="cz-row"><span>${CLOUD ? 'Notifications' : 'Windows notifications'}</span>${sw('notify')}</div>
      ${CLOUD ? `<div class="cz-row"><span>On this device</span>${PUSH.on ? '<span>On ✓</span>' : `<button class="btn small" id="pushOn">Turn on</button>`}</div>` : ''}
      <p class="note" style="margin-top:8px">New grades and homework after each sync, room changes, what is due tomorrow (after 16:00) and tests in the next 3 days. ${CLOUD ? `Your SchoolOS server sends them to every phone and computer you turned them on for${PUSH.devices ? ` (${PUSH.devices} now)` : ''}. On an iPhone, add SchoolOS to your Home Screen first (Share › Add to Home Screen) and turn them on from there.` : 'While SchoolOS is on screen they pop up inside it; Windows keeps them all in its notification centre (Win+N).'}</p>
      <div style="margin-top:10px"><button class="btn small" id="notifyTest">Send a test notification</button></div>
      <h4 style="margin-top:20px">Your school</h4>
      <select class="input" id="xSchool">${SCHOOLS.map(s => `<option ${mySchool().n === s.n ? 'selected' : ''}>${esc(s.n)}</option>`).join('')}</select>
      <p class="note" style="margin-top:8px">All European Schools use the same MySchool. This sets the weather and the school name in AI prompts.</p>${absSettings()}</div>
    <div><h4>Updates</h4>
      <div class="cz-row"><span>Version</span><span>${esc(u.version || '…')}</span></div>
      <div class="cz-row"><span>Install updates automatically</span>${sw('autoUpdate')}</div>
      <div class="upd ${u.available ? 'avail' : ''}">${u.available ? `<b>SchoolOS ${esc(u.latest)} is available.</b>${u.notes ? `<pre>${esc(u.notes)}</pre>` : ''}` : u.error ? 'Could not check for updates: ' + esc(u.error) : u.checkedAt ? `Up to date · checked ${ago(u.checkedAt)}` : 'Not checked yet'}</div>
      <div style="display:flex;gap:8px;margin-top:10px">${u.available ? `<button class="btn small primary" id="updGo" ${u.installed ? '' : 'disabled title="Only for copies installed with SchoolOS-Setup.exe"'}>Update now</button>` : ''}<button class="btn small ghost" id="updCheck">Check now</button></div>
      ${u.available && CLOUD ? `<p class="note">To update your SchoolOS server, deploy it again (see <a href="https://github.com/hdsbvis/SchoolOS/blob/main/docs/CLOUD.md" target="_blank" rel="noopener">the server guide</a>).</p>` : ''}
      ${u.available && !u.installed && !CLOUD ? `<p class="note">This copy wasn't installed with the installer, so it can't update itself. <a href="${esc(u.page || 'https://github.com/hdsbvis/SchoolOS/releases/latest')}" target="_blank" rel="noopener">Download it from GitHub</a>.</p>` : ''}
      <h4 style="margin-top:20px">${CLOUD ? 'Your SchoolOS server' : 'This computer'}</h4>
      ${CLOUD ? `<div class="cz-row"><span>Syncs by itself every few hours, 06:00–22:00</span><form method="post" action="/logout" style="margin:0"><button class="btn small ghost">Sign out here</button></form></div>` : `<div class="cz-row"><span>Start SchoolOS with Windows</span>${AUTO.available ? `<button class="switch ${AUTO.on ? 'on' : ''}" id="xAuto"></button>` : '<span class="note">installed copies only</span>'}</div>`}
      ${window.SchoolOSApp?.native ? `<div class="cz-row"><span>Small always-on-top widget</span><button class="btn small ghost" onclick="SchoolOSApp.send('mini')">Mini widget</button></div>` : ''}
      <div class="cz-row"><span>Backup</span><span style="display:flex;gap:6px"><a class="btn small ghost" href="/api/backup" download>Save</a><button class="btn small ghost" id="xRestore">Restore</button></span></div>
      <input type="file" id="restoreFile" accept=".json,application/json" style="display:none">
      <p class="note" style="margin-top:8px">The backup has your settings, look, widgets, to-dos, flashcards, practice tests and wallpaper. Grades and homework come back with a sync.</p></div>
  </div>`;
  if ($('#xAuto')) $('#xAuto').onclick = async () => { AUTO = await api('/api/autostart', { on: !AUTO.on }); toast(AUTO.on ? 'SchoolOS starts with Windows ✓' : 'SchoolOS no longer starts with Windows'); renderSetExtras(); };
  $('#xRestore').onclick = () => $('#restoreFile').click();
  $('#updCheck').onclick = () => checkUpdates(true);
  if ($('#updGo')) $('#updGo').onclick = async () => { const r = await api('/api/update/install', {}); if (r.error) return toast(r.error); toast('Updating… SchoolOS restarts in about a minute.'); $('#updGo').disabled = true; $('#updGo').textContent = 'Updating…'; };
  $('#notifyTest').onclick = () => api('/api/notify/test', {});
  if ($('#pushOn')) $('#pushOn').onclick = turnOnPush;
  $('#xSchool').onchange = async e => { await saveProfile({ school: e.target.value }); weather.at = 0; weather.data = null; toast('School saved ✓'); renderWidgets(); };
}
document.addEventListener('click', e => {
  const b = e.target.closest('#setExtras [data-xpk]');
  if (b) { setPref(b.dataset.xpk, b.dataset.xtoggle ? !P[b.dataset.xpk] : b.dataset.xpv); return renderSetExtras(); }
  const w = e.target.closest('[data-wall]');
  if (w) { if (w.dataset.wall === 'image') return $('#wallFile').click(); setPref('wall', w.dataset.wall); renderSetExtras(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'restoreFile' && e.target.files[0]) {
    const rd = new FileReader();
    rd.onload = async () => {
      let b; try { b = JSON.parse(rd.result); } catch { return toast('That file is not a SchoolOS backup'); }
      if (!confirm(`Restore the backup from ${b.created ? new Date(b.created).toLocaleDateString('en-GB') : 'this file'}? It replaces your current settings, widgets, to-dos and study material.`)) return;
      const r = await api('/api/restore', b); if (r.error) return toast(r.error);
      toast('Backup restored ✓ Reloading…'); setTimeout(() => location.reload(), 900);
    };
    rd.readAsText(e.target.files[0]); e.target.value = '';
    return;
  }
  if (e.target.id !== 'wallFile' || !e.target.files[0]) return;
  const f = e.target.files[0]; if (f.size > 12 * 1024 * 1024) return toast('That picture is too big (max 12 MB)');
  const rd = new FileReader();
  rd.onload = async () => { const r = await api('/api/wallpaper', { data: rd.result }); if (r.error) return toast(r.error); STORE.wallAt = Date.now(); saveStore('wallAt'); setPref('wall', 'image'); applyWall(P); renderSetExtras(); toast('Wallpaper set ✓'); };
  rd.readAsDataURL(f);
});

/* ---------- hooks from the main script ---------- */
window.onShow = v => {
  if (v === 'overview') renderWidgets();
  if (v === 'grades') renderGradeTools();
  if (v === 'ai') loadStudy();
  if (v === 'settings') { renderSetExtras(); if (!UPD) checkUpdates(false); api('/api/autostart').then(a => { AUTO = a || AUTO; renderSetExtras(); }).catch(() => {}); }
  if (v === 'calendar' && calMode === 'week') renderWeek();
};

// commands from the app window: tray menu, notification buttons, schoolos: links
window.schoolosCommand = cmd => {
  const [verb, ...rest] = String(cmd).split(':'), arg = rest.join(':');
  if (verb === 'tab' && $('#v-' + arg)) return show(arg);
  if (verb === 'assignment' && D.assignments?.some(a => a.id === arg)) { show('assignments'); return openSheet('a', arg); }
  if (verb === 'focus') return openFocus(arg && D.assignments?.some(a => a.id === arg) ? arg : undefined);
  if (verb === 'search' && typeof openLauncher === 'function') return openLauncher();
};
window.onRender = () => { renderWidgets(); renderGradeTools(); renderStudy(); if (calMode === 'week') renderWeek(); };

/* ---------- SchoolOS on a server: phone notifications, links from them, remote MySchool sign-in ---------- */
let CLOUD = false, PUSH = { on: false, devices: 0 };
const b64key = s => { const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function initCloud() {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.register('/sw.js').catch(() => null);
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.link) runLink(e.data.link); });
  const k = await api('/api/push/key').catch(() => null);
  PUSH.devices = k?.devices || 0;
  const sub = await reg?.pushManager?.getSubscription().catch(() => null);
  PUSH.on = !!sub && Notification.permission === 'granted';
  if (sub && PUSH.on) api('/api/push/subscribe', { sub: sub.toJSON() }).catch(() => {});   // keeps the server's list fresh
  renderSetExtras();
}
async function turnOnPush() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!('PushManager' in window) || !('Notification' in window)) return toast(/iPhone|iPad/.test(navigator.userAgent) && !standalone ? 'On iPhone: Share › Add to Home Screen, open SchoolOS from there, then turn this on' : 'This browser cannot show notifications from SchoolOS');
  if (await Notification.requestPermission() !== 'granted') return toast('Notifications are blocked. Allow them for SchoolOS in your settings.');
  try {
    const reg = await navigator.serviceWorker.ready, k = await api('/api/push/key');
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(k.key) });
    const r = await api('/api/push/subscribe', { sub: sub.toJSON() }); if (r.error) return toast(r.error);
    PUSH = { on: true, devices: r.devices }; renderSetExtras(); toast('Notifications are on for this device ✓');
    api('/api/notify/test', {});
  } catch (e) { toast('Could not turn on notifications: ' + e.message); }
}
// the MySchool sign-in runs in a browser on the server; this shows its screen and sends taps and typing back
function openRemoteSignin(o = {}) {
  if ($('#rsi')) return;
  const el = document.createElement('div'); el.id = 'rsi';
  el.innerHTML = `<div class="rsi-card"><div class="rsi-head"><b>${esc(o.title || 'Sign in to MySchool')}</b><button class="btn small ghost" id="rsiCancel">Cancel</button></div>
    <p class="note">${esc(o.note || 'This is a browser on your SchoolOS server. Tap the fields and type like normal, and tick "Keep me signed in".')}</p>
    <div class="rsi-screen"><img id="rsiImg" alt=""><div class="rsi-wait" id="rsiWait">Starting the sign-in page…<br>This can take up to a minute.</div><input id="rsiKeys" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Type here"></div>
    <div class="rsi-keys"><button class="btn small ghost" data-k="Tab">Tab</button><button class="btn small ghost" data-k="Backspace">⌫</button><button class="btn small ghost" data-k="Enter">Enter</button><button class="btn small ghost" data-scroll="-300">▲</button><button class="btn small ghost" data-scroll="300">▼</button></div></div>`;
  document.body.appendChild(el);
  const img = $('#rsiImg'), keys = $('#rsiKeys'); let view = { w: 412, h: 780 }, closed = false;
  const send = ev => fetch('/api/signin/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) }).catch(() => {});
  const pos = e => { const r = img.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * view.w, y: (e.clientY - r.top) / r.height * view.h }; };
  const es = new EventSource('/api/signin/view');
  const close = msg => { if (closed) return; closed = true; es.close(); el.remove(); if (msg) toast(msg); };
  es.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'frame') {
      view = { w: m.w, h: m.h }; $('#rsiWait').style.display = 'none';
      img.src = 'data:image/jpeg;base64,' + m.data;
    }
    if (m.type === 'end' && o.onEnd) { close(); o.onEnd(); }
    else if (m.type === 'end') { close(); refreshStatus().then(s => toast(s.lastError ? 'Sign-in did not finish: ' + s.lastError : 'Signed in ✓ Syncing…')); watchSync(); }
  };
  img.onclick = e => { send({ t: 'tap', ...pos(e) }); keys.focus({ preventScroll: true }); };
  img.addEventListener('wheel', e => { e.preventDefault(); send({ t: 'scroll', ...pos(e), dy: e.deltaY }); }, { passive: false });
  let ty = null; img.addEventListener('touchstart', e => { ty = e.touches[0].clientY; }, { passive: true });
  img.addEventListener('touchend', e => { const dy = ty - e.changedTouches[0].clientY; if (Math.abs(dy) > 30) { e.preventDefault(); send({ t: 'scroll', ...pos(e.changedTouches[0]), dy: dy * 2 }); } ty = null; });
  keys.addEventListener('input', () => { if (keys.value) { send({ t: 'text', text: keys.value }); keys.value = ''; } });
  keys.addEventListener('keydown', e => { if (['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && !keys.value) { e.preventDefault(); send({ t: 'key', key: e.key }); } });
  el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { send({ t: 'key', key: b.dataset.k }); keys.focus({ preventScroll: true }); });
  el.querySelectorAll('[data-scroll]').forEach(b => b.onclick = () => send({ t: 'scroll', x: view.w / 2, y: view.h / 2, dy: +b.dataset.scroll }));
  $('#rsiCancel').onclick = () => { api('/api/signin/cancel', {}); close('Sign-in cancelled'); };
}
window.openRemoteSignin = openRemoteSignin;

(async () => {
  const st = await api('/api/status').catch(() => ({}));
  CLOUD = !!st?.cloud;
  if (CLOUD) {
    initCloud();
    const link = new URLSearchParams(location.search).get('link');   // opened from a phone notification
    if (link) { history.replaceState(null, '', '/'); setTimeout(() => runLink(link), 1500); }
    if (st.syncing && /sign in/i.test(st.syncMsg || '')) openRemoteSignin();   // a sign-in is waiting for you
  }
})();

(async () => {
  STORE = (await api('/api/store').catch(() => ({}))) || {};
  applyWall(P);
  await loadStudy();
  window.onRender();
  loadAbsences();
  // tell the student once per new version that an update is waiting
  setTimeout(async () => { await checkUpdates(false); if (UPD?.available && sessionStorage.getItem('upd') !== UPD.latest) { sessionStorage.setItem('upd', UPD.latest); toast(`SchoolOS ${UPD.latest} is available: update in Settings`); } }, 4000);
})();

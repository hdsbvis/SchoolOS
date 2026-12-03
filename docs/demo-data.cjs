// Made-up demo student for the README screenshots. Every name, mark and comment here is invented.
const DAY = 864e5;
const iso = d => new Date(d).toISOString().slice(0, 10);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const COURSES = {
  S5MA4EN: ['Mathematics (4 periods)', 'Ms Clara WEBER', 'English'],
  S5PHYEN: ['Physics', 'Mr Tom HARRIS', 'English'],
  S5BIOEN: ['Biology', 'Mrs Ana SILVA', 'English'],
  S5CHIEN: ['Chemistry', 'Dr Paul MERTENS', 'English'],
  'S5L1-EN': ['English L1', 'Mrs Rachel COOPER', 'English'],
  'S5L2-FR': ['French L2', 'Mme Julie MARTIN', 'French'],
  'S5L3-DE': ['German L3', 'Herr Jonas KELLER', 'German'],
  S5HISEN: ['History', 'Mr David OKAFOR', 'English'],
  S5GEOEN: ['Geography', 'Ms Elena ROSSI', 'English'],
  'S5EPM-EN': ['Sport', 'Mr Luca BIANCHI', 'English'],
  S5MUSEN: ['Music', 'Ms Ingrid LARSEN', 'English']
};

function data(now = Date.now()) {
  const courses = {};
  let id = 1;
  for (const [code, [subject, teacher, language]] of Object.entries(COURSES))
    courses[code] = { id: String(4100 + id++), code, subject, language, teacher, email: '', description: `${subject} for S5: the official European Schools syllabus for this year.` };

  const A = (days, course, title, type, details) => ({ id: 'd' + (id++), course, subject: COURSES[course][0], title, type, due: iso(now + days * DAY), weight: type === 'Test' ? 30 : 10, ...(details ? { details } : {}) });
  const assignments = [
    A(0, 'S5L2-FR', 'Exposé : mon week-end idéal', 'Homework', '<p>Prepare a 2-minute talk. Use the passé composé and at least five new words from unit 4.</p>'),
    A(1, 'S5L1-EN', '"The Lottery": close reading', 'Class work'),
    A(1, 'S5MA4EN', 'B-Test: exponential functions', 'Test', '<p>1st period without calculator, 2nd period with calculator.</p><ul><li>Powers with negative and rational exponents</li><li>Scientific notation</li><li>Exponential growth and decay</li><li>Quadratic functions: vertex form, intersections with the axes</li></ul>'),
    A(4, 'S5CHIEN', 'Lab report: rates of reaction', 'Homework', '<p>Hand in your write-up of the sodium thiosulfate experiment, with a graph of rate against temperature.</p>'),
    A(4, 'S5HISEN', 'Revision for B-Test: the French Revolution', 'Test'),
    A(5, 'S5L3-DE', 'Mein Tag in der Schule', 'Homework'),
    A(7, 'S5PHYEN', 'B-Test: Newton\'s laws', 'Test', '<p>Chapters 3 and 4. Bring a calculator and the formula sheet.</p>'),
    A(8, 'S5BIOEN', 'Cell division poster', 'Class work'),
    A(11, 'S5GEOEN', 'Case study: urban growth in Lagos', 'Homework'),
    A(13, 'S5MUSEN', 'Composition: 16-bar melody', 'Homework'),
    A(-3, 'S5BIOEN', 'Worksheet: enzymes', 'Homework'),
    A(-6, 'S5MA4EN', 'Exercises p. 112, 1–9', 'Homework')
  ];

  const G = (days, course, title, type, grade) => ({ id: 'g' + (id++), course, subject: COURSES[course][0], title, type, date: iso(now - days * DAY), grade, raw: grade + ' / 10', weight: type === 'Test' ? 30 : 10, teacher: COURSES[course][1], comment: '' });
  const grades = [
    G(5, 'S5L1-EN', 'B-test: persuasive writing', 'Test', 8),
    G(12, 'S5HISEN', 'Source analysis: the Estates-General', 'Test', 7.5),
    G(18, 'S5EPM-EN', 'Long-jump assessment', 'Test', 6),
    G(22, 'S5GEOEN', 'Test on agriculture', 'Test', 8.5),
    G(30, 'S5MA4EN', 'A-test: polynomials', 'Test', 9),
    G(34, 'S5PHYEN', 'Lab skills: measuring g', 'Class work', 7),
    G(40, 'S5CHIEN', 'Test: the mole', 'Test', 6.5),
    G(44, 'S5L2-FR', 'Compréhension écrite', 'Test', 7),
    G(51, 'S5BIOEN', 'Test: the cell', 'Test', 8),
    G(58, 'S5L3-DE', 'Hörverstehen', 'Test', 7.5),
    G(63, 'S5MUSEN', 'Performance: ensemble piece', 'Class work', 9.5)
  ];

  const diary = [];
  for (let i = 1; i <= 30; i++) {
    const code = Object.keys(COURSES)[i % 11];
    diary.push({ date: iso(now - i * 2 * DAY), course: code, notes: `Lesson ${31 - i}: ${COURSES[code][0]}: new topic introduced, exercises in class.`, assignments: [], files: [] });
  }
  // a made-up weekly timetable, repeated from 8 weeks ago to 8 weeks ahead
  const WEEK = [
    ['S5MA4EN', 'S5L1-EN', 'S5PHYEN', 'S5PHYEN', 'S5HISEN', 'S5L2-FR'],
    ['S5L2-FR', 'S5BIOEN', 'S5MA4EN', 'S5GEOEN', 'S5EPM-EN', 'S5EPM-EN'],
    ['S5CHIEN', 'S5CHIEN', 'S5L3-DE', 'S5MA4EN', 'S5L1-EN'],
    ['S5HISEN', 'S5MUSEN', 'S5L1-EN', 'S5BIOEN', 'S5L3-DE', 'S5MA4EN'],
    ['S5L2-FR', 'S5PHYEN', 'S5GEOEN', 'S5L3-DE', 'S5CHIEN']
  ];
  const SLOTS = [[8, 45], [9, 30], [10, 35], [11, 20], [12, 5], [14, 0]];
  const ROOM = c => 'ABC'[c.length % 3] + (101 + (c.charCodeAt(3) * 7) % 30);
  const monday = new Date(now); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - 56);
  const timetable = [];
  for (let w = 0; w < 16; w++) for (let d = 0; d < 5; d++) WEEK[d].forEach((c, i) => {
    const s = new Date(monday); s.setDate(s.getDate() + w * 7 + d); s.setHours(SLOTS[i][0], SLOTS[i][1], 0, 0);
    timetable.push({ course: c, room: ROOM(c), start: s.toISOString(), end: new Date(+s + 45 * 6e4).toISOString() });
  });
  return { student: 'Alex', studentFull: 'Alex Example', school: 'Luxembourg II', className: 'S5 EN', classTeacher: 'Ms Clara WEBER', gradeMax: 10, updated: new Date(now).toISOString(), courses, assignments, grades, diary, timetable };
}

// ---- term reports ----
const SUBJ = ['Mathematics', 'Physics', 'Biology', 'Chemistry', 'English L1', 'French L2', 'German L3', 'History', 'Geography', 'Sport', 'Music'];
const COMMENTS = [
  'Alex works carefully and asks good questions.', 'A very good term. Keep taking part in discussions.',
  'Solid results; more revision before tests would help.', 'Thoughtful written work, sometimes too quiet in class.',
  'Excellent effort and a positive attitude.', 'Good progress. Check your work for small mistakes.'
];
const pick = a => a[Math.floor(rnd() * a.length)];
const T = s => Object.values(COURSES).find(c => c[0].startsWith(s.split(' ')[0]))?.[1] || 'Ms Clara WEBER';
const num = base => Math.max(4, Math.min(10, Math.round((base + rnd() * 2.5 - 1) * 2) / 2));
const LET = ['A', 'B', 'B', 'C', 'B', 'A'];

function report(rid, year, term, kind, cls, subjects) {
  return { id: String(rid), year, title: `Grade report (${term} - Year ${year})`, term, kind, className: cls, classTeacher: 'Ms Clara WEBER', subjects, skills: [], remarks: '', decision: '', columns: [], notes: [] };
}
function records() {
  const out = []; let rid = 900000;
  const secondary = (year, cls, numeric) => {
    const S = cls.includes('S5') || cls.includes('S4') ? SUBJ : SUBJ.slice(0, 9).concat(['Sport']);
    const mk = s => numeric ? num(s === 'Music' ? 9 : s === 'Chemistry' ? 6.5 : 7.5) : pick(LET);
    const sub = (cols) => S.map(s => ({ name: s, teacher: T(s), grades: cols(s), comment: pick(COMMENTS) }));
    const terms = [];
    terms.push(report(rid++, year, 'Autumn Report', 'interim', cls, sub(s => ({ mark: mk(s) }))));
    if (cls.includes('S5')) return terms;
    const sem = (t, cols) => { const r = report(rid++, year, t, 'semester', cls, sub(s => { const o = {}; cols.forEach(c => o[c] = mk(s)); return o; })); r.columns = cols; return r; };
    terms.push(sem('Semester 1', numeric ? ['A1', 'B1'] : ['Semester']));
    terms.push(report(rid++, year, 'Spring Report', 'interim', cls, sub(s => ({ mark: mk(s) }))));
    const s2 = sem('Semester 2', numeric ? ['A2', 'B2', 'Year'] : ['Semester', 'Year']); s2.decision = 'promoted'; terms.push(s2);
    return terms;
  };
  out.push(...secondary('2026-27', 'S5 EN', true), ...secondary('2025-26', 'S4 EN', true), ...secondary('2024-25', 'S3 EN', false), ...secondary('2023-24', 'S2 EN', false));
  for (const [year, cls] of [['2021-22', 'P5 EN'], ['2020-21', 'P4 EN']]) for (const term of ['Semester 2', 'Semester 1']) {
    const r = report(rid++, year, term, 'primary', cls, []);
    r.skills = [['The child as a learner', 'Takes an active part in lessons'], ['The child as a learner', 'Listens attentively'], ['Mathematics', 'Calculates mentally'], ['Mathematics', 'Solves problems'], ['English', 'Reads fluently'], ['English', 'Writes clear texts']].map(([section, name]) => ({ section, name, mark: pick(['+++', '+++', '++++', '++']) }));
    r.notes = [{ section: 'The child as a learner', label: 'Remarks', text: 'Alex is curious, kind and works well with others. A pleasure to teach.' }];
    r.remarks = r.notes.map(n => n.section + ' – ' + n.label + ': ' + n.text).join('\n');
    out.push(r);
  }
  out.sort((a, b) => b.year.localeCompare(a.year) || b.id - a.id);
  const summary = {
    html: `<div class="box"><p>Across primary and secondary school, teachers describe Alex the same way: curious, kind and reliable, with written work that is often stronger than what Alex shows out loud in class.</p></div>
<h2>What teachers praise</h2><ul><li><strong>Careful, thoughtful work.</strong> <blockquote>"Alex works carefully and asks good questions." (Mathematics, S4)</blockquote></li><li><strong>Kind and cooperative.</strong> <blockquote>"Alex is curious, kind and works well with others." (P5)</blockquote></li></ul>
<h2>What teachers keep asking for</h2><ul><li>Speak up more in class discussions.</li><li>Revise earlier before tests, especially in Chemistry.</li></ul>
<h2>Three things to focus on this year</h2><ol><li>Say one thing in every lesson.</li><li>Start revising a week before each B-test.</li><li>Double-check calculations for small mistakes.</li></ol>`,
    created: new Date().toISOString(), basedOn: out.map(r => r.id), engine: 'demo'
  };
  return { updated: new Date().toISOString(), reports: out, summary };
}

module.exports = { data, records };

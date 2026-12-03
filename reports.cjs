// Term reports ("Zeugnisse") from MySchool: list, download, and parse into structured records.
const { pdfPages, pdfText } = require('./pdftext.cjs');

const num = s => +s.replace(',', '.');
const isTeacher = s => /\b[A-ZÄÖÜ][A-ZÄÖÜ'’\-]{2,}\b/.test(s);

// <h3>Year 2025-26</h3> ... <a href='...report_id=123...'>Grade report (Semester 2 - Year 2025-26)</a>
function listReports(html) {
  const out = []; let year = '';
  for (const m of html.matchAll(/<h3>\s*Year\s+([\d-]+)\s*<\/h3>|report_id=(\d+)[^>]*>([^<]+)<\/a>/g)) {
    if (m[1]) { year = m[1]; continue; }
    const title = m[3].trim();
    const term = (title.match(/\(([^-–]+?)\s*[-–]\s*Year/) || [])[1] || title;
    out.push({ id: m[2], year: (title.match(/Year\s+([\d-]+)/) || [])[1] || year, title, term: term.trim() });
  }
  return out;
}

function parseReport(buf, meta = {}) {
  const pages = pdfPages(buf);
  const text = pdfText(buf);
  // flatten pages into one top-to-bottom list of lines
  const lines = pages.flatMap((p, i) => p.map(l => Object.assign(l, { y: l.y - i * 10000 })));
  const r = { ...meta, kind: 'other', className: '', classTeacher: '', subjects: [], skills: [], remarks: '', decision: '' };
  r.className = (text.match(/(?:KLASSE|Klasse):\s*(?:\t\s*)?([^\t\n]+)/) || [])[1]?.trim() || '';

  const hi = lines.findIndex(l => l.some(c => c.str === 'Fächer'));
  if (hi < 0) return parsePrimary(r, lines, text);

  // grade columns: header cells between "Fächer" and "Anmerkungen" (including the "Jahres-/note" pair above/below)
  const head = lines[hi];
  const notesX = (head.find(c => /Anmerkungen|Remarks|Comments/i.test(c.str)) || { x: 420 }).x;
  const cols = [];
  for (const l of lines.slice(Math.max(0, hi - 2), hi + 3)) {
    if (Math.abs(l.y - head.y) > 16) continue;
    for (const c of l) if (c.x > 150 && c.x < notesX - 20 && c.str !== 'Fächer') {
      const near = cols.find(k => Math.abs(k.x - c.x) < 9);
      if (near) near.label = (near.label + c.str).replace('-', ''); else cols.push({ x: c.x, label: c.str });
    }
  }
  cols.sort((a, b) => a.x - b.x);
  const LETTER = /^(A|B|C|D|E|F|FX)$/;
  // interim reports tick one box on a scale (10..0 from S4, A..FX in S1-S3)
  const scale = cols.length >= 5 && (cols.every(c => /^\d+$/.test(c.label)) || cols.every(c => LETTER.test(c.label)));
  r.kind = scale ? 'interim' : 'semester';
  cols.forEach(c => { c.label = c.label.replace(/^Jahresnote$/i, 'Year'); });
  // the comment column starts where the comment cells do (first cell right of the grade area)
  const gradeEnd = cols.length ? Math.max(...cols.map(c => c.x)) : 0;
  const rightCells = lines.slice(hi + 1).flat().filter(c => c.x > Math.max(gradeEnd + 8, 200) && c.str.length > 3).map(c => c.x);
  const commentX = rightCells.length ? Math.min(...rightCells) : notesX - 40;
  const nearest = x => cols.reduce((a, b) => Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a, { x: -1e9, label: 'Semester' });
  const gradeLabel = x => { const c = nearest(x); return Math.abs(c.x - x) <= 15 ? c.label : 'Semester'; };
  r.columns = scale ? [] : [];

  let cur = null, lastLeftWasTeacher = false;
  for (const l of lines.slice(hi + 1)) {
    if (l.some(c => /^(Entscheidung|Datum|Decision)/i.test(c.str))) break;
    if (Math.abs(l.y - head.y) < 16) continue; // "note" under "Jahres-"
    for (const c of l) {
      if (c.x < 200) {
        if (cur && lastLeftWasTeacher && /[,;]$/.test(cur.teacher)) { cur.teacher += ' ' + c.str; continue; }
        if (isTeacher(c.str) && cur) { cur.teacher = (cur.teacher ? cur.teacher + ' ' : '') + c.str; lastLeftWasTeacher = true; continue; }
        cur = { name: c.str, teacher: '', grades: {}, comment: '' }; r.subjects.push(cur); lastLeftWasTeacher = false;
      } else if (!cur) continue;
      else if (c.x >= commentX) cur.comment += (cur.comment ? ' ' : '') + c.str;
      else if (scale && /^x$/i.test(c.str)) { const lab = nearest(c.x).label; cur.grades.mark = /^\d+$/.test(lab) ? +lab : lab; }
      else if (!scale && /^\d{1,2}([.,]\d+)?$/.test(c.str)) cur.grades[gradeLabel(c.x)] = num(c.str);
      else if (!scale && LETTER.test(c.str)) cur.grades[gradeLabel(c.x)] = c.str;
    }
  }
  // column order as it appears, for the table header
  r.columns = scale ? [] : [...new Set(r.subjects.flatMap(s => Object.keys(s.grades)))].sort((a, b) => (a === 'Year') - (b === 'Year') || a.localeCompare(b));
  r.subjects.forEach(s => { s.teacher = tidyName(s.teacher); s.comment = s.comment.replace(/(\w)- (\w)/g, '$1$2').trim(); });
  r.decision = (text.match(/Versetzt in\s*:\s*([^\t\n]+)/i) || [])[1]?.trim() || '';
  const kl = text.split('\n').findIndex(t => /Klassenlehrer/i.test(t));
  if (kl >= 0) r.classTeacher = (text.split('\n')[kl + 1] || '').split('\t')[0].trim();
  return r;
}

function parsePrimary(r, lines, text) {
  r.kind = 'primary';
  r.classTeacher = ((text.match(/Klassenlehrer\/in:\s*\t?\s*([^\n]+(?:\n[A-ZÄÖÜ][^\t\n:]*)?)/) || [])[1] || '').replace(/\s*EUROP[\s\S]*$/, '').replace(/\s+/g, ' ').trim();
  // Two layouts: P1-P3 (skills + a "Bemerkungen" column on the right) and
  // P4-P5 (per subject: skills, then "strengths" / "areas for future development" / "remarks" paragraphs)
  const SEM = /^\d\.\s?Sem|^\d(st|nd)\s+sem/i;
  const HEAD = /^(Stärken des Kindes|The child's strengths|Points forts|Bereiche der künftigen Entwicklung|Areas for future development|Axes de progrès|Domaines? à développer|Bemerkungen$|Remarks$|Remarques$)/i;
  const END = /^(FEHLTAGE|ENTSCHEIDUNG|ABSENCES|DECISION)/i;
  const META = /^(Schüler\/in|Geburtsdatum|Klasse|Klassenlehrer|EUROPÄISCHE|ZEUGNIS|Lernbereich|Learning area|Domaine|Leistung|Achievement|Powered by|Datum|Unterschrift|Der Direktor)/i;
  const markOf = l => l.find(c => c.x > 200 && /^\++$|^[+\-−]{1,4}$/.test(c.str));
  // P1-P3 put comments in right-hand columns headed "Bemerkungen", or "Stärken des Kindes" + "Bereiche der künftigen Entwicklung"
  const RIGHT = 310, RHEAD = /^(Bemerkungen|Remarks|Stärken des Kindes|Bereiche der|künftigen|Entwicklung)$/i;
  const hasRight = lines.flat().some(c => c.x > 300 && /^(Bemerkungen|Remarks|Stärken des Kindes)$/i.test(c.str));
  let rcols = [{ x: 0, label: 'Remarks' }];
  const notes = []; let section = '', mode = '', teacherNext = false;
  const add = (label, t) => { const n = notes.find(n => n.section === section && n.label === label); if (n) n.text += ' ' + t; else notes.push({ section, label, text: t }); };
  lines.forEach((l, i) => {
    if (l[0] && l[0].x < 60 && /^(\++|\*)$/.test(l[0].str)) return; // marks legend ("+  Lernziele sind noch nicht erreicht")
    if (l.some(c => END.test(c.str))) { mode = 'end'; return; }     // absences / decision block: ignore until next section
    if (hasRight) {
      const s = l.find(c => c.x > 300 && /^Stärken/i.test(c.str)), d = l.find(c => c.x > 300 && /^(Bereiche|künftigen)/i.test(c.str)), b = l.find(c => c.x > 300 && /^(Bemerkungen|Remarks)$/i.test(c.str));
      if (b) rcols = [{ x: b.x, label: 'Remarks' }];
      else if (s) rcols = [{ x: s.x, label: 'Strengths' }, ...(d ? [{ x: d.x, label: 'To work on' }] : [])];
    }
    if (l.some(c => META.test(c.str))) { if (l.some(c => /^(Lernbereich|Learning area|Domaine)/i.test(c.str))) mode = 'subject'; return; }
    const mark = markOf(l);
    const isRight = c => hasRight && c.x >= RIGHT && c !== mark;
    const left = l.filter(c => c !== mark && !isRight(c) && !SEM.test(c.str)).map(c => c.str).join(' ').trim();
    // a subject heading can share its line with the first comment line, so set the section first
    const semHere = l.some(c => SEM.test(c.str)) || (lines[i + 1] || []).some(c => SEM.test(c.str));
    const heading = left && !mark && !META.test(left) && !HEAD.test(left) && !/^(Mrs?|Mme|Ms|M|Frau|Herr)\.?\s+\p{Lu}/u.test(left) && (semHere || mode === 'subject');
    if (heading) section = left;
    for (const c of l.filter(isRight)) if (!RHEAD.test(c.str) && !SEM.test(c.str)) add(rcols.reduce((a, b) => Math.abs(b.x - c.x) < Math.abs(a.x - c.x) ? b : a).label, c.str);
    if (!left) return;
    if (META.test(left)) { if (/^(Lernbereich|Learning area|Domaine)/i.test(left)) mode = 'subject'; return; }
    if (HEAD.test(left)) { mode = /Stärken|strengths|forts/i.test(left) ? 'Strengths' : /Bemerk|Remar/i.test(left) ? 'Remarks' : 'To work on'; return; }
    if (/^(Mrs?|Mme|Ms|M|Frau|Herr)\.?\s+\p{Lu}/u.test(left) && !mark) return; // a teacher line, not a subject
    if (heading) { mode = ''; teacherNext = !hasRight; return; }
    if (teacherNext && !mark) { teacherNext = false; return; } // e.g. "S. HAAS,M. KESSLER"
    teacherNext = false;
    if (mark) { r.skills.push({ section, name: left, mark: mark.str }); mode = ''; return; }
    if (mode === 'Strengths' || mode === 'To work on' || mode === 'Remarks') add(mode, left);
    else if (r.skills.length && r.skills[r.skills.length - 1].section === section && !hasRight) r.skills[r.skills.length - 1].name += ' ' + left;
  });
  notes.forEach(n => { n.text = n.text.replace(/(\w)- (\w)/g, '$1$2').replace(/\s+/g, ' ').trim(); });
  r.notes = notes;
  r.remarks = notes.map(n => (n.section ? n.section + ' – ' : '') + n.label + ': ' + n.text).join('\n');
  return r;
}

// "SCHALLHORN, Anke" -> "Anke Schallhorn"; "Anke SCHALLHORN" -> "Anke Schallhorn"
function tidyName(s) {
  const cap = w => w.replace(/\p{Lu}+/gu, m => m[0] + m.slice(1).toLowerCase());
  return s.split(';').map(p => p.trim()).filter(Boolean).map(p => {
    const m = p.match(/^([^,]+),\s*(.+)$/);
    return (m ? `${m[2]} ${cap(m[1])}` : p.split(' ').map(w => /^[\p{Lu}'’\-]{2,}$/u.test(w) ? cap(w) : w).join(' ')).replace(/\s+/g, ' ').trim();
  }).join(', ');
}

module.exports = { listReports, parseReport };

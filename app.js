import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const BUCKET = 'work';
const SUBJ_SHORT = { language: 'Lang', math: 'Math', science: 'Sci', social: 'SS', hpe: 'HPE', arts: 'Arts' };
const RECENT_KEY = 'swp.recentExpectations';

const state = {
  user: null,
  loaded: false,
  subjects: [],
  strands: [],
  exps: [],
  strandById: new Map(),
  expById: new Map(),
  children: new Map(),      // overall id -> [specific]
  overallsByStrand: new Map(),
  students: [],
  studentById: new Map(),
  artifacts: [],
  settings: null,
  urlCache: new Map(),
};

/* ============================================================ helpers */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// Ontario elementary report periods. Boards vary slightly; the From/To fields can always be adjusted.
function schoolYearStart(d = new Date()) {
  return d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1; // August onward counts as the new school year
}
function termRanges() {
  const y = schoolYearStart();
  return [
    { label: 'Progress report', from: `${y}-09-01`, to: `${y}-11-30` },
    { label: 'Term 1', from: `${y}-09-01`, to: `${y + 1}-01-31` },
    { label: 'Term 2', from: `${y + 1}-02-01`, to: `${y + 1}-06-30` },
    { label: `${y}–${String(y + 1).slice(2)} school year`, from: `${y}-09-01`, to: `${y + 1}-06-30` },
  ];
}
function termChipsHtml(from, to) {
  const chips = termRanges().map((t) => {
    const on = from === t.from && to === t.to;
    return `<button type="button" class="chip" data-term-from="${on ? '' : t.from}" data-term-to="${on ? '' : t.to}" aria-pressed="${on}" title="${esc(fmtDate(t.from))} – ${esc(fmtDate(t.to))}">${esc(t.label)}</button>`;
  }).join('');
  const clear = from || to ? '<button type="button" class="chip" data-term-from="" data-term-to="">Any date</button>' : '';
  return `<div class="chips term-chips">${chips}${clear}</div>`;
}
function bindTermChips(onPick, root = app) {
  $$('[data-term-from]', root).forEach((b) => b.addEventListener('click', () => onPick(b.dataset.termFrom, b.dataset.termTo)));
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 6000 : 2600);
}
function fail(err) {
  console.error(err);
  toast(err?.message || String(err), true);
}

const studentName = (s) => (s ? s.first_name + (s.label ? ` ${s.label}` : '') : 'Unknown');
const strandOf = (exp) => state.strandById.get(exp.strand_id);
const subjectOf = (exp) => strandOf(exp)?.subject_id;
const subjectName = (id) => state.subjects.find((s) => s.id === id)?.name || id;

function tagHtml(exp, { removable = false, showGrade = false } = {}) {
  const subj = subjectOf(exp);
  const title = `${subjectName(subj)} — Grade ${exp.grade} — ${exp.code}${exp.title ? ` ${exp.title}` : ''}: ${exp.body}`;
  return `<span class="tag" data-subject="${subj}" title="${esc(title)}">${esc(SUBJ_SHORT[subj])} ${esc(exp.code)}${showGrade ? ` <small>G${exp.grade}</small>` : ''}${removable ? `<button type="button" data-remove="${exp.id}" aria-label="Remove ${esc(exp.code)}">×</button>` : ''}</span>`;
}

function sortExpIds(ids) {
  const subjOrder = Object.fromEntries(state.subjects.map((s) => [s.id, s.sort]));
  return [...ids]
    .map((id) => state.expById.get(id))
    .filter(Boolean)
    .sort((a, b) => (subjOrder[subjectOf(a)] - subjOrder[subjectOf(b)]) || a.grade - b.grade || strandOf(a).letter.localeCompare(strandOf(b).letter) || a.sort - b.sort);
}

/* ============================================================ data */

async function fetchAll(table, select, orderCol) {
  const out = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    let q = sb.from(table).select(select).range(from, from + size - 1);
    if (orderCol) q = q.order(orderCol);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...data);
    if (data.length < size) break;
  }
  return out;
}

async function loadCurriculum() {
  const [subjects, strands, exps] = await Promise.all([
    fetchAll('subjects', '*', 'sort'),
    fetchAll('strands', '*', 'id'),
    fetchAll('expectations', '*', 'id'),
  ]);
  state.subjects = subjects;
  state.strands = strands.sort((a, b) => a.letter.localeCompare(b.letter));
  state.exps = exps.sort((a, b) => a.sort - b.sort);
  state.strandById = new Map(strands.map((s) => [s.id, s]));
  state.expById = new Map(exps.map((e) => [e.id, e]));
  state.children = new Map();
  state.overallsByStrand = new Map();
  for (const e of state.exps) {
    if (e.level === 'overall') {
      if (!state.overallsByStrand.has(e.strand_id)) state.overallsByStrand.set(e.strand_id, []);
      state.overallsByStrand.get(e.strand_id).push(e);
    } else {
      if (!state.children.has(e.parent_id)) state.children.set(e.parent_id, []);
      state.children.get(e.parent_id).push(e);
    }
  }
}

async function loadStudents() {
  const rows = await fetchAll('students', '*', 'first_name');
  state.students = rows.sort((a, b) => a.first_name.localeCompare(b.first_name) || (a.label || '').localeCompare(b.label || ''));
  state.studentById = new Map(rows.map((s) => [s.id, s]));
}

async function loadArtifacts() {
  const rows = await fetchAll(
    'artifacts',
    'id,image_path,thumb_path,taken_on,note,created_at,artifact_students(student_id),artifact_expectations(expectation_id)',
    'created_at'
  );
  state.artifacts = rows
    .map((r) => ({
      ...r,
      studentIds: r.artifact_students.map((x) => x.student_id),
      expIds: r.artifact_expectations.map((x) => x.expectation_id),
    }))
    .sort((a, b) => b.taken_on.localeCompare(a.taken_on) || b.created_at.localeCompare(a.created_at));
}

async function loadSettings() {
  const { data, error } = await sb.from('teacher_settings').select('*').maybeSingle();
  if (error) throw error;
  state.settings = data || { last_backup_at: null, backup_snooze_until: null };
}

async function saveSettings(patch) {
  const next = { ...state.settings, ...patch, owner: state.user.id };
  const { error } = await sb.from('teacher_settings').upsert(next);
  if (error) throw error;
  state.settings = next;
}

let loadingPromise = null;
function loadAll() {
  loadingPromise ||= Promise.all([loadCurriculum(), loadStudents(), loadArtifacts(), loadSettings()])
    .then(() => { state.loaded = true; })
    .finally(() => { loadingPromise = null; });
  return loadingPromise;
}

async function signedUrls(paths) {
  const now = Date.now();
  const need = [...new Set(paths)].filter((p) => {
    const c = state.urlCache.get(p);
    return !c || c.exp < now + 120000;
  });
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(chunk, 3600);
    if (error) throw error;
    for (const d of data) if (d.signedUrl) state.urlCache.set(d.path, { url: d.signedUrl, exp: now + 3600 * 1000 });
  }
  return Object.fromEntries(paths.map((p) => [p, state.urlCache.get(p)?.url]));
}

async function fillImages(root = app) {
  const imgs = $$('img[data-path]', root);
  if (!imgs.length) return;
  try {
    const urls = await signedUrls(imgs.map((i) => i.dataset.path));
    for (const img of imgs) if (urls[img.dataset.path]) img.src = urls[img.dataset.path];
  } catch (e) { fail(e); }
}

/* ============================================================ filtering */

function expMatches(exp, f) {
  const s = strandOf(exp);
  if (!s) return false;
  if (f.subject && s.subject_id !== f.subject) return false;
  if (f.strand && s.letter !== f.strand) return false;
  if (f.code) {
    const parent = exp.parent_id ? state.expById.get(exp.parent_id) : null;
    if (exp.code !== f.code && parent?.code !== f.code) return false;
  }
  return true;
}

function artifactMatches(a, f) {
  if (f.from && a.taken_on < f.from) return false;
  if (f.to && a.taken_on > f.to) return false;
  if (f.untagged) return a.expIds.length === 0;
  if (!f.subject) return true;
  return a.expIds.some((id) => {
    const e = state.expById.get(id);
    return e && expMatches(e, f);
  });
}

/* ============================================================ routing */

function parseHash() {
  const h = location.hash.slice(1) || '/';
  const [path, qs] = h.split('?');
  return { parts: path.split('/').filter(Boolean), q: new URLSearchParams(qs || '') };
}
function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

let renderToken = 0;
async function render() {
  const token = ++renderToken;
  $('#topbar').hidden = !state.user;
  if (!state.user) return renderLogin();
  if (!state.loaded) {
    app.innerHTML = '<p class="muted center pad">Loading your class…</p>';
    try { await loadAll(); } catch (e) { fail(e); app.innerHTML = '<p class="empty">Could not load data. Check your connection and refresh.</p>'; return; }
    if (token !== renderToken) return;
  }
  const { parts, q } = parseHash();
  const section = parts[0] || '';
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === (section === 'student' ? '' : section === 'edit' ? 'capture' : section)));
  window.scrollTo(0, 0);
  switch (section) {
    case 'student': return renderStudent(parts[1], q);
    case 'capture': return renderEditor(null, q);
    case 'edit': return renderEditor(parts[1], q);
    case 'coverage': return renderCoverage(q);
    case 'students': return renderStudents();
    case 'settings': return renderSettings();
    default: return renderClass();
  }
}

/* ============================================================ login */

function renderLogin() {
  app.innerHTML = `
    <div class="login card stack">
      <h1>Student Work Portfolio</h1>
      <p class="muted center small">Sign in to continue</p>
      <form id="login" class="stack">
        <label class="field"><span>Email</span><input type="email" name="email" autocomplete="username" required></label>
        <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn primary" style="width:100%">Sign in</button>
      </form>
    </div>`;
  $('#login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const btn = $('button', ev.target);
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: fd.get('email'), password: fd.get('password') });
    btn.disabled = false;
    if (error) toast(error.message, true);
  });
}

/* ============================================================ class view */

function workCard(a, { showStudents = true } = {}) {
  const tags = sortExpIds(a.expIds);
  const shown = tags.slice(0, 4).map((e) => tagHtml(e)).join('');
  const more = tags.length > 4 ? `<span class="tag">+${tags.length - 4}</span>` : '';
  const who = showStudents ? `<div class="who">${esc(a.studentIds.map((id) => studentName(state.studentById.get(id))).join(', ') || 'No student')}</div>` : '';
  return `
    <button type="button" class="work-card" data-artifact="${a.id}">
      <img class="thumb" data-path="${esc(a.thumb_path)}" alt="Student work from ${esc(fmtDate(a.taken_on))}">
      <div class="body">
        ${who}
        <div class="date">${esc(fmtDate(a.taken_on))}</div>
        <div class="tags">${shown}${more}${tags.length ? '' : '<span class="tag">Untagged</span>'}</div>
        ${a.note ? `<div class="note">${esc(a.note)}</div>` : ''}
      </div>
    </button>`;
}

function bindWorkCards(root = app) {
  $$('[data-artifact]', root).forEach((el) => el.addEventListener('click', () => openDetail(el.dataset.artifact)));
}

function renderClass() {
  const active = state.students.filter((s) => s.active);
  if (!active.length) {
    app.innerHTML = `
      <h1>Your class</h1>
      <div class="empty card">
        <p>No students yet.</p>
        <a class="btn primary" href="#/students">Add your class list</a>
      </div>`;
    return;
  }
  const stats = new Map(active.map((s) => [s.id, { count: 0, last: '' }]));
  for (const a of state.artifacts) {
    for (const id of a.studentIds) {
      const st = stats.get(id);
      if (!st) continue;
      st.count++;
      if (a.taken_on > st.last) st.last = a.taken_on;
    }
  }
  const untagged = state.artifacts.filter((a) => !a.expIds.length).length;
  const group = (g) => {
    const list = active.filter((s) => s.grade === g);
    if (!list.length) return '';
    return `<section class="grade-group"><h2>Grade ${g} <span class="muted small">(${list.length})</span></h2>
      <div class="student-grid">${list.map((s) => {
        const st = stats.get(s.id);
        return `<a class="student-card" href="#/student/${s.id}" data-name="${esc(studentName(s).toLowerCase())}">
          <div class="avatar">${esc(s.first_name.slice(0, 1).toUpperCase())}</div>
          <div class="name">${esc(studentName(s))}</div>
          <div class="meta">${st.count} piece${st.count === 1 ? '' : 's'}${st.last ? ` · last ${esc(fmtDate(st.last))}` : ''}</div>
        </a>`;
      }).join('')}</div></section>`;
  };
  const recent = state.artifacts.slice(0, 12);
  app.innerHTML = `
    <div class="row"><h1>Your class</h1><span class="spacer"></span><a class="btn primary" href="#/capture">+ Add work</a></div>
    ${backupBannerHtml()}
    <input type="search" id="student-search" class="student-search" placeholder="Search for a student" autocomplete="off" aria-label="Search for a student">
    ${untagged ? `<p class="muted small">${untagged} piece${untagged === 1 ? ' has' : 's have'} no curriculum tags yet.</p>` : ''}
    ${group(2)}${group(3)}
    <p class="empty" id="no-match" hidden>No student matches that name.</p>
    ${recent.length ? `<section id="recent"><h2>Recently added</h2><div class="strip">${recent.map((a) => workCard(a)).join('')}</div></section>` : ''}`;

  const search = $('#student-search');
  const filter = () => {
    const term = search.value.trim().toLowerCase();
    let shown = 0;
    $$('.student-card').forEach((c) => {
      const hit = !term || c.dataset.name.includes(term);
      c.hidden = !hit;
      if (hit) shown++;
    });
    $$('.grade-group').forEach((g) => { g.hidden = !$$('.student-card', g).some((c) => !c.hidden); });
    $('#no-match').hidden = shown > 0;
    const rec = $('#recent');
    if (rec) rec.hidden = !!term;
  };
  search.addEventListener('input', filter);
  search.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    const visible = $$('.student-card').filter((c) => !c.hidden);
    if (visible.length === 1) location.hash = visible[0].getAttribute('href');
  });
  bindBackupBanner();
  bindWorkCards();
  fillImages();
}

/* ---------- backup reminder ---------- */

const BACKUP_EVERY_DAYS = 30;
function backupBannerHtml() {
  if (!state.artifacts.length || !state.settings) return '';
  const now = Date.now();
  const snooze = state.settings.backup_snooze_until ? Date.parse(state.settings.backup_snooze_until) : 0;
  if (snooze > now) return '';
  const last = state.settings.last_backup_at ? Date.parse(state.settings.last_backup_at) : 0;
  const days = last ? Math.floor((now - last) / 86400000) : null;
  if (days !== null && days < BACKUP_EVERY_DAYS) return '';
  const msg = days === null
    ? `You haven't downloaded a backup yet. You have ${state.artifacts.length} piece${state.artifacts.length === 1 ? '' : 's'} of work saved.`
    : `It's been ${days} days since your last backup.`;
  return `<div class="banner" id="backup-banner">
    <div><strong>Time for a backup.</strong> ${esc(msg)} The free plan doesn't keep its own backups.</div>
    <div class="row"><button class="btn small primary" id="backup-now">Back up now</button><button class="btn small" id="backup-later">Remind me next week</button></div>
  </div>`;
}
function bindBackupBanner() {
  $('#backup-now')?.addEventListener('click', async (ev) => {
    ev.currentTarget.disabled = true;
    const ok = await exportZip(state.artifacts, 'student-work-portfolio', { fullBackup: true });
    if (ok) $('#backup-banner')?.remove();
    else ev.currentTarget.disabled = false;
  });
  $('#backup-later')?.addEventListener('click', async () => {
    try {
      await saveSettings({ backup_snooze_until: new Date(Date.now() + 7 * 86400000).toISOString() });
      $('#backup-banner')?.remove();
    } catch (e) { fail(e); }
  });
}

/* ============================================================ student view */

function renderStudent(id, q) {
  const st = state.studentById.get(id);
  if (!st) { app.innerHTML = '<p class="empty">Student not found. <a href="#/">Back to class</a></p>'; return; }
  const f = {
    subject: q.get('subject') || '',
    strand: q.get('strand') || '',
    code: q.get('code') || '',
    from: q.get('from') || '',
    to: q.get('to') || '',
    untagged: q.get('untagged') === '1',
  };
  const strands = state.strands.filter((s) => s.subject_id === f.subject && s.grade === st.grade);
  const strand = strands.find((s) => s.letter === f.strand);
  const codeOptions = strand
    ? (state.overallsByStrand.get(strand.id) || []).flatMap((o) => [o, ...(state.children.get(o.id) || [])])
    : [];
  const all = state.artifacts.filter((a) => a.studentIds.includes(id));
  const list = all.filter((a) => artifactMatches(a, f));

  app.innerHTML = `
    <div class="row">
      <div>
        <a href="#/" class="small">← Class</a>
        <h1>${esc(studentName(st))}</h1>
        <div class="muted">Grade ${st.grade} · ${all.length} piece${all.length === 1 ? '' : 's'} of work</div>
      </div>
      <span class="spacer"></span>
      <a class="btn primary" href="#/capture?student=${st.id}">+ Add work</a>
      <button class="btn" id="pdf" ${list.length ? '' : 'disabled'}>Printable PDF</button>
      <button class="btn" id="dl" ${list.length ? '' : 'disabled'}>Download photos</button>
    </div>
    <div class="filters">
      <label class="field"><span>Subject</span>
        <select id="f-subject">
          <option value="">All subjects</option>
          ${state.subjects.map((s) => `<option value="${s.id}" ${s.id === f.subject ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          <option value="__untagged" ${f.untagged ? 'selected' : ''}>Untagged only</option>
        </select></label>
      <label class="field"><span>Strand</span>
        <select id="f-strand" ${f.subject ? '' : 'disabled'}>
          <option value="">All strands</option>
          ${strands.map((s) => `<option value="${esc(s.letter)}" ${s.letter === f.strand ? 'selected' : ''}>${esc(s.letter)}. ${esc(s.title)}</option>`).join('')}
        </select></label>
      <label class="field"><span>Expectation</span>
        <select id="f-code" ${strand ? '' : 'disabled'}>
          <option value="">All expectations</option>
          ${codeOptions.map((e) => `<option value="${esc(e.code)}" ${e.code === f.code ? 'selected' : ''}>${e.level === 'specific' ? '  ' : ''}${esc(e.code)} ${esc(e.title || e.body).slice(0, 70)}</option>`).join('')}
        </select></label>
      <label class="field"><span>From</span><input type="date" id="f-from" value="${esc(f.from)}"></label>
      <label class="field"><span>To</span><input type="date" id="f-to" value="${esc(f.to)}"></label>
    </div>
    ${termChipsHtml(f.from, f.to)}
    ${list.length
      ? `<p class="muted small">${list.length} shown</p><div class="work-grid">${list.map((a) => workCard(a, { showStudents: a.studentIds.length > 1 })).join('')}</div>`
      : `<div class="empty card">${all.length ? 'Nothing matches these filters.' : 'No work added yet.'}</div>`}`;

  const update = (patch) => {
    const next = { ...f, ...patch };
    const p = new URLSearchParams();
    if (next.untagged) p.set('untagged', '1');
    else {
      if (next.subject) p.set('subject', next.subject);
      if (next.subject && next.strand) p.set('strand', next.strand);
      if (next.subject && next.strand && next.code) p.set('code', next.code);
    }
    if (next.from) p.set('from', next.from);
    if (next.to) p.set('to', next.to);
    const qs = p.toString();
    go(`#/student/${id}${qs ? `?${qs}` : ''}`);
  };
  $('#f-subject').addEventListener('change', (e) => {
    const v = e.target.value;
    update(v === '__untagged' ? { untagged: true, subject: '', strand: '', code: '' } : { untagged: false, subject: v, strand: '', code: '' });
  });
  $('#f-strand').addEventListener('change', (e) => update({ strand: e.target.value, code: '' }));
  $('#f-code').addEventListener('change', (e) => update({ code: e.target.value }));
  $('#f-from').addEventListener('change', (e) => update({ from: e.target.value }));
  $('#f-to').addEventListener('change', (e) => update({ to: e.target.value }));
  bindTermChips((from, to) => update({ from, to }));
  $('#dl').addEventListener('click', () => exportZip(list, `${st.first_name}${st.label ? '-' + st.label : ''}-work`));
  $('#pdf').addEventListener('click', (ev) => studentPdf(st, list, f, ev.currentTarget));
  bindWorkCards();
  fillImages();
}

/* ============================================================ detail dialog */

async function openDetail(id) {
  const a = state.artifacts.find((x) => x.id === id);
  if (!a) return;
  const dlg = $('#detail');
  const exps = sortExpIds(a.expIds);
  dlg.innerHTML = `
    <div class="detail-inner">
      <div class="detail-img"><img data-path="${esc(a.image_path)}" alt="Student work"></div>
      <div class="detail-side stack">
        <button class="btn small close" id="d-close">Close</button>
        <div>
          <div class="muted small">${esc(fmtDate(a.taken_on))}</div>
          <h2 style="margin-top:2px">${a.studentIds.map((sid) => {
            const s = state.studentById.get(sid);
            return s ? `<a href="#/student/${s.id}">${esc(studentName(s))}</a>` : 'Unknown';
          }).join(', ') || 'No student'}</h2>
        </div>
        ${a.note ? `<p>${esc(a.note)}</p>` : ''}
        <div>
          <h3>Curriculum</h3>
          ${exps.length ? exps.map((e) => `
            <div class="exp-detail">${tagHtml(e, { showGrade: true })}
              <div>${e.title ? `<strong>${esc(e.title)}:</strong> ` : ''}${esc(e.body)}</div>
            </div>`).join('') : '<p class="muted">No expectations tagged.</p>'}
        </div>
        <div class="row">
          <a class="btn" href="#/edit/${a.id}" id="d-edit">Edit</a>
          <button class="btn" id="d-dl">Download photo</button>
          <span class="spacer"></span>
          <button class="btn danger" id="d-del">Delete</button>
        </div>
      </div>
    </div>`;
  $('#d-close', dlg).addEventListener('click', () => dlg.close());
  $('#d-edit', dlg).addEventListener('click', () => dlg.close());
  $$('a[href^="#/student/"]', dlg).forEach((el) => el.addEventListener('click', () => dlg.close()));
  $('#d-dl', dlg).addEventListener('click', async () => {
    try {
      const { data, error } = await sb.storage.from(BUCKET).download(a.image_path);
      if (error) throw error;
      const names = a.studentIds.map((sid) => state.studentById.get(sid)?.first_name).filter(Boolean).join('-') || 'work';
      saveBlob(data, `${names}-${a.taken_on}.jpg`);
    } catch (e) { fail(e); }
  });
  $('#d-del', dlg).addEventListener('click', async () => {
    if (!confirm('Delete this piece of work? This cannot be undone.')) return;
    try {
      await deleteArtifacts([a]);
      dlg.close();
      toast('Deleted');
      render();
    } catch (e) { fail(e); }
  });
  dlg.showModal();
  fillImages(dlg);
}

async function deleteArtifacts(list) {
  const paths = list.flatMap((a) => [a.image_path, a.thumb_path]);
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw error;
  }
  const ids = list.map((a) => a.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await sb.from('artifacts').delete().in('id', ids.slice(i, i + 200));
    if (error) throw error;
  }
  const gone = new Set(ids);
  state.artifacts = state.artifacts.filter((a) => !gone.has(a.id));
}

/* ============================================================ image processing */

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image. Try taking the photo again.')); };
    img.src = url;
  });
}

// Re-encoding through a canvas shrinks the file and strips EXIF data (including GPS).
function toJpeg(img, max, quality) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const scale = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Image conversion failed'))), 'image/jpeg', quality));
}

/* ============================================================ editor (add / edit work) */

function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}
function pushRecent(ids) {
  try {
    const next = [...ids, ...getRecent().filter((x) => !ids.includes(x))].slice(0, 30);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage unavailable */ }
}

function renderEditor(editId, q) {
  const editing = editId ? state.artifacts.find((a) => a.id === editId) : null;
  if (editId && !editing) { app.innerHTML = '<p class="empty">That piece of work was not found. <a href="#/">Back to class</a></p>'; return; }
  const active = state.students.filter((s) => s.active || editing?.studentIds.includes(s.id));
  if (!active.length) {
    app.innerHTML = '<div class="empty card"><p>Add your class list before adding work.</p><a class="btn primary" href="#/students">Add students</a></div>';
    return;
  }

  const pre = q.get('student');
  const draft = {
    photos: [],
    studentIds: new Set(editing ? editing.studentIds : pre && state.studentById.has(pre) ? [pre] : []),
    expIds: new Set(editing ? editing.expIds : []),
    date: editing ? editing.taken_on : today(),
    note: editing ? editing.note || '' : '',
    grade: 2,
    gradeManual: false,
    subject: 'language',
    strand: '',
    search: '',
    showHidden: false,
  };
  const autoGrade = () => {
    if (draft.gradeManual) return;
    const grades = new Set([...draft.studentIds].map((id) => state.studentById.get(id)?.grade).filter(Boolean));
    if (grades.size === 1) draft.grade = [...grades][0];
  };
  autoGrade();
  if (editing && editing.expIds.length) {
    const first = state.expById.get(editing.expIds[0]);
    if (first) { draft.subject = subjectOf(first); if (!draft.gradeManual) draft.grade = first.grade; }
  }

  app.innerHTML = `
    <div class="row"><h1>${editing ? 'Edit work' : 'Add work'}</h1></div>
    <div class="editor">
      <div class="left stack">
        <div class="card stack">
          <h3 style="margin:0">Photo${editing ? '' : 's'}</h3>
          ${editing
            ? `<div class="edit-photo"><img data-path="${esc(editing.image_path)}" alt="Student work"></div>`
            : `<div class="photo-drop">
                 <label class="btn primary">Take photo<input type="file" accept="image/*" capture="environment" id="cam" hidden></label>
                 <label class="btn">Choose from library<input type="file" accept="image/*" multiple id="lib" hidden></label>
                 <span class="muted small">Each photo is saved as its own piece of work with the same students and tags.</span>
               </div>
               <div class="previews" id="previews"></div>`}
        </div>
        <div class="card stack">
          <h3 style="margin:0">Students</h3>
          ${active.length > 8 ? '<input type="search" id="chip-search" placeholder="Find a student" autocomplete="off" aria-label="Find a student">' : ''}
          <div id="student-chips"></div>
        </div>
        <div class="card stack">
          <label class="field"><span>Date</span><input type="date" id="date" value="${esc(draft.date)}"></label>
          <label class="field"><span>Note (optional)</span><textarea id="note" placeholder="What were they working on? Anything you noticed?">${esc(draft.note)}</textarea></label>
        </div>
      </div>
      <div class="right stack">
        <div class="card stack">
          <div class="row"><h3 style="margin:0">Curriculum tags</h3><span class="spacer"></span><span class="muted small" id="tag-count"></span></div>
          <div class="tags" id="selected-tags"></div>
        </div>
        <div class="card stack" id="picker"></div>
      </div>
    </div>
    <div class="savebar">
      <span class="progress" id="progress"></span>
      <a class="btn" href="${editing ? '#/' : (pre ? `#/student/${pre}` : '#/')}">Cancel</a>
      ${editing ? '' : '<button class="btn" id="save-more">Save &amp; add another</button>'}
      <button class="btn primary" id="save">Save</button>
    </div>`;

  /* ---- photos ---- */
  const renderPhotos = () => {
    const box = $('#previews');
    if (!box) return;
    box.innerHTML = draft.photos.map((p, i) => `<div class="preview"><img src="${p.url}" alt="Photo ${i + 1}"><button type="button" data-rm="${i}" aria-label="Remove photo">×</button></div>`).join('');
    $$('[data-rm]', box).forEach((b) => b.addEventListener('click', () => {
      const [p] = draft.photos.splice(Number(b.dataset.rm), 1);
      URL.revokeObjectURL(p.url);
      renderPhotos();
    }));
  };
  const addFiles = (files) => {
    for (const file of files) draft.photos.push({ file, url: URL.createObjectURL(file) });
    renderPhotos();
  };
  if (!editing) {
    $('#cam').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('#lib').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  }

  /* ---- students ---- */
  const renderStudentChips = () => {
    const box = $('#student-chips');
    const html = [2, 3].map((g) => {
      const list = active.filter((s) => s.grade === g);
      if (!list.length) return '';
      return `<div class="chip-group"><div class="muted small" style="margin:6px 0">Grade ${g}</div><div class="chips">${list.map((s) =>
        `<button type="button" class="chip" data-student="${s.id}" data-name="${esc(studentName(s).toLowerCase())}" aria-pressed="${draft.studentIds.has(s.id)}">${esc(s.first_name)}${s.label ? `<span class="sub">${esc(s.label)}</span>` : ''}</button>`).join('')}</div></div>`;
    }).join('');
    box.innerHTML = html;
    filterStudentChips();
    $$('[data-student]', box).forEach((b) => b.addEventListener('click', () => {
      const sid = b.dataset.student;
      if (draft.studentIds.has(sid)) draft.studentIds.delete(sid); else draft.studentIds.add(sid);
      b.setAttribute('aria-pressed', draft.studentIds.has(sid));
      const before = draft.grade;
      autoGrade();
      if (draft.grade !== before) renderPicker();
    }));
  };

  // Narrow the chips by name; students already picked always stay visible.
  function filterStudentChips() {
    const term = ($('#chip-search')?.value || '').trim().toLowerCase();
    $$('#student-chips [data-student]').forEach((c) => {
      c.hidden = !!term && !c.dataset.name.includes(term) && c.getAttribute('aria-pressed') !== 'true';
    });
    $$('#student-chips .chip-group').forEach((g) => { g.hidden = !$$('[data-student]', g).some((c) => !c.hidden); });
  }
  $('#chip-search')?.addEventListener('input', filterStudentChips);

  /* ---- selected tags ---- */
  const renderSelected = () => {
    const box = $('#selected-tags');
    const list = sortExpIds(draft.expIds);
    const grades = new Set([...draft.studentIds].map((id) => state.studentById.get(id)?.grade));
    box.innerHTML = list.length
      ? list.map((e) => tagHtml(e, { removable: true, showGrade: grades.size > 1 || !grades.has(e.grade) })).join('')
      : '<span class="muted small">None yet. Pick expectations below.</span>';
    $('#tag-count').textContent = list.length ? `${list.length} selected` : '';
    $$('[data-remove]', box).forEach((b) => b.addEventListener('click', () => {
      draft.expIds.delete(Number(b.dataset.remove));
      renderSelected();
      renderPicker();
    }));
  };

  /* ---- picker ---- */
  const matchesSearch = (e, term) => `${e.code} ${e.title || ''} ${e.body}`.toLowerCase().includes(term);
  const expRow = (e, showSubject = false) => `
    <label class="exp-row ${e.level}">
      <input type="checkbox" data-exp="${e.id}" ${draft.expIds.has(e.id) ? 'checked' : ''}>
      <span class="code">${esc(e.code)}</span>
      <span class="txt">${showSubject ? `<span class="subj">${esc(subjectName(subjectOf(e)))}</span><br>` : ''}${e.title ? `<span class="ttl">${esc(e.title)}:</span> ` : ''}${esc(e.body)}</span>
    </label>`;

  function renderPicker() {
    const box = $('#picker');
    const term = draft.search.trim().toLowerCase();
    const grades = new Set([...draft.studentIds].map((id) => state.studentById.get(id)?.grade).filter(Boolean));
    const visibleStrands = state.strands.filter((s) => s.grade === draft.grade && (draft.showHidden || !s.hidden_by_default));
    const subjStrands = visibleStrands.filter((s) => s.subject_id === draft.subject);

    let listHtml = '';
    if (term) {
      const subjOrder = state.subjects.map((s) => s.id);
      const hits = [];
      for (const subj of subjOrder) {
        for (const s of visibleStrands.filter((x) => x.subject_id === subj)) {
          for (const o of state.overallsByStrand.get(s.id) || []) {
            const kids = (state.children.get(o.id) || []).filter((c) => matchesSearch(c, term));
            if (matchesSearch(o, term) || kids.length) hits.push({ s, o, kids });
          }
        }
      }
      listHtml = hits.length
        ? hits.map(({ s, o, kids }) => `<div class="exp-strand">${esc(subjectName(s.subject_id))} · ${esc(s.letter)}. ${esc(s.title)}</div>${expRow(o)}${kids.map((k) => expRow(k)).join('')}`).join('')
        : '<p class="muted pad center">No matches for this grade.</p>';
    } else {
      const shown = draft.strand ? subjStrands.filter((s) => s.letter === draft.strand) : subjStrands;
      listHtml = shown.map((s) => `
        <div class="exp-strand">${esc(s.letter)}. ${esc(s.title)}</div>
        ${(state.overallsByStrand.get(s.id) || []).map((o) => expRow(o) + (state.children.get(o.id) || []).map((k) => expRow(k)).join('')).join('')}
      `).join('');
    }

    const recent = getRecent().map((id) => state.expById.get(id)).filter((e) => e && e.grade === draft.grade).slice(0, 10);

    box.innerHTML = `
      <div class="row">
        <span class="muted small">Grade</span>
        <div class="seg">${[2, 3].map((g) => `<button type="button" data-grade="${g}" aria-pressed="${draft.grade === g}">Grade ${g}</button>`).join('')}</div>
        ${grades.size > 1 ? '<span class="muted small">Mixed-grade group: tag from each grade as needed.</span>' : ''}
      </div>
      <input type="search" id="exp-search" placeholder="Search all subjects (e.g. “fractions”, “B2.1”)" value="${esc(draft.search)}">
      ${recent.length && !term ? `<div><div class="muted small" style="margin-bottom:6px">Recently used</div><div class="chips">${recent.map((e) =>
        `<button type="button" class="chip" data-quick="${e.id}" aria-pressed="${draft.expIds.has(e.id)}" title="${esc(e.body)}">${esc(SUBJ_SHORT[subjectOf(e)])} ${esc(e.code)}</button>`).join('')}</div></div>` : ''}
      ${term ? '' : `
        <div class="subject-tabs">${state.subjects.map((s) => `<button type="button" data-subject="${s.id}" aria-pressed="${draft.subject === s.id}">${esc(s.name)}</button>`).join('')}</div>
        <div class="chips">
          <button type="button" class="chip" data-strand="" aria-pressed="${!draft.strand}">All strands</button>
          ${subjStrands.map((s) => `<button type="button" class="chip" data-strand="${esc(s.letter)}" aria-pressed="${draft.strand === s.letter}" title="${esc(s.title)}">${esc(s.letter)}. ${esc(s.title.length > 28 ? s.title.slice(0, 26) + '…' : s.title)}</button>`).join('')}
        </div>`}
      <div class="exp-list" id="exp-list">${listHtml}</div>
      <label class="row small muted"><input type="checkbox" id="show-hidden" ${draft.showHidden ? 'checked' : ''}> Show social-emotional learning strands (Math A, HPE A — not assessed)</label>`;

    $$('[data-grade]', box).forEach((b) => b.addEventListener('click', () => { draft.grade = Number(b.dataset.grade); draft.gradeManual = true; draft.strand = ''; renderPicker(); }));
    $$('[data-subject]', box).forEach((b) => b.addEventListener('click', () => { draft.subject = b.dataset.subject; draft.strand = ''; renderPicker(); }));
    $$('[data-strand]', box).forEach((b) => b.addEventListener('click', () => { draft.strand = b.dataset.strand; renderPicker(); }));
    $$('[data-quick]', box).forEach((b) => b.addEventListener('click', () => {
      const eid = Number(b.dataset.quick);
      if (draft.expIds.has(eid)) draft.expIds.delete(eid); else draft.expIds.add(eid);
      renderSelected(); renderPicker();
    }));
    $$('[data-exp]', box).forEach((cb) => cb.addEventListener('change', () => {
      const eid = Number(cb.dataset.exp);
      if (cb.checked) draft.expIds.add(eid); else draft.expIds.delete(eid);
      renderSelected();
    }));
    $('#show-hidden', box).addEventListener('change', (e) => { draft.showHidden = e.target.checked; renderPicker(); });
    const search = $('#exp-search', box);
    let t;
    search.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const pos = search.selectionStart;
        draft.search = search.value;
        renderPicker();
        const again = $('#exp-search');
        again.focus();
        try { again.setSelectionRange(pos, pos); } catch { /* ignore */ }
      }, 200);
    });
  }

  renderStudentChips();
  renderSelected();
  renderPicker();
  renderPhotos();
  if (editing) fillImages();

  $('#date').addEventListener('change', (e) => { draft.date = e.target.value || today(); });
  $('#note').addEventListener('input', (e) => { draft.note = e.target.value; });

  /* ---- save ---- */
  const setBusy = (busy, msg = '') => {
    $$('.savebar button').forEach((b) => { b.disabled = busy; });
    $('#progress').textContent = msg;
  };

  async function save(another) {
    const studentIds = [...draft.studentIds];
    const expIds = [...draft.expIds];
    if (!editing && !draft.photos.length) return toast('Add a photo first', true);
    if (!studentIds.length) return toast('Pick at least one student', true);
    const note = draft.note.trim() || null;
    try {
      if (editing) {
        setBusy(true, 'Saving…');
        const { error: e1 } = await sb.from('artifacts').update({ taken_on: draft.date, note }).eq('id', editing.id);
        if (e1) throw e1;
        const { error: e2 } = await sb.from('artifact_students').delete().eq('artifact_id', editing.id);
        if (e2) throw e2;
        const { error: e3 } = await sb.from('artifact_expectations').delete().eq('artifact_id', editing.id);
        if (e3) throw e3;
        const { error: e4 } = await sb.from('artifact_students').insert(studentIds.map((sid) => ({ artifact_id: editing.id, student_id: sid })));
        if (e4) throw e4;
        if (expIds.length) {
          const { error: e5 } = await sb.from('artifact_expectations').insert(expIds.map((eid) => ({ artifact_id: editing.id, expectation_id: eid })));
          if (e5) throw e5;
        }
      } else {
        const uid = state.user.id;
        for (let i = 0; i < draft.photos.length; i++) {
          setBusy(true, `Saving photo ${i + 1} of ${draft.photos.length}…`);
          const id = crypto.randomUUID();
          const img = await loadImage(draft.photos[i].file);
          const [full, thumb] = await Promise.all([toJpeg(img, 1600, 0.82), toJpeg(img, 480, 0.72)]);
          const image_path = `${uid}/${id}.jpg`;
          const thumb_path = `${uid}/${id}_thumb.jpg`;
          const up1 = await sb.storage.from(BUCKET).upload(image_path, full, { contentType: 'image/jpeg', upsert: false });
          if (up1.error) throw up1.error;
          const up2 = await sb.storage.from(BUCKET).upload(thumb_path, thumb, { contentType: 'image/jpeg', upsert: false });
          if (up2.error) { await sb.storage.from(BUCKET).remove([image_path]); throw up2.error; }
          const { error } = await sb.from('artifacts').insert({ id, image_path, thumb_path, taken_on: draft.date, note });
          if (error) { await sb.storage.from(BUCKET).remove([image_path, thumb_path]); throw error; }
          const { error: es } = await sb.from('artifact_students').insert(studentIds.map((sid) => ({ artifact_id: id, student_id: sid })));
          if (es) throw es;
          if (expIds.length) {
            const { error: ee } = await sb.from('artifact_expectations').insert(expIds.map((eid) => ({ artifact_id: id, expectation_id: eid })));
            if (ee) throw ee;
          }
        }
      }
      if (expIds.length) pushRecent(expIds);
      setBusy(true, 'Refreshing…');
      await loadArtifacts();
      toast(editing ? 'Saved' : `Saved ${draft.photos.length} piece${draft.photos.length === 1 ? '' : 's'} of work`);
      if (another) {
        draft.photos.forEach((p) => URL.revokeObjectURL(p.url));
        draft.photos = [];
        draft.studentIds.clear();
        draft.note = '';
        $('#note').value = '';
        renderPhotos();
        if ($('#chip-search')) $('#chip-search').value = '';
        renderStudentChips();
        setBusy(false, 'Tags and date kept. Pick the next student.');
        window.scrollTo(0, 0);
      } else {
        go(studentIds.length === 1 ? `#/student/${studentIds[0]}` : '#/');
      }
    } catch (e) {
      setBusy(false, '');
      fail(e);
      await loadArtifacts().catch(() => {});
    }
  }
  $('#save').addEventListener('click', () => save(false));
  $('#save-more')?.addEventListener('click', () => save(true));
}

/* ============================================================ coverage */

function renderCoverage(q) {
  const grade = Number(q.get('grade')) === 3 ? 3 : 2;
  const subject = state.subjects.some((s) => s.id === q.get('subject')) ? q.get('subject') : 'language';
  const level = ['strand', 'overall', 'specific'].includes(q.get('level')) ? q.get('level') : 'strand';
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  const students = state.students.filter((s) => s.active && s.grade === grade);
  const strands = state.strands.filter((s) => s.subject_id === subject && s.grade === grade && !s.hidden_by_default);

  let cols = [];
  if (level === 'strand') {
    cols = strands.map((s) => ({ label: s.letter, title: `${s.letter}. ${s.title}`, link: { strand: s.letter }, hit: (e) => e.strand_id === s.id }));
  } else {
    for (const s of strands) {
      for (const o of state.overallsByStrand.get(s.id) || []) {
        const kids = state.children.get(o.id) || [];
        if (level === 'overall') {
          cols.push({ label: o.code, title: `${o.code}${o.title ? ` ${o.title}` : ''}: ${o.body}`, link: { strand: s.letter, code: o.code }, hit: (e) => e.id === o.id || e.parent_id === o.id });
        } else if (!kids.length) {
          cols.push({ label: o.code, title: `${o.code}${o.title ? ` ${o.title}` : ''}: ${o.body}`, link: { strand: s.letter, code: o.code }, hit: (e) => e.id === o.id });
        } else {
          for (const k of kids) cols.push({ label: k.code, title: `${k.code}${k.title ? ` ${k.title}` : ''}: ${k.body}`, link: { strand: s.letter, code: k.code }, hit: (e) => e.id === k.id });
        }
      }
    }
  }

  const ids = new Set(students.map((s) => s.id));
  const counts = new Map(students.map((s) => [s.id, new Array(cols.length).fill(0)]));
  for (const a of state.artifacts) {
    if ((from && a.taken_on < from) || (to && a.taken_on > to)) continue;
    const who = a.studentIds.filter((id) => ids.has(id));
    if (!who.length) continue;
    const exps = a.expIds.map((id) => state.expById.get(id)).filter((e) => e && e.grade === grade);
    if (!exps.length) continue;
    cols.forEach((c, i) => {
      if (exps.some(c.hit)) for (const sid of who) counts.get(sid)[i]++;
    });
  }
  const heat = (n) => (n === 0 ? 'h0' : n === 1 ? 'h1' : n <= 3 ? 'h2' : 'h3');
  const link = (sid, l) => {
    const p = new URLSearchParams({ subject });
    if (l.strand) p.set('strand', l.strand);
    if (l.code) p.set('code', l.code);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    return `#/student/${sid}?${p}`;
  };
  const setQ = (patch) => {
    const p = new URLSearchParams({ grade, subject, level, from, to, ...patch });
    for (const k of ['from', 'to']) if (!p.get(k)) p.delete(k);
    go(`#/coverage?${p}`);
  };

  app.innerHTML = `
    <h1>Coverage</h1>
    <p class="muted">How many pieces of work each student has for each part of the curriculum. Tap a number to see that work.</p>
    <div class="row" style="margin:14px 0">
      <div class="seg">${[2, 3].map((g) => `<button type="button" data-grade="${g}" aria-pressed="${grade === g}">Grade ${g}</button>`).join('')}</div>
      <div class="seg">${[['strand', 'Strands'], ['overall', 'Overall'], ['specific', 'Specific']].map(([v, l]) => `<button type="button" data-level="${v}" aria-pressed="${level === v}">${l}</button>`).join('')}</div>
    </div>
    <div class="subject-tabs" style="margin-bottom:14px">${state.subjects.map((s) => `<button type="button" data-subject="${s.id}" aria-pressed="${subject === s.id}">${esc(s.name)}</button>`).join('')}</div>
    ${termChipsHtml(from, to)}
    ${from || to ? `<p class="muted small">Counting work from ${esc(from ? fmtDate(from) : 'the start')} to ${esc(to ? fmtDate(to) : 'today')}.</p>` : ''}
    ${!students.length ? `<div class="empty card">No active Grade ${grade} students.</div>` : `
    <div class="cov-wrap">
      <table class="cov">
        <thead><tr><th class="name">Student</th>${cols.map((c) => `<th title="${esc(c.title)}">${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody>${students.map((s) => `<tr><th class="name"><a href="#/student/${s.id}">${esc(studentName(s))}</a></th>${counts.get(s.id).map((n, i) =>
          `<td class="${heat(n)}"><a href="${link(s.id, cols[i].link)}">${n || '·'}</a></td>`).join('')}</tr>`).join('')}</tbody>
        <tfoot><tr><th class="name">Students with evidence</th>${cols.map((_, i) => {
          const n = students.filter((s) => counts.get(s.id)[i] > 0).length;
          return `<th>${n}/${students.length}</th>`;
        }).join('')}</tr></tfoot>
      </table>
    </div>
    ${level !== 'strand' ? '<p class="muted small">Hover or long-press a column heading to see the full expectation.</p>' : ''}`}`;

  $$('[data-grade]').forEach((b) => b.addEventListener('click', () => setQ({ grade: b.dataset.grade })));
  $$('[data-level]').forEach((b) => b.addEventListener('click', () => setQ({ level: b.dataset.level })));
  $$('.subject-tabs [data-subject]').forEach((b) => b.addEventListener('click', () => setQ({ subject: b.dataset.subject })));
  bindTermChips((f, t) => setQ({ from: f, to: t }));
}

/* ============================================================ students admin */

function renderStudents() {
  const list = [...state.students].sort((a, b) => (b.active - a.active) || a.grade - b.grade || a.first_name.localeCompare(b.first_name));
  app.innerHTML = `
    <h1>Students</h1>
    <p class="muted">Use first names only. If two students share a first name, add a short label (like a last initial) to tell them apart.</p>
    <div class="card stack">
      <h3 style="margin:0">Add students</h3>
      <form id="add" class="stack">
        <label class="field"><span>First names — one per line</span><textarea name="names" placeholder="Ava&#10;Liam&#10;Noah" required></textarea></label>
        <div class="row">
          <label class="field" style="width:160px"><span>Grade</span><select name="grade"><option value="2">Grade 2</option><option value="3">Grade 3</option></select></label>
          <span class="spacer"></span>
          <button class="btn primary">Add</button>
        </div>
      </form>
    </div>
    <h2>Class list <span class="muted small">(${state.students.filter((s) => s.active).length} active)</span></h2>
    ${list.length ? `<div class="student-rows">${list.map((s) => `
      <form class="student-row ${s.active ? '' : 'inactive'}" data-id="${s.id}">
        <input type="text" name="first_name" value="${esc(s.first_name)}" maxlength="40" required aria-label="First name">
        <input type="text" name="label" value="${esc(s.label || '')}" maxlength="20" placeholder="Label (optional)" aria-label="Label">
        <select name="grade" aria-label="Grade"><option value="2" ${s.grade === 2 ? 'selected' : ''}>Grade 2</option><option value="3" ${s.grade === 3 ? 'selected' : ''}>Grade 3</option></select>
        <label class="row small"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Active</label>
        <div class="row"><button class="btn small">Save</button><button type="button" class="btn small danger" data-del>Remove</button></div>
      </form>`).join('')}</div>` : '<p class="muted">No students yet.</p>'}`;

  $('#add').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const grade = Number(fd.get('grade'));
    const names = String(fd.get('names')).split(/\n|,/).map((n) => n.trim()).filter(Boolean);
    if (!names.length) return;
    const tooLong = names.find((n) => n.length > 40);
    if (tooLong) return toast(`"${tooLong.slice(0, 20)}…" is too long`, true);
    const { error } = await sb.from('students').insert(names.map((first_name) => ({ first_name, grade })));
    if (error) return fail(error);
    await loadStudents();
    toast(`Added ${names.length} student${names.length === 1 ? '' : 's'}`);
    renderStudents();
  });

  $$('.student-row').forEach((form) => {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const patch = {
        first_name: String(fd.get('first_name')).trim(),
        label: String(fd.get('label')).trim() || null,
        grade: Number(fd.get('grade')),
        active: fd.get('active') === 'on',
      };
      if (!patch.first_name) return toast('First name is required', true);
      const { error } = await sb.from('students').update(patch).eq('id', form.dataset.id);
      if (error) return fail(error);
      await loadStudents();
      toast('Saved');
      renderStudents();
    });
    $('[data-del]', form).addEventListener('click', async () => {
      const s = state.studentById.get(form.dataset.id);
      const n = state.artifacts.filter((a) => a.studentIds.includes(s.id)).length;
      const msg = n
        ? `Remove ${studentName(s)}? Their ${n} piece${n === 1 ? '' : 's'} of work will stay but no longer be linked to them. (To keep them but hide them, untick Active instead.)`
        : `Remove ${studentName(s)}?`;
      if (!confirm(msg)) return;
      const { error } = await sb.from('students').delete().eq('id', s.id);
      if (error) return fail(error);
      await Promise.all([loadStudents(), loadArtifacts()]);
      toast('Removed');
      renderStudents();
    });
  });
}

/* ============================================================ settings, export, purge */

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ---------- printable PDF for one student ---------- */

// jsPDF's built-in Helvetica only covers Windows-1252, so drop anything else (e.g. emoji).
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const pdfText = (s) => [...String(s ?? '')].filter((c) => {
  const n = c.codePointAt(0);
  return n === 10 || (n >= 32 && n < 127) || (n >= 160 && n < 256) || CP1252_EXTRA.includes(c);
}).join('').replace(/[ \t]{2,}/g, ' ');

async function pdfImage(path, maxPx = 1100) {
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error) throw error;
  const img = await loadImage(data);
  const scale = Math.min(1, maxPx / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { url: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height };
}

async function studentPdf(st, list, f, btn) {
  if (!list.length) return;
  if (btn) btn.disabled = true;
  try {
    toast('Building PDF…');
    const { jsPDF } = await import('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm');
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const M = 48;
    const BOTTOM = H - 54;
    const INK = [35, 48, 43];
    const MUTED = [107, 117, 112];
    const BRAND = [47, 93, 80];
    let y = M;

    const text = (str, x, yy, { size = 10, bold = false, color = INK, width } = {}) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(...color);
      const lines = width ? doc.splitTextToSize(pdfText(str), width) : [pdfText(str)];
      doc.text(lines, x, yy, { baseline: 'top' });
      return lines.length * size * 1.25;
    };
    const lineCount = (str, size, width, bold = false) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      return doc.splitTextToSize(pdfText(str), width).length;
    };
    const newPage = () => { doc.addPage(); y = M; };
    const ensure = (h) => { if (y + h > BOTTOM) newPage(); };

    // ---- header ----
    const name = studentName(st);
    y += text(name, M, y, { size: 24, bold: true, color: BRAND });
    y += 4;
    y += text(`Grade ${st.grade} · Student Work Portfolio`, M, y, { size: 12, color: MUTED });
    const filterBits = [];
    if (f.untagged) filterBits.push('Untagged work only');
    if (f.subject) filterBits.push(subjectName(f.subject));
    if (f.strand) {
      const s = state.strands.find((x) => x.subject_id === f.subject && x.grade === st.grade && x.letter === f.strand);
      filterBits.push(s ? `Strand ${s.letter}. ${s.title}` : `Strand ${f.strand}`);
    }
    if (f.code) filterBits.push(`Expectation ${f.code}`);
    if (f.from || f.to) filterBits.push(`${f.from ? fmtDate(f.from) : 'Start'} to ${f.to ? fmtDate(f.to) : 'today'}`);
    y += 6;
    y += text(`${list.length} piece${list.length === 1 ? '' : 's'} of work${filterBits.length ? ` · ${filterBits.join(' · ')}` : ''} · Printed ${fmtDate(today())}`, M, y, { size: 10, color: MUTED, width: W - 2 * M });
    y += 10;
    doc.setDrawColor(...BRAND);
    doc.setLineWidth(1.5);
    doc.line(M, y, W - M, y);
    y += 18;

    // ---- summary: curriculum covered ----
    const bySubject = new Map();
    for (const a of list) {
      for (const e of sortExpIds(a.expIds)) {
        const s = strandOf(e);
        const subj = s.subject_id;
        if (!bySubject.has(subj)) bySubject.set(subj, new Map());
        const strands = bySubject.get(subj);
        const key = `${s.letter}. ${s.title}${e.grade !== st.grade ? ` (Grade ${e.grade})` : ''}`;
        if (!strands.has(key)) strands.set(key, { pieces: new Set(), codes: new Set() });
        strands.get(key).pieces.add(a.id);
        strands.get(key).codes.add(e.code);
      }
    }
    if (bySubject.size) {
      y += text('Curriculum covered', M, y, { size: 13, bold: true });
      y += 6;
      const subjOrder = state.subjects.map((s) => s.id).filter((id) => bySubject.has(id));
      for (const subj of subjOrder) {
        ensure(30);
        y += text(subjectName(subj), M, y, { size: 10.5, bold: true, color: BRAND });
        for (const [label, v] of bySubject.get(subj)) {
          const line = `${label}: ${v.pieces.size} piece${v.pieces.size === 1 ? '' : 's'} (${[...v.codes].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).join(', ')})`;
          const h = lineCount(line, 9.5, W - 2 * M - 12) * 9.5 * 1.25;
          ensure(h);
          y += text(line, M + 12, y, { size: 9.5, width: W - 2 * M - 12 });
        }
        y += 6;
      }
      y += 8;
    }

    // ---- each piece of work, oldest first ----
    const items = [...list].sort((a, b) => a.taken_on.localeCompare(b.taken_on) || a.created_at.localeCompare(b.created_at));
    const IMG_W = 230;
    const IMG_MAX_H = 300;
    const GAP = 18;
    const TX = M + IMG_W + GAP;
    const TW = W - M - TX;
    let n = 0;
    for (const a of items) {
      n++;
      if (n % 3 === 0) toast(`Building PDF… ${n} of ${items.length}`);
      const img = await pdfImage(a.image_path);
      let iw = IMG_W;
      let ih = (img.h / img.w) * iw;
      if (ih > IMG_MAX_H) { ih = IMG_MAX_H; iw = (img.w / img.h) * ih; }

      // Lay out the text column first so we know how tall this block is.
      const others = a.studentIds.filter((id) => id !== st.id).map((id) => studentName(state.studentById.get(id))).filter((x) => x !== 'Unknown');
      const blocks = [];
      blocks.push({ str: fmtDate(a.taken_on), size: 12, bold: true });
      if (others.length) blocks.push({ str: `With ${others.join(', ')}`, size: 9.5, color: MUTED });
      if (a.note) blocks.push({ str: a.note, size: 10, gapBefore: 4 });
      const exps = sortExpIds(a.expIds);
      if (exps.length) {
        blocks.push({ str: 'Curriculum', size: 9, bold: true, color: MUTED, gapBefore: 8 });
        for (const e of exps) {
          const head = `${subjectName(subjectOf(e))} ${e.code}${e.grade !== st.grade ? ` (Grade ${e.grade})` : ''}${e.title ? ` · ${e.title}` : ''}`;
          blocks.push({ str: head, size: 9.5, bold: true, color: BRAND, gapBefore: 4 });
          blocks.push({ str: e.body, size: 9 });
        }
      } else {
        blocks.push({ str: 'No curriculum expectations tagged.', size: 9, color: MUTED, gapBefore: 8 });
      }
      for (const b of blocks) b.h = lineCount(b.str, b.size, TW, b.bold) * b.size * 1.25 + (b.gapBefore || 0);
      const textH = blocks.reduce((s, b) => s + b.h, 0);
      const blockH = Math.max(ih, textH);

      // Keep the block together when it fits on one page; otherwise start fresh and let text flow.
      if (y + Math.min(blockH, BOTTOM - M) > BOTTOM) newPage();
      const top = y;
      const topPage = doc.getNumberOfPages();
      doc.setDrawColor(227, 221, 210);
      doc.setLineWidth(0.75);
      doc.addImage(img.url, 'JPEG', M, top, iw, ih);
      doc.rect(M, top, iw, ih);
      let ty = top;
      for (const b of blocks) {
        ty += b.gapBefore || 0;
        if (ty + b.size * 1.25 > BOTTOM) { newPage(); ty = M; }
        doc.setFont('helvetica', b.bold ? 'bold' : 'normal');
        doc.setFontSize(b.size);
        doc.setTextColor(...(b.color || INK));
        for (const line of doc.splitTextToSize(pdfText(b.str), TW)) {
          if (ty + b.size * 1.25 > BOTTOM) { newPage(); ty = M; }
          doc.text(line, TX, ty, { baseline: 'top' });
          ty += b.size * 1.25;
        }
      }
      y = (doc.getNumberOfPages() === topPage ? Math.max(ty, top + ih) : ty) + 20;
      if (y < BOTTOM - 10) {
        doc.setDrawColor(235, 230, 221);
        doc.line(M, y - 10, W - M, y - 10);
      }
    }

    // ---- footer on every page ----
    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
      doc.setPage(p);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(...MUTED);
      doc.text(pdfText(`${name} · Grade ${st.grade}`), M, H - 30);
      doc.text(`Page ${p} of ${pages}`, W - M, H - 30, { align: 'right' });
    }

    const file = `${safeName(name).replace(/\s+/g, '-')}-portfolio-${today()}.pdf`;
    saveBlob(doc.output('blob'), file);
    toast('PDF ready');
  } catch (e) {
    fail(e);
  } finally {
    if (btn) btn.disabled = false;
  }
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, '').trim() || 'student';

async function exportZip(list, filename, { fullBackup = false } = {}) {
  if (!list.length) { toast('Nothing to download', true); return false; }
  try {
    toast('Preparing download…');
    const { default: JSZip } = await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');
    const zip = new JSZip();
    const rows = [['date', 'students', 'grade_expectations', 'note', 'file'].map(csvCell).join(',')];
    let i = 0;
    for (const a of list) {
      i++;
      if (i % 5 === 0) toast(`Downloading ${i} of ${list.length}…`);
      const { data, error } = await sb.storage.from(BUCKET).download(a.image_path);
      if (error) throw error;
      const students = a.studentIds.map((id) => state.studentById.get(id)).filter(Boolean);
      const base = `${a.taken_on}_${a.id.slice(0, 8)}.jpg`;
      const folders = students.length ? students.map((s) => `${safeName(studentName(s))} (Grade ${s.grade})`) : ['No student'];
      for (const folder of folders) zip.file(`${folder}/${base}`, data);
      const tags = sortExpIds(a.expIds).map((e) => `${subjectName(subjectOf(e))} G${e.grade} ${e.code}`).join('; ');
      rows.push([a.taken_on, students.map(studentName).join('; '), tags, a.note || '', `${folders[0]}/${base}`].map(csvCell).join(','));
    }
    zip.file('index.csv', rows.join('\n'));
    const blob = await zip.generateAsync({ type: 'blob' });
    saveBlob(blob, `${safeName(filename)}-${today()}.zip`);
    toast('Download ready');
    if (fullBackup) {
      try { await saveSettings({ last_backup_at: new Date().toISOString(), backup_snooze_until: null }); } catch (e) { console.error(e); }
    }
    return true;
  } catch (e) { fail(e); return false; }
}

function renderSettings() {
  app.innerHTML = `
    <h1>Settings</h1>
    <div class="card stack">
      <div class="row"><div><div class="muted small">Signed in as</div><strong>${esc(state.user.email)}</strong></div><span class="spacer"></span><button class="btn" id="logout">Sign out</button></div>
    </div>
    <h2>Back up</h2>
    <div class="card stack">
      <p style="margin:0">${state.artifacts.length} piece${state.artifacts.length === 1 ? '' : 's'} of work saved. Download everything as a zip, with a folder for each student and a spreadsheet (index.csv) of dates, tags and notes.</p>
      <p class="muted small" style="margin:0">${state.settings?.last_backup_at ? `Last backup: ${esc(new Date(state.settings.last_backup_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}` : 'No backup downloaded yet.'} You'll get a reminder on the Class page every ${BACKUP_EVERY_DAYS} days.</p>
      <div><button class="btn" id="export" ${state.artifacts.length ? '' : 'disabled'}>Download everything</button></div>
    </div>
    <h2>End of year</h2>
    <div class="card stack">
      <p style="margin:0">Permanently delete all photos and tags. Download a backup first if you want to keep anything.</p>
      <label class="row"><input type="checkbox" id="purge-students"> Also delete the class list</label>
      <label class="field" style="max-width:320px"><span>Type DELETE to confirm</span><input type="text" id="purge-confirm" autocomplete="off"></label>
      <div><button class="btn danger" id="purge">Delete all work</button></div>
    </div>
    <p class="muted small" style="margin-top:28px">Curriculum: The Ontario Curriculum, Grades 1–8 — Language (2023), Mathematics (2020), Science and Technology (2022), Social Studies (2023), Health and Physical Education (2019), The Arts (2009). © King's Printer for Ontario.</p>`;

  $('#logout').addEventListener('click', () => sb.auth.signOut());
  $('#export').addEventListener('click', () => exportZip(state.artifacts, 'student-work-portfolio', { fullBackup: true }).then((ok) => { if (ok) renderSettings(); }));
  $('#purge').addEventListener('click', async () => {
    if ($('#purge-confirm').value.trim() !== 'DELETE') return toast('Type DELETE to confirm', true);
    const alsoStudents = $('#purge-students').checked;
    if (!confirm(`Delete ${state.artifacts.length} pieces of work${alsoStudents ? ' and the class list' : ''}? This cannot be undone.`)) return;
    try {
      toast('Deleting…');
      await deleteArtifacts([...state.artifacts]);
      if (alsoStudents) {
        const { error } = await sb.from('students').delete().eq('owner', state.user.id);
        if (error) throw error;
        await loadStudents();
      }
      await loadArtifacts();
      toast('All work deleted');
      renderSettings();
    } catch (e) { fail(e); }
  });
}

/* ============================================================ boot */

window.addEventListener('hashchange', () => {
  const dlg = $('#detail');
  if (dlg.open) dlg.close();
  render();
});

// Clicking the dimmed backdrop closes the detail dialog.
$('#detail').addEventListener('click', (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });

let booted = false;
sb.auth.onAuthStateChange((event, session) => {
  const prev = state.user?.id;
  state.user = session?.user || null;
  if (!state.user) {
    state.loaded = false;
    state.artifacts = [];
    state.students = [];
    state.urlCache.clear();
  }
  if (!booted || prev !== state.user?.id) {
    booted = true;
    setTimeout(render, 0);
  }
});

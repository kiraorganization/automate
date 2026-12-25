'use strict';

/* KIRA Automate — offline-first task & file automation engine.
   Everything runs in the browser: no uploads, no server. */

const LS_KEY = 'kira-automate-v1';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = () => Math.random().toString(36).slice(2, 9);
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

const COND_FIELDS = { ext: 'الامتداد', name: 'الاسم', size: 'الحجم (KB)', age: 'العمر (أيام)', content: 'المحتوى' };
const COND_OPS = { is: 'يساوي', contains: 'يحتوي', startsWith: 'يبدأ بـ', gt: 'أكبر من', lt: 'أصغر من', regex: 'تعبير نمطي' };
const ACTION_TYPES = { rename: 'إعادة تسمية', move: 'نقل إلى مجلد', copy: 'نسخ إلى مجلد', tag: 'وسم', task: 'إنشاء مهمة', report: 'إضافة إلى تقرير', delete: 'حذف من النتائج' };

let state = { automations: [], tasks: [], log: [] };
let files = [];          // { id, file, name, size, type, lastModified, text }
let lastResults = [];    // { path, blob, tags }
let lastRunSummary = null;
let editingId = null;

/* ---------- storage ---------- */
function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      state.automations = Array.isArray(p.automations) ? p.automations : [];
      state.tasks = Array.isArray(p.tasks) ? p.tasks : [];
      state.log = Array.isArray(p.log) ? p.log : [];
    }
  } catch (e) { console.warn('storage read failed', e); }
  if (!state.automations.length) state.automations = seedAutomations();
}
function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      automations: state.automations,
      tasks: state.tasks,
      log: state.log.slice(0, 400)
    }));
  } catch (e) { console.warn('storage write failed', e); }
}

/* ---------- helpers ---------- */
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}
function fmtTime(ts) {
  const d = new Date(ts);
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function extOf(name) { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; }
function baseOf(name) { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(0, i) : name; }
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}
function cleanFolder(v) {
  return String(v || '').replace(/\\/g, '/').split('/').map(s => s.trim()).filter(Boolean).join('/');
}

/* ---------- seed + presets ---------- */
function seedAutomations() {
  return [{
    id: uid(), name: 'تنظيم الفواتير', enabled: true, match: 'any',
    conditions: [
      { field: 'ext', op: 'is', value: 'pdf' },
      { field: 'name', op: 'contains', value: 'فاتورة' }
    ],
    actions: [
      { type: 'rename', value: '{date}-{name}' },
      { type: 'move', value: 'فواتير' },
      { type: 'tag', value: 'invoice' }
    ],
    runs: 0, lastRun: null
  }];
}
const PRESETS = [
  {
    name: 'تنظيم الفواتير', match: 'any',
    conditions: [{ field: 'ext', op: 'is', value: 'pdf' }, { field: 'name', op: 'contains', value: 'فاتورة' }],
    actions: [{ type: 'rename', value: '{date}-{name}' }, { type: 'move', value: 'فواتير' }, { type: 'tag', value: 'invoice' }]
  },
  {
    name: 'أرشفة الصور', match: 'all',
    conditions: [{ field: 'ext', op: 'regex', value: '^(jpg|jpeg|png|webp)$' }],
    actions: [{ type: 'move', value: 'صور/{date}' }, { type: 'tag', value: 'media' }]
  },
  {
    name: 'مسح المسودات', match: 'all',
    conditions: [{ field: 'name', op: 'startsWith', value: 'مسودة' }],
    actions: [{ type: 'move', value: 'مسودات' }, { type: 'delete' }]
  },
  {
    name: 'تقرير الملفات الكبيرة', match: 'all',
    conditions: [{ field: 'size', op: 'gt', value: '500' }],
    actions: [{ type: 'report', value: 'الملفات-الكبيرة.csv' }, { type: 'task', value: 'مراجعة {name}', project: 'تنظيم الملفات' }]
  },
  {
    name: 'أرشفة نصوص المشروع', match: 'all',
    conditions: [{ field: 'ext', op: 'is', value: 'txt' }],
    actions: [{ type: 'rename', value: '{date}-{name}' }, { type: 'task', value: 'مراجعة {name}', project: 'محتوى' }]
  }
];

/* ---------- file import ---------- */
async function importFiles(fileList) {
  const arr = Array.from(fileList || []);
  if (!arr.length) return;
  for (const f of arr) {
    const rec = { id: uid(), file: f, name: f.name, size: f.size, type: f.type, lastModified: f.lastModified, text: null };
    const textish = /^text\//.test(f.type) || /\.(txt|md|csv|json|html|css|js|log|xml)$/i.test(f.name);
    if (textish && f.size < 1048576) {
      try { rec.text = await f.text(); } catch (e) { rec.text = null; }
    }
    files.push(rec);
  }
  renderFiles();
  renderStats();
  renderSuggestions();
  toast('تم استيراد ' + arr.length + ' ملف');
}

function renderFiles() {
  const list = $('#fileList');
  if (!files.length) {
    list.innerHTML = '<div class="empty">لا توجد ملفات بعد. استورد ملفاتك لتشغيل الأتمتة عليها.</div>';
  } else {
    list.innerHTML = files.map(f => `
      <div class="file-row">
        <span class="ext">${extOf(f.name) || '—'}</span>
        <span class="name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        <span class="meta"><span dir="ltr">${fmtSize(f.size)}</span> · ${new Date(f.lastModified).toLocaleDateString('ar-EG')}</span>
        <button class="x" data-remove="${f.id}" title="إزالة">✕</button>
      </div>`).join('');
  }
  const total = files.reduce((s, f) => s + f.size, 0);
  $('#filesSummary').innerHTML = files.length
    ? `<span>عدد الملفات: <b>${files.length}</b></span><span>الحجم الكلي: <b>${fmtSize(total)}</b></span><span>نصوص مقروءة: <b>${files.filter(f => f.text).length}</b></span>`
    : '';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- matching ---------- */
function condValue(f, field) {
  switch (field) {
    case 'ext': return extOf(f.name);
    case 'name': return f.name;
    case 'size': return f.size / 1024;
    case 'age': return (Date.now() - f.lastModified) / 86400000;
    case 'content': return f.text || '';
    default: return '';
  }
}
function testCond(f, c) {
  const raw = condValue(f, c.field);
  const v = String(c.value == null ? '' : c.value).trim();
  switch (c.op) {
    case 'is': return String(raw).toLowerCase() === v.toLowerCase();
    case 'contains': return String(raw).toLowerCase().includes(v.toLowerCase());
    case 'startsWith': return String(raw).toLowerCase().startsWith(v.toLowerCase());
    case 'gt': return Number(raw) > Number(v);
    case 'lt': return Number(raw) < Number(v);
    case 'regex': try { return new RegExp(v, 'i').test(String(raw)); } catch (e) { return false; }
    default: return false;
  }
}
function matchesFile(f, a) {
  const conds = a.conditions || [];
  if (!conds.length) return true;
  return a.match === 'any' ? conds.some(c => testCond(f, c)) : conds.every(c => testCond(f, c));
}

/* ---------- engine ---------- */
function workItem(f, idx) {
  return { file: f, name: f.name, base: baseOf(f.name), ext: extOf(f.name), folder: '', tags: [], deleted: false, idx, copies: [] };
}
function renderPattern(p, item, project) {
  return String(p || '')
    .replace(/\{name\}/g, item.base)
    .replace(/\{ext\}/g, item.ext)
    .replace(/\{date\}/g, today())
    .replace(/\{n\}/g, pad(item.idx + 1))
    .replace(/\{project\}/g, project || 'عام');
}
function setName(item, nm) {
  nm = nm.trim();
  if (!nm) throw new Error('اسم فارغ بعد القالب');
  if (!/\.[A-Za-z0-9]{1,6}$/.test(nm) && item.ext) nm = nm + '.' + item.ext;
  item.name = nm;
  item.base = baseOf(nm);
  item.ext = extOf(nm);
}

function doAction(act, item, auto, ctx) {
  switch (act.type) {
    case 'rename': {
      const before = item.name;
      setName(item, renderPattern(act.value || '{name}', item, act.project));
      return before === item.name ? null : 'إلى: ' + item.name;
    }
    case 'move': {
      const folder = cleanFolder(renderPattern(act.value || 'أرشيف', item, act.project));
      if (!folder) return null;
      item.folder = folder;
      return 'المجلد: ' + folder;
    }
    case 'copy': {
      const folder = cleanFolder(renderPattern(act.value || 'نسخ', item, act.project));
      if (!folder) return null;
      item.copies.push({ name: item.name, folder });
      return 'نسخة إلى: ' + folder;
    }
    case 'tag': {
      const tag = renderPattern(act.value || 'موسوم', item, act.project).trim();
      if (!tag) return null;
      if (!item.tags.includes(tag)) item.tags.push(tag);
      return 'وسم: ' + tag;
    }
    case 'task': {
      const title = renderPattern(act.value || 'مراجعة {name}', item, act.project).trim();
      state.tasks.unshift({
        id: uid(), title, project: (act.project || 'عام').trim() || 'عام',
        repeat: act.repeat || 'none', done: false, created: Date.now(), source: auto.name
      });
      renderTasks();
      return 'مهمة: ' + title;
    }
    case 'report': {
      const name = renderPattern(act.value || 'تقرير.csv', item, act.project);
      if (!ctx.csv) { ctx.csv = { name, rows: [['الملف', 'الحجم (KB)', 'الامتداد', 'المجلد', 'الوسوم', 'الوقت']] }; }
      ctx.csv.rows.push([item.name, (item.file.size / 1024).toFixed(1), item.ext, item.folder || '-', item.tags.join('|') || '-', new Date().toISOString()]);
      return 'صف في ' + ctx.csv.name;
    }
    case 'delete': {
      item.deleted = true;
      return 'مستبعد من النتائج';
    }
    default:
      return null;
  }
}

async function runAutomation(auto) {
  if (!files.length) { toast('استورد ملفات أولًا'); return null; }
  const t0 = performance.now();
  const ctx = { csv: null };
  const rows = [];
  let ok = 0, skip = 0, fail = 0;
  const matched = files.filter(f => matchesFile(f, auto));

  if (!matched.length) {
    rows.push({ ts: Date.now(), auto: auto.name, target: '—', step: 'مطابقة', status: 'skip', detail: 'لا يوجد ملف يحقق الشروط (' + files.length + ' ملف)' });
    skip++;
  }

  const entries = [];
  matched.forEach((f, i) => {
    const item = workItem(f, i);
    let touched = false;
    (auto.actions || []).forEach(act => {
      try {
        const detail = doAction(act, item, auto, ctx);
        if (detail === null) {
          rows.push({ ts: Date.now(), auto: auto.name, target: f.name, step: ACTION_TYPES[act.type], status: 'skip', detail: 'لا تغيير' });
          skip++;
        } else {
          rows.push({ ts: Date.now(), auto: auto.name, target: f.name, step: ACTION_TYPES[act.type], status: 'ok', detail });
          ok++; touched = true;
        }
      } catch (err) {
        rows.push({ ts: Date.now(), auto: auto.name, target: f.name, step: ACTION_TYPES[act.type], status: 'fail', detail: String(err && err.message ? err.message : err) });
        fail++;
      }
    });
    if (!item.deleted) {
      entries.push({ path: (item.folder ? item.folder + '/' : '') + item.name, blob: f.file, tags: item.tags, from: f.name });
      item.copies.forEach(c => entries.push({ path: (c.folder ? c.folder + '/' : '') + c.name, blob: f.file, tags: item.tags, from: f.name }));
    }
    if (!touched && item.deleted) {
      rows.push({ ts: Date.now(), auto: auto.name, target: f.name, step: 'إخراج', status: 'skip', detail: 'مستبعد' });
    }
  });

  if (ctx.csv) {
    const csv = '\uFEFF' + ctx.csv.rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    entries.push({ path: ctx.csv.name, blob: new Blob([csv], { type: 'text/csv;charset=utf-8' }), tags: ['report'], from: 'تقرير' });
    rows.push({ ts: Date.now(), auto: auto.name, target: ctx.csv.name, step: 'تقرير', status: 'ok', detail: (ctx.csv.rows.length - 1) + ' صف' });
    ok++;
  }

  auto.runs = (auto.runs || 0) + 1;
  auto.lastRun = Date.now();
  state.log = rows.concat(state.log).slice(0, 400);
  save();

  const ms = Math.round(performance.now() - t0);
  lastResults = entries;
  lastRunSummary = { ok, files: matched.length, entries: entries.length, ms };
  $('#qZip').disabled = !entries.length;
  renderStats(); renderAutomations(); renderLog(); renderDashLog(); renderTasks(); renderResults(); renderSuggestions();
  return { ok, skip, fail, files: matched.length, ms, entries: entries.length };
}

async function runAll() {
  const autos = state.automations.filter(a => a.enabled !== false);
  if (!autos.length) { toast('لا توجد أتمتة مفعّلة'); return; }
  if (!files.length) { toast('استورد ملفات أولًا'); return; }
  let total = { ok: 0, files: 0, ms: 0 };
  for (const a of autos) {
    const r = await runAutomation(a);
    if (r) { total.ok += r.ok; total.files += r.files; total.ms += r.ms; }
  }
  toast(`تم تشغيل ${autos.length} أتمتة · ${total.ok} عملية · ${total.files} ملف · ${total.ms}ms`);
}

/* ---------- zip (store, no deps) ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function buildZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  entries.forEach(e => {
    const nameBytes = enc.encode(e.path);
    const data = e.data;
    const crc = crc32(data);
    const lh = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true);
    dv.setUint16(8, 0, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, 0x21, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    parts.push(lh, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += lh.length + data.length;
  });
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Blob(parts.concat(central, [end]), { type: 'application/zip' });
}

async function downloadZip() {
  if (!lastResults.length) { toast('لا توجد نتائج — شغّل أتمتة أولًا'); return; }
  const seen = new Set();
  const entries = [];
  for (const r of lastResults) {
    let path = r.path;
    let k = 2;
    while (seen.has(path)) {
      const dot = r.path.lastIndexOf('.');
      path = dot > 0 ? r.path.slice(0, dot) + '-' + k + r.path.slice(dot) : r.path + '-' + k;
      k++;
    }
    seen.add(path);
    const buf = new Uint8Array(await r.blob.arrayBuffer());
    entries.push({ path, data: buf });
  }
  const blob = buildZip(entries);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'kira-automate-' + today() + '.zip';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast('تم تجهيز ' + entries.length + ' ملف في ZIP (' + fmtSize(blob.size) + ')');
}

/* ---------- rendering ---------- */
function renderStats() {
  $('#stFiles').textContent = files.length;
  $('#stAutos').textContent = state.automations.filter(a => a.enabled !== false).length;
  $('#stOps').textContent = state.log.filter(r => r.status === 'ok').length;
  $('#stTasks').textContent = state.tasks.filter(t => !t.done).length;
}
function condText(c) {
  return (COND_FIELDS[c.field] || c.field) + ' ' + (COND_OPS[c.op] || c.op) + ' ' + (c.value || '…');
}
function condTextHtml(c) {
  return escapeHtml((COND_FIELDS[c.field] || c.field) + ' ' + (COND_OPS[c.op] || c.op)) +
    ' <span dir="auto" style="unicode-bidi:isolate">' + escapeHtml(c.value || '…') + '</span>';
}
function actText(a) {
  const t = ACTION_TYPES[a.type] || a.type;
  return t + (a.value ? ': ' + a.value : '') + (a.project ? ' (' + a.project + ')' : '');
}
function actTextHtml(a) {
  const t = escapeHtml(ACTION_TYPES[a.type] || a.type);
  const val = a.value ? ': <span dir="auto" style="unicode-bidi:isolate">' + escapeHtml(a.value) + '</span>' : '';
  const proj = a.project ? ' <span class="hint">(' + escapeHtml(a.project) + ')</span>' : '';
  return t + val + proj;
}
function renderAutomations() {
  const box = $('#autoList');
  if (!state.automations.length) {
    box.innerHTML = '<div class="empty">لا توجد أتمتة بعد. ابدأ من قالب أو أنشئ واحدة.</div>';
    return;
  }
  box.innerHTML = state.automations.map(a => `
    <div class="auto ${a.enabled === false ? 'off' : ''}">
      <div class="auto-head">
        <h4>${escapeHtml(a.name)}</h4>
        <span class="chip">${a.match === 'any' ? 'أي شرط' : 'كل الشروط'}</span>
      </div>
      <div class="chain">
        ${(a.conditions || []).map(c => `<div class="step"><span class="tag when">شرط</span><span>${condTextHtml(c)}</span></div>`).join('') || '<div class="step"><span class="tag when">شرط</span><span>كل الملفات</span></div>'}
        ${(a.actions || []).map(x => `<div class="step"><span class="tag then">إجراء</span><span>${actTextHtml(x)}</span></div>`).join('')}
      </div>
      <div class="auto-foot">
        <button class="btn primary small" data-run="${a.id}">▶ تشغيل</button>
        <button class="btn small" data-edit="${a.id}">تعديل</button>
        <button class="btn small ghost" data-toggle="${a.id}">${a.enabled === false ? 'تفعيل' : 'إيقاف'}</button>
        <span class="runs">${a.runs || 0} تشغيل${a.lastRun ? ' · آخرها ' + fmtTime(a.lastRun) : ''}</span>
      </div>
    </div>`).join('');
}
function renderTasks() {
  const box = $('#taskList');
  const list = state.tasks;
  if (!list.length) { box.innerHTML = '<div class="empty">لا مهام بعد.</div>'; }
  else {
    box.innerHTML = list.map(t => `
      <div class="task ${t.done ? 'done' : ''}">
        <input class="cb" type="checkbox" data-task="${t.id}" ${t.done ? 'checked' : ''}>
        <div class="t"><b>${escapeHtml(t.title)}</b><span>${escapeHtml(t.project || 'عام')}${t.repeat && t.repeat !== 'none' ? ' · تكرار ' + ({ daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري' }[t.repeat] || t.repeat) : ''}${t.source ? ' · من ' + escapeHtml(t.source) : ''}</span></div>
        <button class="x" data-del-task="${t.id}" title="حذف">✕</button>
      </div>`).join('');
  }
  const open = list.filter(t => !t.done).length;
  $('#tasksSummary').innerHTML = `<span>مفتوحة: <b>${open}</b></span><span>مكتملة: <b>${list.length - open}</b></span>`;
}
function renderLog() {
  const body = $('#logBody');
  if (!state.log.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">السجل فارغ. شغّل أتمتة لتظهر الخطوات هنا.</td></tr>';
  } else {
    body.innerHTML = state.log.slice(0, 200).map(r => `
      <tr>
        <td>${fmtTime(r.ts)}</td>
        <td>${escapeHtml(r.auto)}</td>
        <td>${escapeHtml(r.target)}</td>
        <td>${escapeHtml(r.step)}</td>
        <td><span class="status ${r.status}">${r.status === 'ok' ? 'ناجح' : r.status === 'skip' ? 'متخطى' : 'فاشل'}</span></td>
        <td>${escapeHtml(r.detail || '')}</td>
      </tr>`).join('');
  }
  const ok = state.log.filter(r => r.status === 'ok').length;
  const skip = state.log.filter(r => r.status === 'skip').length;
  const fail = state.log.filter(r => r.status === 'fail').length;
  $('#logSummary').innerHTML = `<span>إجمالي الصفوف: <b>${state.log.length}</b></span><span>ناجح: <b>${ok}</b></span><span>متخطى: <b>${skip}</b></span><span>فاشل: <b>${fail}</b></span>`;
}
function renderDashLog() {
  const box = $('#dashLog');
  if (!state.log.length) { box.innerHTML = '<div class="empty">لا عمليات بعد.</div>'; return; }
  box.innerHTML = state.log.slice(0, 6).map(r => `
    <div class="file-row">
      <span class="status ${r.status}">${r.status === 'ok' ? 'ناجح' : r.status === 'skip' ? 'متخطى' : 'فاشل'}</span>
      <span class="name">${escapeHtml(r.step)} — ${escapeHtml(r.target)}</span>
      <span class="meta">${fmtTime(r.ts)}</span>
    </div>`).join('');
}
function renderPresets() {
  $('#presetRow').innerHTML = PRESETS.map((p, i) => `<button class="preset" data-preset="${i}">${escapeHtml(p.name)}</button>`).join('');
}

/* ---------- builder ---------- */
function condRow(c) {
  const el = document.createElement('div');
  el.className = 'cond';
  el.innerHTML = `
    <select class="field c-field">${Object.keys(COND_FIELDS).map(k => `<option value="${k}" ${c.field === k ? 'selected' : ''}>${COND_FIELDS[k]}</option>`).join('')}</select>
    <select class="field c-op">${Object.keys(COND_OPS).map(k => `<option value="${k}" ${c.op === k ? 'selected' : ''}>${COND_OPS[k]}</option>`).join('')}</select>
    <input class="field c-val" dir="auto" value="${escapeHtml(c.value || '')}" placeholder="القيمة">
    <button class="x" data-del-cond title="حذف الشرط">✕</button>`;
  el.querySelector('[data-del-cond]').onclick = () => el.remove();
  return el;
}
function actRow(a) {
  const el = document.createElement('div');
  el.className = 'act';
  el.innerHTML = `
    <select class="field a-type">${Object.keys(ACTION_TYPES).map(k => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${ACTION_TYPES[k]}</option>`).join('')}</select>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <input class="field a-val" dir="auto" value="${escapeHtml(a.value || '')}" placeholder="القيمة أو القالب" style="flex:1;min-width:120px">
      <input class="field a-proj" dir="auto" value="${escapeHtml(a.project || '')}" placeholder="المشروع (للمهمة)" style="max-width:170px" ${a.type === 'task' ? '' : 'hidden'}>
    </div>
    <button class="x" data-del-act title="حذف الإجراء">✕</button>`;
  el.querySelector('[data-del-act]').onclick = () => el.remove();
  const typeSel = el.querySelector('.a-type');
  const proj = el.querySelector('.a-proj');
  const val = el.querySelector('.a-val');
  typeSel.onchange = () => {
    proj.hidden = typeSel.value !== 'task';
    const hints = {
      rename: '{date}-{name}', move: 'أرشيف/{date}', copy: 'نسخ', tag: 'وسم', task: 'مراجعة {name}', report: 'تقرير.csv', delete: ''
    };
    if (!val.value) val.placeholder = hints[typeSel.value] || 'القيمة';
  };
  return el;
}
function openBuilder(id, preset) {
  editingId = id || null;
  $('#dlgTitle').textContent = id ? 'تعديل الأتمتة' : 'أتمتة جديدة';
  $('#btnDeleteAuto').style.display = id ? 'inline-flex' : 'none';
  const a = id ? state.automations.find(x => x.id === id) : (preset || { name: '', match: 'all', conditions: [{ field: 'ext', op: 'is', value: '' }], actions: [{ type: 'move', value: '' }] });
  $('#autoName').value = a.name || '';
  $('#autoMatch').value = a.match || 'all';
  const cl = $('#condList'); cl.innerHTML = '';
  (a.conditions || []).forEach(c => cl.appendChild(condRow(c)));
  const al = $('#actList'); al.innerHTML = '';
  (a.actions || []).forEach(x => al.appendChild(actRow(x)));
  $('#builder').showModal();
}
function saveBuilder() {
  const name = $('#autoName').value.trim();
  if (!name) { toast('اكتب اسم الأتمتة'); return; }
  const conditions = $$('.cond').map(el => ({
    field: el.querySelector('.c-field').value,
    op: el.querySelector('.c-op').value,
    value: el.querySelector('.c-val').value.trim()
  }));
  const actions = $$('.act').map(el => {
    const type = el.querySelector('.a-type').value;
    const o = { type, value: el.querySelector('.a-val').value.trim() };
    const proj = el.querySelector('.a-proj').value.trim();
    if (type === 'task' && proj) o.project = proj;
    return o;
  }).filter(x => x.value !== '' || x.type === 'delete');
  if (!actions.length) { toast('أضف إجراء واحد على الأقل'); return; }
  if (editingId) {
    const a = state.automations.find(x => x.id === editingId);
    Object.assign(a, { name, match: $('#autoMatch').value, conditions, actions });
  } else {
    state.automations.push({ id: uid(), name, enabled: true, match: $('#autoMatch').value, conditions, actions, runs: 0, lastRun: null });
  }
  save(); renderAutomations(); renderStats();
  $('#builder').close();
  toast('تم حفظ الأتمتة');
}

/* ---------- log export ---------- */
function exportLogCsv() {
  if (!state.log.length) { toast('السجل فارغ'); return; }
  const rows = [['الوقت', 'الأتمتة', 'الهدف', 'الخطوة', 'النتيجة', 'التفاصيل']].concat(
    state.log.map(r => [new Date(r.ts).toISOString(), r.auto, r.target, r.step, r.status, r.detail || ''])
  );
  const csv = '\uFEFF' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'kira-automate-log-' + today() + '.csv';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
}


/* ---------- results + suggestions ---------- */
function renderResults() {
  const box = $('#resultList');
  const btn = $('#btnZip2');
  if (!lastResults.length) {
    box.innerHTML = '<div class="empty">لم يُشغَّل شيء بعد. شغّل أتمتة لعرض الملفات الناتجة.</div>';
    if (btn) btn.disabled = true;
    return;
  }
  if (btn) btn.disabled = false;
  const head = lastRunSummary
    ? `<div class="hint" style="margin-bottom:6px">${lastRunSummary.ok} عملية · ${lastRunSummary.files} ملف · ${lastRunSummary.entries} ملف ناتج · ${lastRunSummary.ms}ms</div>`
    : '';
  box.innerHTML = head + lastResults.slice(0, 40).map(r => `
    <div class="file-row">
      <span class="ext">${extOf(r.path) || '—'}</span>
      <span class="name" title="${escapeHtml(r.path)}">${escapeHtml(r.path)}</span>
      <span class="meta"><span dir="ltr">${fmtSize(r.blob.size)}</span>${r.tags && r.tags.length ? ' · ' + escapeHtml(r.tags.join('، ')) : ''}</span>
    </div>`).join('') + (lastResults.length > 40 ? `<div class="hint">+${lastResults.length - 40} ملف آخر</div>` : '');
}

function suggestions() {
  const out = [];
  if (!files.length) return out;
  const byExt = {};
  files.forEach(f => { const e = extOf(f.name) || 'txt'; byExt[e] = (byExt[e] || 0) + 1; });
  const invoices = files.filter(f => /فاتورة|invoice|receipt/i.test(f.name));
  if (invoices.length) out.push({
    title: `تنظيم ${invoices.length} فاتورة في مجلد مؤرخ`,
    why: 'أسماء تحتوي «فاتورة»',
    auto: { name: 'تنظيم الفواتير', match: 'any', conditions: [{ field: 'name', op: 'contains', value: 'فاتورة' }], actions: [{ type: 'rename', value: '{date}-{name}' }, { type: 'move', value: 'فواتير/{date}' }, { type: 'tag', value: 'invoice' }] }
  });
  const drafts = files.filter(f => /مسودة|draft|temp/i.test(f.name));
  if (drafts.length) out.push({
    title: `عزل ${drafts.length} مسودة في مجلد منفصل`,
    why: 'أسماء تبدأ بـ «مسودة»',
    auto: { name: 'عزل المسودات', match: 'all', conditions: [{ field: 'name', op: 'startsWith', value: 'مسودة' }], actions: [{ type: 'move', value: 'مسودات' }, { type: 'tag', value: 'draft' }] }
  });
  const imgs = files.filter(f => /^(jpg|jpeg|png|webp|gif)$/i.test(extOf(f.name)));
  if (imgs.length) out.push({
    title: `أرشفة ${imgs.length} صورة بتاريخ اليوم`,
    why: 'ملفات صور',
    auto: { name: 'أرشفة الصور', match: 'all', conditions: [{ field: 'ext', op: 'regex', value: '^(jpg|jpeg|png|webp|gif)$' }], actions: [{ type: 'move', value: 'صور/{date}' }, { type: 'tag', value: 'media' }] }
  });
  const big = files.filter(f => f.size > 500 * 1024);
  if (big.length) out.push({
    title: `تقرير بـ ${big.length} ملف أكبر من 500KB`,
    why: 'حجم الملف',
    auto: { name: 'تقرير الملفات الكبيرة', match: 'all', conditions: [{ field: 'size', op: 'gt', value: '500' }], actions: [{ type: 'report', value: 'الملفات-الكبيرة.csv' }, { type: 'task', value: 'مراجعة {name}', project: 'تنظيم الملفات' }] }
  });
  if (!out.length) {
    const top = Object.entries(byExt).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 2) out.push({
      title: `تجميع ${top[1]} ملف ${top[0]} في مجلد واحد`,
      why: 'أكثر امتداد متكرر',
      auto: { name: 'تجميع ' + top[0], match: 'all', conditions: [{ field: 'ext', op: 'is', value: top[0] }], actions: [{ type: 'move', value: top[0] }, { type: 'tag', value: top[0] }] }
    });
  }
  return out.slice(0, 3);
}

function renderSuggestions() {
  const box = $('#suggestList');
  const list = suggestions();
  if (!list.length) { box.innerHTML = '<div class="empty">استورد ملفات ليظهر لك اقتراح.</div>'; return; }
  box.innerHTML = list.map((s, i) => `
    <div class="file-row" style="align-items:flex-start">
      <div class="name" style="white-space:normal">
        <b style="font-weight:500">${escapeHtml(s.title)}</b>
        <div class="hint">${escapeHtml(s.why)}</div>
      </div>
      <button class="btn small primary" data-suggest="${i}">إضافة</button>
    </div>`).join('');
  box.onclick = (e) => {
    const i = e.target.dataset && e.target.dataset.suggest;
    if (i === undefined) return;
    const s = list[Number(i)];
    state.automations.push(Object.assign({ id: uid(), enabled: true, runs: 0, lastRun: null }, JSON.parse(JSON.stringify(s.auto))));
    save(); renderAutomations(); renderStats();
    toast('أُضيفت: ' + s.auto.name);
  };
}

/* ---------- views ---------- */
const TITLES = {
  dashboard: ['لوحة التحكم', 'ابنِ سلسلة خطوات: شرط ← إجراء، وشغّلها على ملفاتك ومهامك.'],
  files: ['الملفات', 'استورد ملفاتك، وكل شيء يُعالَج داخل المتصفح.'],
  automations: ['الأتمتة', 'كل أتمتة = شروط + إجراءات مرتبة.'],
  tasks: ['المهام', 'مهام المشاريع والتكرار.'],
  log: ['سجل التنفيذ', 'كل خطوة نُفِّذت، بالوقت والنتيجة.']
};
function switchView(v) {
  $$('.view').forEach(s => s.classList.add('hidden'));
  $('#view-' + v).classList.remove('hidden');
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $('#pageTitle').textContent = TITLES[v][0];
  $('#pageSub').textContent = TITLES[v][1];
  window.scrollTo({ top: 0 });
}

/* ---------- wiring ---------- */
function init() {
  load();
  renderPresets(); renderFiles(); renderAutomations(); renderTasks(); renderLog(); renderDashLog(); renderStats(); renderResults(); renderSuggestions();

  $$('.nav-item').forEach(b => b.onclick = () => switchView(b.dataset.view));
  $('#btnNewAuto').onclick = () => openBuilder(null);
  $('#btnRunAll').onclick = runAll;
  $('#qFiles').onclick = () => { switchView('files'); $('#fileInput').click(); };
  $('#qTask').onclick = () => switchView('tasks');
  $('#qPreset').onclick = () => switchView('automations');
  $('#qZip').onclick = downloadZip;
  $('#btnZip2').onclick = downloadZip;

  $('#btnPick').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { importFiles(e.target.files); e.target.value = ''; };
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files) importFiles(e.dataTransfer.files); });

  $('#fileList').addEventListener('click', e => {
    const id = e.target.dataset && e.target.dataset.remove;
    if (!id) return;
    files = files.filter(f => f.id !== id);
    renderFiles(); renderStats();
  });

  $('#autoList').addEventListener('click', async e => {
    const t = e.target;
    if (t.dataset.run) {
      const a = state.automations.find(x => x.id === t.dataset.run);
      t.disabled = true; t.textContent = '…';
      const r = await runAutomation(a);
      if (r) toast(`تم · ${r.ok} عملية على ${r.files} ملف في ${r.ms}ms`);
      else t.disabled = false, t.textContent = '▶ تشغيل';
    } else if (t.dataset.edit) {
      openBuilder(t.dataset.edit);
    } else if (t.dataset.toggle) {
      const a = state.automations.find(x => x.id === t.dataset.toggle);
      a.enabled = a.enabled === false;
      save(); renderAutomations(); renderStats();
    }
  });

  $('#presetRow').addEventListener('click', e => {
    const i = e.target.dataset && e.target.dataset.preset;
    if (i === undefined) return;
    openBuilder(null, JSON.parse(JSON.stringify(PRESETS[Number(i)])));
  });

  $('#btnAddCond').onclick = () => $('#condList').appendChild(condRow({ field: 'ext', op: 'is', value: '' }));
  $('#btnAddAct').onclick = () => $('#actList').appendChild(actRow({ type: 'move', value: '' }));
  $('#btnSaveAuto').onclick = saveBuilder;
  $('#btnCancelAuto').onclick = () => $('#builder').close();
  $('#dlgClose').onclick = () => $('#builder').close();
  $('#btnDeleteAuto').onclick = () => {
    if (!editingId) return;
    state.automations = state.automations.filter(a => a.id !== editingId);
    save(); renderAutomations(); renderStats();
    $('#builder').close();
    toast('تم حذف الأتمتة');
  };

  $('#btnAddTask').onclick = addTaskFromForm;
  $('#taskTitle').addEventListener('keydown', e => { if (e.key === 'Enter') addTaskFromForm(); });
  $('#taskList').addEventListener('click', e => {
    const del = e.target.dataset && e.target.dataset.delTask;
    if (del) { state.tasks = state.tasks.filter(t => t.id !== del); save(); renderTasks(); renderStats(); }
  });
  $('#taskList').addEventListener('change', e => {
    const id = e.target.dataset && e.target.dataset.task;
    if (!id) return;
    const t = state.tasks.find(x => x.id === id);
    if (!t) return;
    t.done = e.target.checked;
    if (t.done && t.repeat && t.repeat !== 'none') {
      state.tasks.unshift({ id: uid(), title: t.title, project: t.project, repeat: t.repeat, done: false, created: Date.now(), source: t.source });
      toast('تم إنشاء التكرار القادم');
    }
    save(); renderTasks(); renderStats();
  });

  $('#btnExportLog').onclick = exportLogCsv;
  $('#btnClearLog').onclick = () => { state.log = []; save(); renderLog(); renderDashLog(); renderStats(); toast('تم تفريغ السجل'); };
}

function addTaskFromForm() {
  const title = $('#taskTitle').value.trim();
  if (!title) { toast('اكتب اسم المهمة'); return; }
  state.tasks.unshift({
    id: uid(), title, project: $('#taskProject').value.trim() || 'عام',
    repeat: $('#taskRepeat').value, done: false, created: Date.now()
  });
  $('#taskTitle').value = ''; $('#taskProject').value = ''; $('#taskRepeat').value = 'none';
  save(); renderTasks(); renderStats();
  toast('تمت إضافة المهمة');
}

document.addEventListener('DOMContentLoaded', init);

/* expose a tiny test hook so the build can be verified from the console */
window.KIRA = {
  run: (name) => runAutomation(state.automations.find(a => a.name === name)),
  runAll,
  get results() { return lastResults.map(r => ({ path: r.path, size: r.blob.size })); },
  get state() { return state; },
  get files() { return files.map(f => ({ name: f.name, size: f.size, ext: extOf(f.name) })); },
  zipSize: async () => {
    const entries = [];
    for (const r of lastResults) entries.push({ path: r.path, data: new Uint8Array(await r.blob.arrayBuffer()) });
    return buildZip(entries).size;
  }
};

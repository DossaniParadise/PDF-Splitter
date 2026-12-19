import * as pdfjsLib from '/vendor/pdf.min.mjs';
import { PDFDocument } from '/vendor/pdf-lib.esm.min.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
const JSZip = window.JSZip;

// ---------- Settings ----------
const CONCURRENCY = 4;        // pages read at the same time
const RENDER_LONG_EDGE = 1600; // px sent to the name reader
const THUMB_WIDTH = 120;
const MAX_ATTEMPTS = 3;

// ---------- State ----------
const files = [];  // { id, name, bytes, pageCount, error, el }
const pages = [];  // { id, file, index, name, confidence, status, edited, preview, el }
let nextId = 1;
let building = false;

// ---------- Elements ----------
const $ = (id) => document.getElementById(id);
const drop = $('drop'), picker = $('picker'), workspace = $('workspace'), groups = $('groups');
const phase = $('phase'), count = $('count'), progress = $('progress'), fill = $('progress-fill');
const downloadBtn = $('download'), clearBtn = $('clear');
const viewer = $('viewer'), viewerImg = $('viewer-img'), viewerTitle = $('viewer-title');

// ---------- Drop / pick ----------
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => {
  e.preventDefault();
  drop.classList.add('over');
}));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => {
  e.preventDefault();
  if (t === 'drop' || e.relatedTarget === null) drop.classList.remove('over');
}));
document.addEventListener('drop', (e) => addFiles([...(e.dataTransfer?.files || [])]));
drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); }
});
picker.addEventListener('change', () => { addFiles([...picker.files]); picker.value = ''; });

async function addFiles(list) {
  const pdfs = list.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (list.length && !pdfs.length) return toast('Only PDF files can be split.', true);
  if (list.length > pdfs.length) toast(`Skipped ${list.length - pdfs.length} file(s) that aren't PDFs.`);
  if (!pdfs.length) return;

  workspace.hidden = false;
  drop.classList.add('compact');
  drop.querySelector('.drop-title').textContent = 'Add more PDFs';

  for (const f of pdfs) {
    const file = { id: nextId++, name: f.name, bytes: null, pageCount: 0, error: null };
    files.push(file);
    renderGroup(file);
    try {
      file.bytes = new Uint8Array(await f.arrayBuffer());
      await loadFile(file);
    } catch (err) {
      console.error(err);
      file.error = 'This file could not be opened. It may be damaged or password protected.';
      renderGroup(file);
    }
    updateProgress();
  }
}

// ---------- Reading pages ----------
async function loadFile(file) {
  const task = pdfjsLib.getDocument({ data: file.bytes.slice() });
  const doc = await task.promise;
  file.pageCount = doc.numPages;
  const filePages = [];
  for (let i = 0; i < doc.numPages; i++) {
    const p = { id: nextId++, file, index: i, name: '', confidence: null, status: 'queued', edited: false, preview: null };
    pages.push(p);
    filePages.push(p);
  }
  renderGroup(file);
  updateProgress();

  let open = filePages.length;
  for (const p of filePages) {
    enqueue(async () => {
      await readPage(doc, p);
      if (--open === 0) task.destroy();
    });
  }
}

async function readPage(doc, p) {
  p.status = 'reading';
  renderRow(p);
  try {
    if (!p.preview) {
      const page = await doc.getPage(p.index + 1);
      const base = page.getViewport({ scale: 1 });
      const scale = RENDER_LONG_EDGE / Math.max(base.width, base.height);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      page.cleanup();

      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
      p.preview = URL.createObjectURL(blob);
      p.imageData = await blobToDataUrl(blob);
      p.thumb = makeThumb(canvas);
      canvas.width = canvas.height = 0;
      renderRow(p);
    }

    let lastErr;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch('/api/read-name', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ image: p.imageData }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
        if (!p.edited) p.name = data.name || '';
        p.confidence = data.confidence;
        p.status = 'done';
        p.imageData = null; // no longer needed
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < MAX_ATTEMPTS) await sleep(800 * attempt);
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    console.error(`Page ${p.index + 1} of ${p.file.name}:`, err);
    p.status = 'error';
  }
  renderRow(p);
  updateProgress();
}

// Simple concurrency limiter
const queue = [];
let running = 0;
function enqueue(task) { queue.push(task); pump(); }
function pump() {
  while (running < CONCURRENCY && queue.length) {
    const task = queue.shift();
    running++;
    task().finally(() => { running--; pump(); });
  }
}

// ---------- Rendering ----------
function renderGroup(file) {
  if (!file.el) {
    file.el = document.createElement('div');
    file.el.className = 'group';
    groups.append(file.el);
  }
  const done = pages.filter((p) => p.file === file && p.status !== 'queued' && p.status !== 'reading').length;
  file.el.innerHTML = `
    <div class="group-head">
      <span class="group-name" title="${esc(file.name)}">${esc(file.name)}</span>
      <span class="group-meta mono">${file.error ? 'failed' : file.pageCount ? `${done} / ${file.pageCount} pages` : 'opening…'}</span>
    </div>
    ${file.error ? `<div class="group-error">${esc(file.error)}</div>` : '<div class="rows"></div>'}`;
  if (!file.error) {
    const rows = file.el.querySelector('.rows');
    for (const p of pages.filter((p) => p.file === file)) {
      p.el = null;
      renderRow(p, rows);
    }
  }
}

function renderRow(p, container) {
  if (!p.el) {
    p.el = document.createElement('div');
    p.el.className = 'row';
    p.el.innerHTML = `
      <span class="pg mono">p${p.index + 1}</span>
      <button class="thumb" type="button" disabled aria-label="View page ${p.index + 1}"></button>
      <label class="name-field">
        <input class="name-input" type="text" spellcheck="false" autocomplete="off"
               aria-label="File name for page ${p.index + 1}" placeholder="Waiting for name…">
        <span class="ext mono">.pdf</span>
      </label>
      <div class="status"></div>`;
    const input = p.el.querySelector('.name-input');
    input.addEventListener('input', () => {
      p.name = input.value;
      p.edited = true;
      renderStatus(p);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || (e.key === 'ArrowDown') || (e.key === 'ArrowUp')) {
        e.preventDefault();
        const all = [...document.querySelectorAll('.name-input')];
        const next = all[all.indexOf(input) + (e.key === 'ArrowUp' ? -1 : 1)];
        if (next) { next.focus(); next.select(); }
      }
    });
    p.el.querySelector('.thumb').addEventListener('click', () => openViewer(p));
    (container || p.file.el.querySelector('.rows')).append(p.el);
  }
  const thumb = p.el.querySelector('.thumb');
  if (p.thumb) { thumb.style.backgroundImage = `url(${p.thumb})`; thumb.disabled = false; }
  const input = p.el.querySelector('.name-input');
  if (document.activeElement !== input) input.value = p.name;
  input.placeholder = p.status === 'done' || p.status === 'error'
    ? `Unknown – ${baseName(p.file.name)} p${p.index + 1}` : 'Reading name…';
  renderStatus(p);
  const meta = p.file.el?.querySelector('.group-meta');
  if (meta) {
    const done = pages.filter((x) => x.file === p.file && (x.status === 'done' || x.status === 'error')).length;
    meta.textContent = `${done} / ${p.file.pageCount} pages`;
  }
}

function renderStatus(p) {
  const s = p.el.querySelector('.status');
  let html;
  if (p.status === 'queued') html = '<span class="pill queued">Queued</span>';
  else if (p.status === 'reading') html = '<span class="pill reading"><span class="spin"></span>Reading</span>';
  else if (p.status === 'error') html = '<span class="pill error">Couldn’t read</span><button class="btn ghost small" type="button">Retry</button>';
  else if (p.edited) html = '<span class="pill edited">Edited</span>';
  else if (!p.name) html = '<span class="pill check">No name found</span>';
  else if (p.confidence === 'low' || p.confidence === 'medium') html = '<span class="pill check">Please check</span>';
  else html = '<span class="pill ok">Ready</span>';
  s.innerHTML = html;
  s.querySelector('button')?.addEventListener('click', () => retry(p));
}

async function retry(p) {
  p.status = 'queued';
  renderRow(p);
  updateProgress();
  const task = p.preview ? null : pdfjsLib.getDocument({ data: p.file.bytes.slice() });
  const doc = task ? await task.promise : null;
  if (p.preview && !p.imageData) {
    const blob = await (await fetch(p.preview)).blob();
    p.imageData = await blobToDataUrl(blob);
  }
  enqueue(async () => { await readPage(doc, p); task?.destroy(); });
}

function updateProgress() {
  if (building) return;
  const total = pages.length;
  const done = pages.filter((p) => p.status === 'done' || p.status === 'error').length;
  const failed = pages.filter((p) => p.status === 'error').length;
  const check = pages.filter((p) => p.status === 'done' && !p.edited && (!p.name || p.confidence !== 'high')).length;
  const opening = files.some((f) => !f.error && !f.pageCount);
  const finished = total > 0 && done === total && !opening;

  setBar(total ? (done / total) * 100 : 0, !finished && total > 0, finished);
  count.textContent = `${done} / ${total} pages`;
  if (!total) phase.textContent = opening ? 'Opening PDFs…' : 'Nothing to split';
  else if (!finished) phase.textContent = 'Reading names';
  else {
    const notes = [];
    if (check) notes.push(`${check} to check`);
    if (failed) notes.push(`${failed} failed`);
    phase.textContent = notes.length ? `Done · ${notes.join(' · ')}` : 'All names read';
  }
  downloadBtn.disabled = !finished;
}

function setBar(pct, busy, done) {
  fill.style.width = `${pct}%`;
  progress.setAttribute('aria-valuenow', Math.round(pct));
  progress.classList.toggle('busy', busy);
  progress.classList.toggle('done', done);
}

// ---------- Download ----------
downloadBtn.addEventListener('click', async () => {
  if (building) return;
  building = true;
  downloadBtn.disabled = true;
  clearBtn.disabled = true;
  try {
    const zip = new JSZip();
    const used = new Map();
    const total = pages.length;
    let n = 0;
    for (const file of files) {
      if (file.error) continue;
      const src = await PDFDocument.load(file.bytes, { ignoreEncryption: true, updateMetadata: false });
      for (const p of pages.filter((x) => x.file === file)) {
        phase.textContent = 'Building PDFs';
        count.textContent = `${++n} / ${total}`;
        setBar((n / total) * 80, true, false);
        const out = await PDFDocument.create();
        const [copied] = await out.copyPages(src, [p.index]);
        out.addPage(copied);
        const label = cleanName(p.name) || `Unknown - ${baseName(file.name)} p${p.index + 1}`;
        out.setTitle(label);
        zip.file(uniqueName(label, used), await out.save());
        await sleep(0); // keep the page responsive
      }
    }
    phase.textContent = 'Zipping';
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, (meta) => {
      count.textContent = `${Math.round(meta.percent)}%`;
      setBar(80 + meta.percent * 0.2, true, false);
    });
    const zipName = files.length === 1 ? `${baseName(files[0].name)} - split.zip` : `Split PDFs ${today()}.zip`;
    saveBlob(blob, zipName);
    toast(`Downloaded ${n} PDFs in ${zipName}`);
  } catch (err) {
    console.error(err);
    toast('Could not build the ZIP. Try again, or split fewer files at once.', true);
  } finally {
    building = false;
    clearBtn.disabled = false;
    updateProgress();
  }
});

clearBtn.addEventListener('click', () => {
  if (running || queue.length) {
    if (!confirm('Names are still being read. Clear everything anyway?')) return;
    queue.length = 0;
  }
  for (const p of pages) if (p.preview) URL.revokeObjectURL(p.preview);
  files.length = 0;
  pages.length = 0;
  groups.innerHTML = '';
  workspace.hidden = true;
  drop.classList.remove('compact');
  drop.querySelector('.drop-title').textContent = 'Drop PDFs here';
  updateProgress();
});

// ---------- Viewer ----------
function openViewer(p) {
  if (!p.preview) return;
  viewerImg.src = p.preview;
  viewerImg.alt = `Page ${p.index + 1} of ${p.file.name}`;
  viewerTitle.textContent = `${p.file.name} · page ${p.index + 1}`;
  viewer.showModal();
}
viewer.addEventListener('click', (e) => { if (e.target === viewer) viewer.close(); });

// ---------- Helpers ----------
function cleanName(s) {
  return String(s || '')
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 120);
}
function uniqueName(label, used) {
  const key = label.toLowerCase();
  const n = (used.get(key) || 0) + 1;
  used.set(key, n);
  return n === 1 ? `${label}.pdf` : `${label} (${n}).pdf`;
}
function baseName(name) { return name.replace(/\.pdf$/i, ''); }
function today() { return new Date().toISOString().slice(0, 10); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
function makeThumb(canvas) {
  const t = document.createElement('canvas');
  t.width = THUMB_WIDTH * 2;
  t.height = Math.round((canvas.height / canvas.width) * t.width);
  t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.7);
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
function toast(msg, isError = false) {
  const el = Object.assign(document.createElement('div'), { className: `toast${isError ? ' error' : ''}`, textContent: msg });
  $('toasts').append(el);
  setTimeout(() => el.remove(), 4500);
}

window.addEventListener('beforeunload', (e) => {
  if (pages.length && !building) { e.preventDefault(); }
});

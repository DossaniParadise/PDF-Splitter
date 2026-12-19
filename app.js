import * as pdfjsLib from './vendor/pdf.min.mjs';
import { PDFDocument } from './vendor/pdf-lib.esm.min.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
const JSZip = window.JSZip;

// Everything happens in this browser tab. Nothing is uploaded or saved.
const files = [];  // { name, bytes, pageCount, error, el }
const pages = [];  // { file, index, name, thumb, el }
let busy = false;

const $ = (id) => document.getElementById(id);
const drop = $('drop'), picker = $('picker'), workspace = $('workspace'), groups = $('groups');
const phase = $('phase'), count = $('count'), progress = $('progress'), fill = $('progress-fill');
const downloadBtn = $('download'), clearBtn = $('clear');

// ---------- Drop / pick ----------
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => {
  e.preventDefault();
  if (t === 'drop' || e.relatedTarget === null) drop.classList.remove('over');
}));
document.addEventListener('drop', (e) => addFiles([...(e.dataTransfer?.files || [])]));
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
picker.addEventListener('change', () => { addFiles([...picker.files]); picker.value = ''; });

let loading = Promise.resolve();
function addFiles(list) {
  const pdfs = list.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (list.length && !pdfs.length) return toast('Only PDF files can be split.', true);
  if (!pdfs.length) return;
  workspace.hidden = false;
  drop.classList.add('compact');
  drop.querySelector('.drop-title').textContent = 'Add more PDFs';
  // Load files one after another so pages stay in drop order.
  loading = loading.then(async () => {
    for (const f of pdfs) await loadFile(f);
  });
}

async function loadFile(f) {
  const file = { name: f.name, bytes: null, pageCount: 0, error: null };
  files.push(file);
  busy = true;
  updateProgress();
  try {
    file.bytes = new Uint8Array(await f.arrayBuffer());
    const task = pdfjsLib.getDocument({ data: file.bytes.slice() });
    const doc = await task.promise;
    file.pageCount = doc.numPages;
    const filePages = [];
    for (let i = 0; i < doc.numPages; i++) {
      const p = { file, index: i, name: '', thumb: null };
      pages.push(p);
      filePages.push(p);
    }
    renderGroup(file);
    for (const p of filePages) {
      p.thumb = await renderThumb(doc, p.index);
      renderRow(p);
      updateProgress();
    }
    task.destroy();
  } catch (err) {
    console.error(err);
    file.error = 'This file could not be opened. It may be damaged or password protected.';
    renderGroup(file);
  }
  busy = pages.some((p) => !p.thumb && !p.file.error);
  updateProgress();
}

async function renderThumb(doc, index) {
  const page = await doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 180 / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  page.cleanup();
  return canvas.toDataURL('image/jpeg', 0.7);
}

// ---------- List ----------
function renderGroup(file) {
  if (!file.el) {
    file.el = document.createElement('div');
    file.el.className = 'group';
    groups.append(file.el);
  }
  file.el.innerHTML = `
    <div class="group-head">
      <span class="group-name" title="${esc(file.name)}">${esc(file.name)}</span>
      <span class="group-meta mono">${file.error ? 'failed' : `${file.pageCount} pages`}</span>
    </div>
    ${file.error ? `<div class="group-error">${esc(file.error)}</div>` : '<div class="rows"></div>'}`;
  if (!file.error) for (const p of pages.filter((x) => x.file === file)) { p.el = null; renderRow(p); }
}

function renderRow(p) {
  if (!p.el) {
    p.el = document.createElement('div');
    p.el.className = 'row';
    p.el.innerHTML = `
      <span class="pg mono">p${p.index + 1}</span>
      <span class="thumb"></span>
      <label class="name-field">
        <input class="name-input" type="text" spellcheck="false" autocomplete="off" aria-label="File name for page ${p.index + 1}">
        <span class="ext mono">.pdf</span>
      </label>`;
    const input = p.el.querySelector('.name-input');
    input.addEventListener('input', () => { p.name = input.value; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const all = [...document.querySelectorAll('.name-input')];
        const next = all[all.indexOf(input) + (e.key === 'ArrowUp' ? -1 : 1)];
        if (next) { next.focus(); next.select(); }
      }
    });
    p.file.el.querySelector('.rows').append(p.el);
  }
  if (p.thumb) p.el.querySelector('.thumb').style.backgroundImage = `url(${p.thumb})`;
  p.el.querySelector('.name-input').placeholder = pageNumber(p);
}

function updateProgress() {
  const total = pages.length;
  const ready = pages.filter((p) => p.thumb).length;
  const done = !busy && total > 0;
  setBar(total ? (ready / total) * 100 : 0, !done && total > 0, done);
  phase.textContent = done ? 'Ready to download' : 'Opening PDFs';
  count.textContent = `${ready} / ${total} pages`;
  downloadBtn.disabled = !done;
  // Placeholders depend on the total, so refresh them.
  for (const p of pages) if (p.el) p.el.querySelector('.name-input').placeholder = pageNumber(p);
}

function setBar(pct, moving, done) {
  fill.style.width = `${pct}%`;
  progress.setAttribute('aria-valuenow', Math.round(pct));
  progress.classList.toggle('busy', moving);
  progress.classList.toggle('done', done);
}

// ---------- Download ----------
downloadBtn.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  downloadBtn.disabled = clearBtn.disabled = true;
  try {
    const zip = new JSZip();
    const used = new Map();
    const total = pages.length;
    let n = 0;
    for (const file of files) {
      if (file.error) continue;
      const src = await PDFDocument.load(file.bytes, { ignoreEncryption: true, updateMetadata: false });
      for (const p of pages.filter((x) => x.file === file)) {
        phase.textContent = 'Splitting';
        count.textContent = `${++n} / ${total}`;
        setBar((n / total) * 85, true, false);
        const out = await PDFDocument.create();
        const [copied] = await out.copyPages(src, [p.index]);
        out.addPage(copied);
        const label = cleanName(p.name) || pageNumber(p);
        out.setTitle(label);
        zip.file(uniqueName(label, used), await out.save());
        await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
      }
    }
    phase.textContent = 'Zipping';
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, (meta) => {
      count.textContent = `${Math.round(meta.percent)}%`;
      setBar(85 + meta.percent * 0.15, true, false);
    });
    const ok = files.filter((f) => !f.error);
    const zipName = ok.length === 1 ? `${baseName(ok[0].name)} - split.zip` : `Split PDFs ${new Date().toISOString().slice(0, 10)}.zip`;
    saveBlob(blob, zipName);
    toast(`Downloaded ${n} PDFs`);
  } catch (err) {
    console.error(err);
    toast('Could not build the ZIP. Try again, or split fewer files at once.', true);
  } finally {
    busy = false;
    clearBtn.disabled = false;
    updateProgress();
  }
});

clearBtn.addEventListener('click', () => {
  if (busy) return;
  files.length = 0;
  pages.length = 0;
  groups.innerHTML = '';
  workspace.hidden = true;
  drop.classList.remove('compact');
  drop.querySelector('.drop-title').textContent = 'Drop PDFs here';
  updateProgress();
});

// ---------- Helpers ----------
// Page position across everything dropped in, zero-padded: 01, 02 … 21
function pageNumber(p) {
  const width = Math.max(2, String(pages.length).length);
  return String(pages.indexOf(p) + 1).padStart(width, '0');
}
function cleanName(s) {
  return String(s || '').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 120);
}
function uniqueName(label, used) {
  const key = label.toLowerCase();
  const n = (used.get(key) || 0) + 1;
  used.set(key, n);
  return n === 1 ? `${label}.pdf` : `${label} (${n}).pdf`;
}
function baseName(name) { return name.replace(/\.pdf$/i, ''); }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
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

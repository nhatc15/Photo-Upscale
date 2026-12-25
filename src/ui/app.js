const $ = id => document.getElementById(id);
const saved = (() => { try { return JSON.parse(localStorage.opts || '{}'); } catch { return {}; } })();
const opts = { watermark: true, upscale: true, scale: 2, model: null, format: 'keep', quality: 92, outDir: null, ...saved };
let items = [], seq = 0, running = false, stopping = false, lastOut = null, defaultModel = 'fast-x4';

const fmtTime = s => s < 60 ? `${Math.max(1, Math.round(s))} giây` : s < 3600 ? `${Math.round(s / 60)} phút` : `${(s / 3600).toFixed(1)} giờ`;
const fmtSize = b => b < 1e6 ? `${Math.round(b / 1e3)} KB` : `${(b / 1e6).toFixed(1)} MB`;
const ERR = {
  TOO_LARGE: 'Ảnh quá lớn, hãy chọn 2× hoặc tắt phóng to',
  ENGINE_CRASH: 'Bộ xử lý bị dừng, bấm Bắt đầu để thử lại bằng CPU',
};
const errText = m => ERR[m] || (/ENOSPC/.test(m) ? 'Ổ đĩa đầy' : /EACCES|EPERM|EROFS/.test(m) ? 'Không có quyền ghi vào thư mục lưu' : /ENOENT|missing/.test(m) ? 'Không tìm thấy file gốc' : /unsupported|corrupt|Input|header/i.test(m) ? 'File ảnh hỏng hoặc không hỗ trợ' : 'Lỗi: ' + m);
let toastTimer;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 3500); }

// ---------- adding images ----------
async function add(list) {
  if (running) return toast('Đang xử lý, hãy đợi xong rồi thêm ảnh');
  const have = new Set(items.map(i => i.path));
  const fresh = list.filter(f => !have.has(f.path)).map(f => ({ ...f, id: ++seq, shapes: [], status: 'load', p: 0 }));
  if (!fresh.length) { if (list.length) toast('Các ảnh này đã có trong danh sách'); return; }
  items.push(...fresh); fresh.forEach(makeCard); refresh();
  let n = 0;
  const loader = async () => {
    while (n < fresh.length) {
      const it = fresh[n++];
      try {
        const r = await api.preview(it.path, 340);
        it.w = r.w; it.h = r.h; it.thumb = URL.createObjectURL(new Blob([r.data], { type: 'image/webp' })); it.status = 'wait';
      } catch { it.status = 'broken'; it.error = 'File ảnh hỏng hoặc không hỗ trợ'; }
      if (items.includes(it)) { drawCard(it); refresh(); }
    }
  };
  await Promise.all([loader(), loader(), loader(), loader()]);
}
$('addImages').onclick = $('emptyAdd').onclick = async () => add(await api.pickImages());
$('addFolder').onclick = async () => { const l = await api.pickFolder(); l.length ? add(l) : 0; };
$('clearAll').onclick = () => { items.forEach(i => i.thumb && URL.revokeObjectURL(i.thumb)); items = []; $('grid').replaceChildren(); lastOut = null; refresh(); };

let depth = 0;
addEventListener('dragenter', e => { e.preventDefault(); depth++; $('drop').hidden = false; });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault(); depth = 0; $('drop').hidden = true;
  const l = await api.expand([...e.dataTransfer.files].map(api.pathFor).filter(Boolean));
  l.length ? add(l) : toast('Không có ảnh nào dùng được trong phần vừa thả');
});

// ---------- cards ----------
function makeCard(it) {
  const c = it.card = document.createElement('div');
  c.className = 'card'; c.tabIndex = 0;
  c.innerHTML = '<div class="pic"><div class="fit"><img alt="" draggable="false"><canvas></canvas></div><div class="pbar"></div></div><div class="meta"><div class="name"></div><small class="dim"></small><small class="st"></small></div><button class="rm" title="Bỏ khỏi danh sách" aria-label="Bỏ khỏi danh sách">✕</button>';
  c.querySelector('.name').textContent = c.title = it.name;
  c.onclick = () => openItem(it);
  c.onkeydown = e => { if (e.key === 'Enter' && e.target === c) openItem(it); };
  c.querySelector('.rm').onclick = e => {
    e.stopPropagation();
    if (running) return toast('Đang xử lý, chưa bỏ ảnh được');
    items = items.filter(i => i !== it); c.remove(); if (it.thumb) URL.revokeObjectURL(it.thumb); refresh();
  };
  $('grid').append(c); drawCard(it);
}
function drawCard(it) {
  const q = s => it.card.querySelector(s), img = q('img');
  if (it.thumb && img.src !== it.thumb) img.src = it.thumb;
  img.hidden = !it.thumb;
  q('.dim').textContent = !it.w ? '' : it.result ? `${it.w}×${it.h} → ${it.result.w}×${it.result.h}, ${fmtSize(it.result.bytes)}` : `${it.w}×${it.h}`;
  const st = q('.st'); let t = '', cls = '';
  if (it.status === 'load') t = 'Đang mở…';
  else if (it.status === 'run') t = `Đang xử lý ${Math.round(it.p * 100)}%`;
  else if (it.status === 'done') { t = 'Xong, bấm để so sánh'; cls = 'ok'; }
  else if (it.status === 'error' || it.status === 'broken') { t = it.error; cls = 'bad'; }
  else if (it.status === 'queue') t = 'Đang chờ';
  else if (opts.watermark) { t = it.shapes.length ? 'Đã đánh dấu vùng xóa' : 'Chưa đánh dấu watermark'; cls = it.shapes.length ? 'ok' : 'warn'; }
  else t = 'Sẵn sàng';
  st.textContent = st.title = t; st.className = 'st ' + cls;
  q('.pbar').style.width = it.status === 'run' ? it.p * 100 + '%' : 0;
  const cv = q('canvas');
  if (it.w && it.status !== 'done' && opts.watermark && it.shapes.length) {
    const k = Math.min(1, 340 / Math.max(it.w, it.h)); cv.width = it.w * k; cv.height = it.h * k;
    paintMask(cv.getContext('2d'), it.shapes, k);
  } else cv.width = cv.width;
}
function paintMask(g, shapes, k) {
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.setTransform(k, 0, 0, k, 0, 0); g.lineCap = g.lineJoin = 'round';
  for (const s of shapes) {
    g.globalCompositeOperation = s.t === 'erase' ? 'destination-out' : 'source-over';
    g.fillStyle = g.strokeStyle = '#ff2d55';
    if (s.t === 'rect') { g.fillRect(s.x, s.y, s.w, s.h); continue; }
    g.beginPath();
    if (s.pts.length === 1) { g.arc(...s.pts[0], s.r, 0, 7); g.fill(); continue; }
    g.lineWidth = 2 * s.r; s.pts.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.stroke();
  }
  // Uniform tint regardless of overlapping strokes.
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-in'; g.fillStyle = 'rgba(0,0,0,.55)';
  g.fillRect(0, 0, g.canvas.width, g.canvas.height); g.globalCompositeOperation = 'source-over';
}

// ---------- settings ----------
const model = () => opts.model || defaultModel;
const usable = () => items.filter(i => i.w && i.status !== 'broken');
const hasWork = i => opts.upscale || (opts.watermark && i.shapes.length > 0);
function changed() { // finished images no longer match the settings, so they become runnable again
  items.forEach(i => { if (i.status === 'done' || i.status === 'error') { i.status = 'wait'; i.result = null; } drawCard(i); });
  persist(); refresh();
}
const persist = () => localStorage.opts = JSON.stringify(opts);
function refresh() {
  $('empty').hidden = items.length > 0; $('grid').hidden = !items.length; $('clearAll').hidden = !items.length || running;
  $('count').textContent = items.length ? `${items.length} ảnh` : '';
  $('watermark').checked = opts.watermark; $('upscale').checked = opts.upscale;
  $('wmBox').hidden = !opts.watermark; $('upBox').hidden = !opts.upscale;
  const u = usable(), marked = u.filter(i => i.shapes.length).length;
  $('wmInfo').textContent = !u.length ? 'Thêm ảnh, rồi đánh dấu watermark trên một ảnh và áp dụng cho cả loạt.' : marked === u.length ? 'Tất cả ảnh đã đánh dấu.' : `${marked}/${u.length} ảnh đã đánh dấu.`;
  $('markBtn').disabled = !u.length || running;
  document.querySelectorAll('#scale button').forEach(b => b.classList.toggle('on', +b.dataset.v === opts.scale));
  document.querySelectorAll('#model button').forEach(b => b.classList.toggle('on', b.dataset.v === model()));
  $('format').value = opts.format; $('quality').value = opts.quality; $('qOut').textContent = opts.quality;
  $('qRow').hidden = opts.format === 'png';
  $('outDir').textContent = $('outDir').title = opts.outDir || 'Thư mục "Da-xu-ly" cạnh ảnh gốc'; $('outReset').hidden = !opts.outDir;
  document.querySelectorAll('aside section input, aside section select, aside section button:not(#markBtn), #addImages, #addFolder').forEach(e => e.disabled = running);
  $('openOut').hidden = !lastOut || running; $('bar').hidden = !running;
  const s = $('start');
  s.classList.toggle('primary', !running);
  if (running) { s.textContent = stopping ? 'Đang dừng…' : 'Dừng'; s.disabled = stopping; return; }
  const todo = u.filter(i => hasWork(i) && i.status !== 'done'), n = todo.length || u.filter(hasWork).length;
  s.disabled = !n || items.some(i => i.status === 'load');
  s.textContent = !n ? 'Bắt đầu' : todo.length ? `Bắt đầu, ${n} ảnh` : `Làm lại ${n} ảnh`;
}
$('watermark').onchange = e => { opts.watermark = e.target.checked; changed(); };
$('upscale').onchange = e => { opts.upscale = e.target.checked; changed(); };
$('scale').onclick = e => { if (e.target.dataset.v) { opts.scale = +e.target.dataset.v; changed(); } };
$('model').onclick = e => { const b = e.target.closest('button'); if (b) { opts.model = b.dataset.v; changed(); } };
$('format').onchange = e => { opts.format = e.target.value; changed(); };
$('quality').oninput = e => { opts.quality = +e.target.value; $('qOut').textContent = opts.quality; };
$('quality').onchange = changed;
$('outDir').onclick = async () => { const d = await api.pickOutput(); if (d) { opts.outDir = d; persist(); refresh(); } };
$('outReset').onclick = () => { opts.outDir = null; persist(); refresh(); };
$('openOut').onclick = () => lastOut && api.openDir(lastOut);
$('markBtn').onclick = () => { const u = usable(); openItem(u.find(i => !i.shapes.length) || u[0], true); };

// ---------- batch run ----------
let progressCb = () => {};
api.onProgress((id, p) => progressCb(id, p));
$('start').onclick = async () => {
  if (running) { stopping = true; refresh(); return api.cancel(); }
  let list = usable().filter(i => hasWork(i) && i.status !== 'done');
  if (!list.length) list = usable().filter(hasWork);
  if (!list.length) return;
  const skipped = usable().length - usable().filter(hasWork).length;
  if (skipped) toast(`${skipped} ảnh chưa đánh dấu watermark nên được bỏ qua`);
  running = true; stopping = false; api.busy(true);
  list.forEach(i => { i.status = 'queue'; i.p = 0; i.result = null; drawCard(i); }); refresh();
  const total = list.reduce((s, i) => s + i.w * i.h, 0), t0 = performance.now();
  let doneWork = 0, ok = 0, bad = 0;
  const show = (n, extra) => {
    const f = (doneWork + extra) / total, sec = (performance.now() - t0) / 1000;
    $('bar').firstElementChild.style.width = f * 100 + '%';
    $('status').textContent = `Ảnh ${n}/${list.length}` + (f > 0.02 && sec > 4 ? `, còn khoảng ${fmtTime(sec / f - sec)}` : '');
  };
  for (let n = 0; n < list.length && !stopping; n++) {
    const it = list[n]; it.status = 'run'; drawCard(it); show(n + 1, 0);
    progressCb = (id, p) => { if (id === it.id) { it.p = p; drawCard(it); show(n + 1, p * it.w * it.h); } };
    const r = await api.process({ itemId: it.id, file: it.path, shapes: it.shapes, opts: { ...opts, model: model() } });
    if (r.ok) { it.status = 'done'; it.result = r.ok; lastOut = r.ok.out; ok++; }
    else if (r.error === 'CANCELLED') it.status = 'wait';
    else { it.status = 'error'; it.error = errText(r.error); bad++; }
    doneWork += it.w * it.h; drawCard(it);
  }
  progressCb = () => {};
  list.forEach(i => { if (i.status === 'queue') { i.status = 'wait'; drawCard(i); } });
  $('status').textContent = (stopping ? 'Đã dừng. ' : '') + `Xong ${ok}/${list.length} ảnh` + (bad ? `, ${bad} ảnh lỗi` : '') + ` trong ${fmtTime((performance.now() - t0) / 1000)}`;
  running = stopping = false; api.busy(false); refresh();
};

// ---------- editor and comparison ----------
const cv = $('cv'), g = cv.getContext('2d'), maskCv = document.createElement('canvas');
let cur = null, bmp = null, after = null, comparing = false, view = { k: 1, x: 0, y: 0 }, tool = 'rect', stroke = null, pan = null, space = false, mouse = null, split = 0.5, dragSplit = false, openSeq = 0;

async function load(file) { const r = await api.preview(file, 2400); return createImageBitmap(new Blob([r.data], { type: 'image/webp' })); }
async function openItem(it, edit) {
  if (!it || !it.w) return;
  const cmp = it.status === 'done' && !edit;
  if (!cmp && running) return toast('Đang xử lý, chưa sửa được');
  if (!cmp && !opts.watermark) return toast('Bật "Xóa watermark" để đánh dấu vùng cần xóa');
  const me = ++openSeq; cur = it; comparing = cmp; stroke = null; bmp = after = null; split = 0.5;
  $('editor').hidden = false; $('editor').querySelector('.tools').hidden = cmp; $('applyBar').hidden = cmp; $('cmpTools').hidden = !cmp;
  $('cmpEdit').hidden = !opts.watermark || running;
  if (cmp) $('cmpInfo').textContent = `Trước ${it.w}×${it.h}, sau ${it.result.w}×${it.result.h}. Kéo thanh giữa để so sánh, lăn chuột để phóng to.`;
  const u = usable(); $('pos').textContent = `${u.indexOf(it) + 1}/${u.length}`;
  $('applyAll').hidden = $('applyMode').hidden = u.length < 2;
  fit(); render();
  try {
    const [a, b] = await Promise.all([load(it.path), cmp ? load(it.result.out) : null]);
    if (me !== openSeq) return;
    bmp = a; after = b; const k = Math.min(1, 1600 / Math.max(it.w, it.h)); maskCv.width = it.w * k; maskCv.height = it.h * k;
    remask(); render();
  } catch { if (me === openSeq) { closeEditor(); toast('Không mở được ảnh'); } }
}
function closeEditor() { openSeq++; $('editor').hidden = true; cur = bmp = after = null; refresh(); }
function fit() {
  const r = $('stage').getBoundingClientRect();
  view.k = Math.min((r.width - 40) / cur.w, (r.height - 40) / cur.h);
  view.x = (r.width - cur.w * view.k) / 2; view.y = (r.height - cur.h * view.k) / 2;
}
const remask = () => paintMask(maskCv.getContext('2d'), stroke ? [...cur.shapes, stroke] : cur.shapes, maskCv.width / cur.w);
function render() {
  if (!cur) return;
  const r = $('stage').getBoundingClientRect(), d = devicePixelRatio;
  if (cv.width !== Math.round(r.width * d) || cv.height !== Math.round(r.height * d)) { cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); }
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height);
  g.imageSmoothingQuality = 'high';
  const { x, y, k } = view, w = cur.w * k, h = cur.h * k;
  if (!bmp) { g.fillStyle = '#888'; g.font = '15px system-ui'; g.textAlign = 'center'; g.fillText('Đang mở ảnh…', r.width / 2, r.height / 2); return; }
  g.drawImage(bmp, x, y, w, h);
  if (comparing) {
    const sx = split * r.width;
    g.save(); g.beginPath(); g.rect(sx, 0, r.width, r.height); g.clip(); g.clearRect(sx, 0, r.width, r.height); g.drawImage(after, x, y, w, h); g.restore();
    g.fillStyle = '#fff'; g.shadowColor = '#000'; g.shadowBlur = 5; g.fillRect(sx - 1.5, 0, 3, r.height);
    g.beginPath(); g.arc(sx, r.height / 2, 13, 0, 7); g.fill(); g.font = '600 14px system-ui';
    g.textAlign = 'right'; g.fillText('Trước', sx - 14, 24); g.textAlign = 'left'; g.fillText('Sau', sx + 14, 24); g.shadowBlur = 0;
    cv.style.cursor = 'ew-resize'; return;
  }
  g.drawImage(maskCv, x, y, w, h);
  if (tool !== 'rect' && mouse && !pan) {
    g.beginPath(); g.arc(mouse[0], mouse[1], brushR() * k, 0, 7); g.lineWidth = 3; g.strokeStyle = '#0008'; g.stroke(); g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke();
  }
  cv.style.cursor = space || pan ? 'grab' : tool === 'rect' ? 'crosshair' : 'none';
}
const brushR = () => +$('size').value / 2 * Math.max(cur.w, cur.h) / 1000;
const at = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const toImg = ([x, y]) => [(x - view.x) / view.k, (y - view.y) / view.k];
const clampPt = ([x, y]) => [Math.max(0, Math.min(cur.w, x)), Math.max(0, Math.min(cur.h, y))];
cv.onpointerdown = e => {
  if (!bmp) return; cv.setPointerCapture(e.pointerId); const p = at(e);
  if (e.button === 1 || e.button === 2 || space) { pan = { p, x: view.x, y: view.y }; return render(); }
  if (e.button) return;
  if (comparing) { dragSplit = true; split = p[0] / cv.clientWidth; return render(); }
  const q = toImg(p);
  stroke = tool === 'rect' ? { t: 'rect', x: 0, y: 0, w: 0, h: 0, o: clampPt(q) } : { t: tool, r: brushR(), pts: [q] };
  remask(); render();
};
cv.onpointermove = e => {
  if (!cur) return; const p = mouse = at(e);
  if (pan) { view.x = pan.x + p[0] - pan.p[0]; view.y = pan.y + p[1] - pan.p[1]; }
  else if (dragSplit) split = Math.max(0, Math.min(1, p[0] / cv.clientWidth));
  else if (stroke) {
    if (stroke.t === 'rect') { const [a, b] = stroke.o, [c, d] = clampPt(toImg(p)); Object.assign(stroke, { x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(a - c), h: Math.abs(b - d) }); }
    else stroke.pts.push(toImg(p));
    remask();
  }
  render();
};
cv.onpointerup = cv.onpointercancel = () => {
  pan = null; dragSplit = false;
  if (stroke) {
    const { o, ...s } = stroke; stroke = null;
    if (s.t !== 'rect' || (s.w * view.k > 3 && s.h * view.k > 3)) setShapes(cur, [...cur.shapes, s]);
    remask();
  }
  render();
};
cv.onpointerleave = () => { mouse = null; render(); };
cv.oncontextmenu = e => e.preventDefault();
cv.addEventListener('wheel', e => {
  e.preventDefault(); if (!cur) return; const p = at(e), q = toImg(p);
  view.k = Math.max(0.02, Math.min(16, view.k * Math.exp(-e.deltaY * 0.0015))); view.x = p[0] - q[0] * view.k; view.y = p[1] - q[1] * view.k; render();
}, { passive: false });
new ResizeObserver(() => { if (cur) { fit(); render(); } }).observe($('stage'));

function setShapes(it, shapes) { it.shapes = shapes.some(s => s.t !== 'erase') ? shapes : []; if (it.status === 'done' || it.status === 'error') { it.status = 'wait'; it.result = null; } drawCard(it); }
function setTool(t) { tool = t; document.querySelectorAll('#tool button').forEach(b => b.classList.toggle('on', b.dataset.v === t)); $('sizeBox').style.visibility = t === 'rect' ? 'hidden' : ''; render(); }
const undo = () => { if (cur && !comparing) { setShapes(cur, cur.shapes.slice(0, -1)); remask(); render(); } };
$('tool').onclick = e => e.target.dataset.v && setTool(e.target.dataset.v);
$('undo').onclick = undo;
$('clearMask').onclick = () => { setShapes(cur, []); remask(); render(); };
$('zoomFit').onclick = () => { fit(); render(); };
const step = d => { const u = usable(), n = u[(u.indexOf(cur) + d + u.length) % u.length]; openItem(n, true); };
$('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
$('done').onclick = $('cmpClose').onclick = closeEditor;
$('cmpEdit').onclick = () => openItem(cur, true);
$('cmpOpen').onclick = () => api.reveal(cur.result.out);
$('applyAll').onclick = () => {
  if (!cur.shapes.length) return toast('Hãy đánh dấu watermark trước');
  const others = usable().filter(i => i !== cur);
  others.forEach(i => setShapes(i, mapShapes(cur.shapes, cur, i, $('applyMode').value)));
  const diff = others.some(i => i.w !== cur.w || i.h !== cur.h);
  closeEditor(); toast(`Đã áp dụng cho ${others.length + 1} ảnh.` + (diff ? ' Có ảnh khác cỡ, hãy xem lại vùng đỏ trên ảnh nhỏ.' : ''));
};
addEventListener('keydown', e => {
  if (!cur) return;
  if (e.code === 'Space') { space = true; e.preventDefault(); render(); }
  else if (e.key === 'Escape') closeEditor();
  else if (!comparing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') undo();
  else if (!comparing && !e.ctrlKey && { r: 1, b: 1, e: 1 }[e.key.toLowerCase()]) setTool({ r: 'rect', b: 'brush', e: 'erase' }[e.key.toLowerCase()]);
});
addEventListener('keyup', e => { if (e.code === 'Space') { space = false; render(); } });

setTool('rect'); refresh();
api.device().then(d => {
  const gpu = d.device !== 'cpu'; defaultModel = gpu ? 'photo-x4' : 'fast-x4';
  $('device').textContent = gpu ? 'Đang dùng GPU' : 'Đang dùng CPU'; refresh();
}).catch(() => $('device').textContent = 'Không khởi động được bộ xử lý AI');

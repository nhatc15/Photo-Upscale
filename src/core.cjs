// Image pipeline: watermark inpainting (LaMa) + tiled upscaling (Real-ESRGAN).
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const ort = require('onnxruntime-node');

sharp.cache(false);
const READ = { limitInputPixels: 400e6, failOn: 'error' };
const MAX_OUT_PIXELS = 600e6;
const LAMA = 512;
const PAD = 16;

class Cancelled extends Error { constructor() { super('cancelled'); this.cancelled = true; } }
const tick = () => new Promise(r => setImmediate(r));

class Models {
  constructor(dir) { this.dir = dir; this.device = 'cpu'; this.sessions = new Map(); }
  file(name) { return path.join(this.dir, name + '.onnx'); }

  async session(name, device) {
    const key = name + '@' + device;
    if (!this.sessions.has(key)) {
      this.sessions.set(key, await ort.InferenceSession.create(this.file(name), {
        executionProviders: device === 'cpu' ? ['cpu'] : [device, 'cpu'],
        // DirectML requires memory patterns to be off.
        ...(device === 'dml' ? { enableMemPattern: false, executionMode: 'sequential' } : {}),
        logSeverityLevel: 3,
      }));
    }
    return this.sessions.get(key);
  }

  async exec(name, device, feeds) {
    const s = await this.session(name, device);
    const out = (await s.run(feeds))[s.outputNames[0]];
    const data = await out.getData();
    for (let i = 0; i < data.length; i += 997) if (!Number.isFinite(data[i])) throw new Error('GPU returned invalid data');
    return data;
  }

  // Any GPU failure (unsupported operator, out of memory, bad output) falls back to the CPU for that model.
  async run(name, feeds) {
    this.bad ??= new Set();
    if (this.device !== 'cpu' && !this.bad.has(name)) {
      try { return await this.exec(name, this.device, feeds); }
      catch { this.bad.add(name); this.sessions.delete(name + '@' + this.device); }
    }
    return this.exec(name, 'cpu', feeds);
  }

  // Times each GPU backend against the CPU and keeps the fastest one whose output matches.
  // A software-emulated "GPU" loses this race, so it is never picked by accident.
  async probe(candidates) {
    const n = 128, x = new Float32Array(3 * n * n);
    for (let i = 0; i < x.length; i++) x[i] = 0.5 + 0.4 * Math.sin(i * 0.05);
    const feeds = { input: new ort.Tensor('float32', x, [1, 3, n, n]) };
    const time = async dev => {
      await this.exec('fast-x4', dev, feeds);
      const t = performance.now();
      const data = await this.exec('fast-x4', dev, feeds);
      return { ms: performance.now() - t, data };
    };
    const cpu = await time('cpu');
    let best = { device: 'cpu', ms: cpu.ms };
    for (const dev of candidates) {
      try {
        const r = await time(dev);
        let diff = 0;
        for (let i = 0; i < r.data.length; i += 31) diff = Math.max(diff, Math.abs(r.data[i] - cpu.data[i]));
        if (diff < 0.02 && r.ms < best.ms) best = { device: dev, ms: r.ms };
      } catch { /* backend not available on this machine */ }
    }
    this.device = best.device;
    return best;
  }
}

// ---------- mask ----------
const num = v => (Number.isFinite(+v) ? +v : 0);
function maskSvg(shapes, w, h) {
  const body = shapes.map(s => {
    if (s.t === 'rect') return `<rect x="${num(s.x)}" y="${num(s.y)}" width="${num(s.w)}" height="${num(s.h)}" fill="#fff"/>`;
    const c = s.t === 'erase' ? '#000' : '#fff';
    const p = s.pts.map(q => `${num(q[0])},${num(q[1])}`);
    if (p.length === 1) return `<circle cx="${num(s.pts[0][0])}" cy="${num(s.pts[0][1])}" r="${num(s.r)}" fill="${c}"/>`;
    return `<polyline points="${p.join(' ')}" fill="none" stroke="${c}" stroke-width="${2 * num(s.r)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#000"/>${body}</svg>`);
}

async function rasterMask(shapes, w, h) {
  // One channel, 0..255. `unlimited` lets librsvg handle long brush strokes.
  return sharp(maskSvg(shapes, w, h), { unlimited: true, limitInputPixels: READ.limitInputPixels })
    .removeAlpha().toColourspace('b-w').extractChannel(0).raw().toBuffer();
}

// Groups marked pixels into nearby regions using a coarse grid.
function regions(mask, w, h) {
  const C = 32, gw = Math.ceil(w / C), gh = Math.ceil(h / C);
  const grid = new Uint8Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0, r = y * w, g = (y / C | 0) * gw; x < w; x++) if (mask[r + x]) grid[g + (x / C | 0)] = 1;
  const out = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 1) continue;
    const st = [i]; grid[i] = 2;
    let x0 = gw, y0 = gh, x1 = 0, y1 = 0;
    while (st.length) {
      const c = st.pop(), cx = c % gw, cy = c / gw | 0;
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && grid[ny * gw + nx] === 1) { grid[ny * gw + nx] = 2; st.push(ny * gw + nx); }
      }
    }
    out.push({ x0: x0 * C, y0: y0 * C, x1: Math.min(w, (x1 + 1) * C), y1: Math.min(h, (y1 + 1) * C) });
  }
  return out;
}

// Splits a region into square windows. Small windows keep full detail; the window grows
// only until enough unmarked surroundings are visible for the model to work from.
function windowsFor(mask, w, h, b) {
  const maxSide = Math.max(w, h, LAMA);
  for (let s = LAMA; ; s = Math.ceil(s * 1.4)) {
    const last = s >= maxSide;
    const core = s >> 1, wins = [];
    let ok = true;
    const nx = Math.ceil((b.x1 - b.x0) / core), ny = Math.ceil((b.y1 - b.y0) / core);
    const cw = (b.x1 - b.x0) / nx, ch = (b.y1 - b.y0) / ny;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = { x0: Math.round(b.x0 + i * cw), x1: Math.round(b.x0 + (i + 1) * cw), y0: Math.round(b.y0 + j * ch), y1: Math.round(b.y0 + (j + 1) * ch) };
      const place = (a0, a1, size) => size <= s ? 0 : Math.max(0, Math.min(size - s, Math.round((a0 + a1 - s) / 2)));
      const X = place(c.x0, c.x1, w), Y = place(c.y0, c.y1, h);
      const xe = Math.min(w, X + s), ye = Math.min(h, Y + s);
      let hit = 0, used = false;
      for (let y = Y; y < ye; y++) for (let x = X; x < xe; x++) if (mask[y * w + x]) {
        hit++;
        if (!used && x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1) used = true;
      }
      if (!used) continue;
      if (hit / ((xe - X) * (ye - Y)) > 0.4) ok = false;
      wins.push({ X, Y, s, c });
    }
    if (ok || last) return wins;
  }
}

const reflect = (i, n) => { if (n === 1) return 0; const p = 2 * (n - 1); i %= p; return i < n ? i : p - i; };

async function inpaint(models, rgb, w, h, shapes, ctl) {
  const raw = await rasterMask(shapes, w, h);
  // Feather outwards so the repaired area blends into its surroundings.
  const soft = await sharp(raw, { raw: { width: w, height: h, channels: 1 } }).dilate(3).blur(1.5)
    .extractChannel(0).raw().toBuffer();
  const mask = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < mask.length; i++) if (soft[i] > 2 || raw[i] > 127) { mask[i] = 1; any = true; }
  if (!any) return false;

  const wins = regions(mask, w, h).flatMap(b => windowsFor(mask, w, h, b));
  const N = LAMA * LAMA;
  for (let k = 0; k < wins.length; k++) {
    await ctl.step(k / wins.length);
    const { X, Y, s, c } = wins[k];
    const crop = Buffer.allocUnsafe(s * s * 3), cm = Buffer.alloc(s * s);
    for (let y = 0; y < s; y++) {
      const sy = Y + reflect(y, Math.min(s, h - Y));
      for (let x = 0; x < s; x++) {
        const p = sy * w + X + reflect(x, Math.min(s, w - X)), q = y * s + x;
        crop[q * 3] = rgb[p * 3]; crop[q * 3 + 1] = rgb[p * 3 + 1]; crop[q * 3 + 2] = rgb[p * 3 + 2];
        cm[q] = mask[p] ? 255 : 0;
      }
    }
    let ci = crop, mi = cm;
    if (s !== LAMA) {
      ci = await sharp(crop, { raw: { width: s, height: s, channels: 3 } }).resize(LAMA, LAMA, { fit: 'fill' }).raw().toBuffer();
      mi = await sharp(cm, { raw: { width: s, height: s, channels: 1 } }).resize(LAMA, LAMA, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    }
    const img = new Float32Array(3 * N), m = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      img[i] = ci[i * 3] / 255; img[N + i] = ci[i * 3 + 1] / 255; img[2 * N + i] = ci[i * 3 + 2] / 255;
      m[i] = mi[i] > 0 ? 1 : 0;
    }
    const o = await models.run('lama', {
      image: new ort.Tensor('float32', img, [1, 3, LAMA, LAMA]),
      mask: new ort.Tensor('float32', m, [1, 1, LAMA, LAMA]),
    });
    let res = Buffer.allocUnsafe(3 * N);
    for (let i = 0; i < N; i++) for (let ch = 0; ch < 3; ch++) res[i * 3 + ch] = Math.max(0, Math.min(255, Math.round(o[ch * N + i])));
    if (s !== LAMA) res = await sharp(res, { raw: { width: LAMA, height: LAMA, channels: 3 } }).resize(s, s, { fit: 'fill' }).raw().toBuffer();
    for (let y = c.y0; y < c.y1; y++) for (let x = c.x0; x < c.x1; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      const q = ((y - Y) * s + (x - X)) * 3, a = raw[p] > 127 ? 1 : soft[p] / 255;
      for (let ch = 0; ch < 3; ch++) rgb[p * 3 + ch] = Math.round(rgb[p * 3 + ch] * (1 - a) + res[q + ch] * a);
      mask[p] = 0; // finished pixels become context for the next window
    }
  }
  return true;
}

// ---------- upscale ----------
async function upscale(models, rgb, w, h, scale, model, ctl) {
  const T = models.device === 'cpu' ? 192 : 256, core = T - 2 * PAD;
  const W = w * scale, H = h * scale, out = Buffer.allocUnsafe(W * H * 3);
  const nx = Math.ceil(w / core), ny = Math.ceil(h / core), T4 = T * 4, P = T4 * T4;
  const clamp = (v, n) => (v < 0 ? 0 : v >= n ? n - 1 : v);
  const k = 4 / scale, div = 255 / (k * k);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    await ctl.step((j * nx + i) / (nx * ny));
    const x0 = i * core, y0 = j * core, f = new Float32Array(3 * T * T);
    for (let y = 0; y < T; y++) {
      const sy = clamp(y0 - PAD + y, h) * w;
      for (let x = 0; x < T; x++) {
        const p = (sy + clamp(x0 - PAD + x, w)) * 3, q = y * T + x;
        f[q] = rgb[p] / 255; f[T * T + q] = rgb[p + 1] / 255; f[2 * T * T + q] = rgb[p + 2] / 255;
      }
    }
    const o = await models.run(model, { input: new ort.Tensor('float32', f, [1, 3, T, T]) });
    const xe = Math.min(core, w - x0) * scale, ye = Math.min(core, h - y0) * scale;
    for (let y = 0; y < ye; y++) for (let x = 0; x < xe; x++) {
      const d = ((y0 * scale + y) * W + x0 * scale + x) * 3;
      for (let c = 0; c < 3; c++) {
        let v = 0;
        // Models output 4x; 2x is the average of each 2x2 block.
        for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) v += o[c * P + (PAD * 4 + y * k + b) * T4 + PAD * 4 + x * k + a];
        v *= div;
        out[d + c] = v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5;
      }
    }
  }
  return { rgb: out, w: W, h: H };
}

// ---------- files ----------
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', tiff: 'tiff' };

async function reserveOutput(dir, base, ext) {
  await fs.promises.mkdir(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const p = path.join(dir, base + (n > 1 ? ` (${n})` : '') + '.' + ext);
    try { await (await fs.promises.open(p, 'wx')).close(); return p; } // never overwrites an existing file
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

async function processImage(models, job, ctl) {
  const { file, shapes = [], opts } = job;
  const meta = await sharp(file, READ).metadata();
  let { data: rgb, info } = await sharp(file, READ).rotate().toColourspace('srgb').removeAlpha().raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  let w = info.width, h = info.height;
  const scale = opts.upscale ? opts.scale : 1;
  if (w * h * scale * scale > MAX_OUT_PIXELS) throw new Error('TOO_LARGE');
  if (info.channels === 1) { // greyscale sources
    const g = rgb; rgb = Buffer.allocUnsafe(w * h * 3);
    for (let i = 0; i < w * h; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g[i];
  }
  let format = opts.format === 'keep' ? (EXT[meta.format] ? meta.format : 'png') : opts.format;
  const maxDim = Math.max(w, h) * scale;
  if ((format === 'webp' && maxDim > 16383) || (format === 'jpeg' && maxDim > 65535)) format = 'png';

  const erase = opts.watermark && shapes.length > 0;
  const split = erase ? (opts.upscale ? 0.15 : 1) : 0;
  const sub = (a, b) => ({ step: async f => { await tick(); if (ctl.cancelled()) throw new Cancelled(); ctl.progress(a + (b - a) * f); } });
  await sub(0, 1).step(0);
  if (erase) await inpaint(models, rgb, w, h, shapes, sub(0, split * 0.97));
  if (opts.upscale) ({ rgb, w, h } = await upscale(models, rgb, w, h, scale, opts.model, sub(split, 0.97)));
  await sub(0.97, 1).step(0);

  let img = sharp(rgb, { raw: { width: w, height: h, channels: 3 }, limitInputPixels: false });
  if (meta.hasAlpha && format !== 'jpeg') {
    const alpha = await sharp(file, READ).rotate().ensureAlpha().extractChannel('alpha').resize(w, h, { fit: 'fill' }).raw({ depth: 'uchar' }).toBuffer();
    img = img.joinChannel(alpha, { raw: { width: w, height: h, channels: 1 } });
  }
  const q = opts.quality;
  if (format === 'jpeg') img = img.jpeg({ quality: q, chromaSubsampling: '4:4:4' });
  else if (format === 'webp') img = img.webp({ quality: q });
  else if (format === 'tiff') img = img.tiff({ compression: 'lzw' });
  else img = img.png({ compressionLevel: 6 });

  const suffix = (erase ? '_clean' : '') + (opts.upscale ? `_${scale}x` : '');
  const dir = opts.outDir || path.join(path.dirname(file), 'Da-xu-ly');
  const out = await reserveOutput(dir, path.parse(file).name + suffix, EXT[format]);
  try { await img.toFile(out); }
  catch (e) { await fs.promises.rm(out, { force: true }); throw e; }
  return { out, w, h, bytes: (await fs.promises.stat(out)).size };
}

async function preview(file, max) {
  const m = await sharp(file, READ).metadata();
  const flip = (m.orientation || 1) >= 5;
  const data = await sharp(file, { ...READ, limitInputPixels: 700e6 }).rotate()
    .resize(max, max, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88, effort: 1 }).toBuffer();
  return { data, w: flip ? m.height : m.width, h: flip ? m.width : m.height };
}

module.exports = { Models, processImage, preview, Cancelled };

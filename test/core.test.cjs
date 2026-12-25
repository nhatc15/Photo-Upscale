const test = require('node:test'), assert = require('node:assert'), path = require('path'), fs = require('fs'), os = require('os');
const sharp = require('sharp');
const { Models, processImage, preview } = require('../src/core.cjs');
const { mapShapes } = require('../src/ui/geometry.js');
const models = new Models(path.join(__dirname, '..', 'models'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anhnet-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const base = { watermark: true, upscale: true, scale: 2, model: 'fast-x4', format: 'keep', quality: 92, outDir: path.join(dir, 'out') };
const ctl = () => { const seen = []; return { seen, cancelled: () => false, progress: p => seen.push(p) }; };
const W = 700, H = 420;
const smooth = (w = W, h = H) => { const b = Buffer.alloc(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; b[i] = 60 + 120 * x / w; b[i + 1] = 90 + 100 * y / h; b[i + 2] = 150; } return b; };
const save = async (name, buf, w = W, h = H, f = s => s.png()) => { const p = path.join(dir, name); await f(sharp(buf, { raw: { width: w, height: h, channels: 3 } })).toFile(p); return p; };
const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

test('removes the mark and leaves other pixels untouched', async () => {
  const clean = smooth(), dirty = Buffer.from(clean), r = { t: 'rect', x: 480, y: 330, w: 180, h: 60 };
  for (let y = 340; y < 380; y++) for (let x = 490; x < 650; x++) if ((x >> 3) % 2) dirty.fill(255, (y * W + x) * 3, (y * W + x) * 3 + 3);
  const file = await save('mark.png', dirty), before = fs.readFileSync(file);
  const res = await processImage(models, { file, shapes: [r], opts: { ...base, upscale: false } }, ctl());
  const out = await sharp(res.out).raw().toBuffer();
  let inside = 0, n = 0, outside = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3; const d = Math.abs(out[i] - clean[i]);
    if (x >= 490 && x < 650 && y >= 340 && y < 380) { inside += d; n++; } else if (x < 460 || y < 310) outside = Math.max(outside, d); }
  assert.ok(inside / n < 6, 'mean error in repaired area ' + inside / n); assert.equal(outside, 0);
  assert.deepEqual(fs.readFileSync(file), before);
});
test('upscale 2x and 4x keep size, content and no tile seams', async () => {
  const src = smooth(), file = await save('up.jpg', src, W, H, s => s.jpeg({ quality: 98 }));
  for (const scale of [2, 4]) {
    const c = ctl(), res = await processImage(models, { file, opts: { ...base, scale } }, c);
    assert.deepEqual([res.w, res.h, path.extname(res.out)], [W * scale, H * scale, '.jpg']);
    assert.ok(mad(await sharp(res.out).resize(W, H).raw().toBuffer(), src) < 4);
    assert.ok(c.seen.every((p, i) => !i || p >= c.seen[i - 1]));
  }
});
test('transparency, greyscale, EXIF rotation, tiny and 16-bit inputs', async () => {
  const o = { ...base, watermark: false };
  const a = path.join(dir, 'a.png'); await sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 0.5 } } }).png().toFile(a);
  let r = await processImage(models, { file: a, opts: o }, ctl()), m = await sharp(r.out).metadata();
  assert.deepEqual([m.width, m.height, m.hasAlpha], [120, 80, true]);
  assert.ok(Math.abs((await sharp(r.out).raw().toBuffer())[3] - 128) <= 1);
  const gr = path.join(dir, 'g.png'); await sharp(smooth(), { raw: { width: W, height: H, channels: 3 } }).greyscale().toColourspace('b-w').png().toFile(gr);
  r = await processImage(models, { file: gr, opts: o }, ctl()); assert.equal(r.w, 1400);
  const e = path.join(dir, 'e.jpg'); await sharp(smooth(80, 50), { raw: { width: 80, height: 50, channels: 3 } }).withMetadata({ orientation: 6 }).jpeg().toFile(e);
  r = await processImage(models, { file: e, opts: o }, ctl()); assert.deepEqual([r.w, r.h], [100, 160]);
  const p = await preview(e, 340); assert.deepEqual([p.w, p.h], [50, 80]);
  const t = path.join(dir, 't.png'); await sharp({ create: { width: 1, height: 1, channels: 3, background: '#123456' } }).png().toFile(t);
  r = await processImage(models, { file: t, shapes: [{ t: 'rect', x: 0, y: 0, w: 1, h: 1 }], opts: base }, ctl()); assert.equal(r.w, 2);
  const s = path.join(dir, 's.png'); await sharp(smooth(64, 64), { raw: { width: 64, height: 64, channels: 3 } }).toColourspace('rgb16').png().toFile(s);
  r = await processImage(models, { file: s, opts: o }, ctl());
  assert.ok(mad(await sharp(r.out).resize(64, 64).toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer(), smooth(64, 64)) < 5);
});
test('never overwrites, reports cancel, rejects broken files', async () => {
  const file = await save('dup.png', smooth(64, 64), 64, 64), o = { ...base, watermark: false };
  const a = await processImage(models, { file, opts: o }, ctl()), b = await processImage(models, { file, opts: o }, ctl());
  assert.notEqual(a.out, b.out);
  await assert.rejects(processImage(models, { file, opts: o }, { cancelled: () => true, progress() {} }), e => e.cancelled);
  const bad = path.join(dir, 'bad.png'); fs.writeFileSync(bad, 'nope'); await assert.rejects(processImage(models, { file: bad, opts: o }, ctl()));
  await assert.rejects(preview(bad, 100));
});
test('large marks and erased strokes are handled', async () => {
  const file = await save('big.png', smooth(1400, 1000), 1400, 1000);
  const shapes = [{ t: 'rect', x: 200, y: 200, w: 900, h: 600 }, { t: 'erase', r: 60, pts: [[300, 300], [500, 500]] }];
  const r = await processImage(models, { file, shapes, opts: { ...base, upscale: false } }, ctl());
  const out = await sharp(r.out).raw().toBuffer(), src = smooth(1400, 1000), i = (400 * 1400 + 400) * 3;
  assert.equal(out[i], src[i]); assert.ok(mad(out, src) < 12);
});
test('marked areas map between image sizes', () => {
  const s = [{ t: 'rect', x: 800, y: 900, w: 150, h: 50 }], a = { w: 1000, h: 1000 }, b = { w: 2000, h: 1500 };
  assert.deepEqual(mapShapes(s, a, b, 'ratio')[0], { t: 'rect', x: 1600, y: 1350, w: 300, h: 75 });
  assert.deepEqual(mapShapes(s, a, b, 'corner')[0], { t: 'rect', x: 1800, y: 1400, w: 150, h: 50 });
});

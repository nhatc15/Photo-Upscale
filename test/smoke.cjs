// Opens the packaged app, removes a mark, upscales the image and checks the saved file.
// Usage: node test/smoke.cjs <path to app executable> [extra app arguments]
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const sharp = require('sharp');
const [exe, ...extra] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anhnet-smoke-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const W = 640, H = 400;
let app, log = '';

(async () => {
  const file = path.join(dir, 'ảnh thử.png');
  await sharp({ create: { width: W, height: H, channels: 3, background: '#4a7fa5' } })
    .composite([{ input: { create: { width: 120, height: 30, channels: 3, background: '#ffffff' } }, left: 490, top: 350 }]).png().toFile(file);
  app = spawn(exe, [...extra, '--remote-debugging-port=9444', '--user-data-dir=' + path.join(dir, 'profile')], { stdio: ['ignore', 'pipe', 'pipe'] });
  app.on('error', e => { log += e; });
  app.stdout.on('data', d => { log += d; }); app.stderr.on('data', d => { log += d; });
  let page;
  for (let i = 0; i < 120 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch('http://127.0.0.1:9444/json')).json()).find(t => t.type === 'page'); } catch { /* starting */ }
  }
  if (!page) throw new Error('window did not open');
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0; const wait = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); wait[m.id]?.(m.result); };
  const ev = async expression => {
    const r = await new Promise(res => { wait[++n] = res; ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  for (let i = 0; i < 20 && await ev('typeof add') !== 'function'; i++) await sleep(300);
  const t0 = Date.now();
  console.log('device', JSON.stringify(await ev('api.device()')), Date.now() - t0, 'ms');
  await ev(`(async () => { await add(await api.expand([${JSON.stringify(file)}])); setShapes(items[0], [{ t: 'rect', x: 480, y: 340, w: 140, h: 50 }]); opts.model = 'fast-x4'; opts.scale = 2; refresh(); $('start').click(); })()`);
  for (let i = 0; i < 360 && await ev('running'); i++) await sleep(500);
  const it = JSON.parse(await ev('JSON.stringify({ status: items[0].status, error: items[0].error, result: items[0].result, text: $("status").textContent })'));
  console.log(JSON.stringify(it));
  if (it.status !== 'done') throw new Error('image was not processed');
  const { data, info } = await sharp(it.result.out).raw().toBuffer({ resolveWithObject: true });
  if (info.width !== W * 2 || info.height !== H * 2) throw new Error('wrong size');
  const p = (365 * 2 * info.width + 550 * 2) * info.channels, got = [...data.subarray(p, p + 3)];
  if (got.some((v, i) => Math.abs(v - [0x4a, 0x7f, 0xa5][i]) > 14)) throw new Error('mark still visible: ' + got);
  console.log('smoke test passed, pixel under mark', got);
  await ev('window.close()').catch(() => {});
})().then(() => 0, e => { console.error('FAILED', e, '\n--- app log ---\n' + log.slice(-3000)); return 1; })
  .then(async code => { await sleep(500); app?.kill(); process.exit(code); });

// Downloads the AI models (./models) and, for Linux, a Node runtime (./runtime). SHA-256 checked.
// Electron on Linux leaks the system glib into the process, which crashes sharp, so there the
// engine runs on a plain Node binary instead of on Electron.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const H = 'https://huggingface.co/', M = {
  'lama.onnx': [H + 'Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx', '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6'],
  'photo-x4.onnx': [H + 'jonathanst29/tinier-upscale-models/resolve/main/realesrgan-x4plus.onnx', '4ed6a45a8185bde6c8d7c7790a6e80e3c5b9f608946f634021068dd0fd0473c8'],
  'fast-x4.onnx': [H + 'jonathanst29/tinier-upscale-models/resolve/main/realesr-general-x4v3.onnx', '924ebad6532777303582d4ce7811849b88869231a3ae7093e0f21200249df8d5'],
  'anime-x4.onnx': [H + 'baker76/upscale-models/resolve/main/RealESRGAN_anime_x4.onnx', '0aa233a2a6089db996ceabcfe217d728fdc14e021253f9480390893b28d493bc'],
};
const NODE = 'v22.24.0', NODE_SUM = 'd97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2';
const dir = path.join(__dirname, '..', 'models'), sha = b => crypto.createHash('sha256').update(b).digest('hex');
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  await Promise.all(Object.entries(M).map(async ([name, [url, sum]]) => {
    const f = path.join(dir, name);
    if (fs.existsSync(f) && sha(fs.readFileSync(f)) === sum) return console.log('ok', name);
    const r = await fetch(url); if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer()); if (sha(b) !== sum) throw new Error(name + ': checksum mismatch');
    fs.writeFileSync(f, b); console.log('downloaded', name);
  }));
  const rt = path.join(__dirname, '..', 'runtime');
  if (process.platform === 'linux' && !fs.existsSync(path.join(rt, 'node'))) {
    const top = `node-${NODE}-linux-x64`, r = await fetch(`https://nodejs.org/dist/${NODE}/${top}.tar.xz`);
    if (!r.ok) throw new Error('node runtime: HTTP ' + r.status);
    const b = Buffer.from(await r.arrayBuffer()); if (sha(b) !== NODE_SUM) throw new Error('node runtime: checksum mismatch');
    fs.mkdirSync(rt, { recursive: true });
    require('child_process').execFileSync('tar', ['-xJ', '-C', rt, '--strip-components=1', top + '/LICENSE', top + '/bin/node'], { input: b });
    if (fs.existsSync(path.join(rt, 'bin/node'))) { fs.renameSync(path.join(rt, 'bin/node'), path.join(rt, 'node')); fs.rmdirSync(path.join(rt, 'bin')); }
    console.log('downloaded node runtime');
  }
})().catch(e => { console.error(e.message); process.exit(1); });

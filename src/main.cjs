const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { fork } = require('child_process');

const EXTS = ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'gif', 'avif'];
const modelDir = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '..', 'models');
// See build/setup.cjs: on Linux the engine needs a Node binary that is not Electron.
const nodeBin = process.platform === 'linux'
  ? path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'), 'runtime', 'node') : process.execPath;
let win, busy = false;

class Engine {
  constructor() { this.seq = 0; this.wait = new Map(); }
  start() {
    if (this.proc) return this.proc;
    const p = this.proc = fork(path.join(__dirname, 'engine.cjs'), [modelDir], {
      execPath: nodeBin, execArgv: [], windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    p.on('message', m => {
      if (m.event === 'progress') return win?.webContents.send('progress', m.id, m.p);
      const w = this.wait.get(m.reply); if (!w) return;
      this.wait.delete(m.reply);
      m.error ? w.reject(new Error(m.error)) : w.resolve(m.ok);
    });
    let gone = false;
    const lost = () => {
      if (gone) return; gone = true;
      if (this.proc === p) this.proc = null;
      for (const w of this.wait.values()) w.reject(new Error('ENGINE_CRASH'));
      this.wait.clear();
    };
    p.on('exit', lost); p.on('error', lost);
    return p;
  }
  send(type, data = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq; this.wait.set(id, { resolve, reject });
      this.start().send({ ...data, type, id });
    });
  }
  stop() { this.proc?.kill(); }
}
const worker = new Engine(), thumbs = new Engine();

const gpuCandidates = process.platform === 'win32' ? ['dml', 'webgpu'] : ['webgpu'];
let deviceReady, gpuOff = false;
function device() {
  return deviceReady ??= (async () => {
    // A broken GPU driver can crash or hang; in both cases restart on the CPU.
    const timer = setTimeout(() => { if (!gpuOff) worker.stop(); }, 60000);
    try { return await worker.send('probe', { candidates: gpuOff ? [] : gpuCandidates }); }
    catch (e) {
      if (gpuOff) throw e;
      gpuOff = true;
      return await worker.send('probe', { candidates: [] });
    } finally { clearTimeout(timer); }
  })();
}

async function expand(paths) {
  const out = [];
  for (const p of paths) {
    try {
      const st = await fs.promises.stat(p);
      if (st.isDirectory()) {
        const names = (await fs.promises.readdir(p, { withFileTypes: true })).filter(d => d.isFile()).map(d => d.name);
        names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        out.push(...names.map(n => path.join(p, n)));
      } else out.push(p);
    } catch { /* vanished file */ }
  }
  return out.filter(p => EXTS.includes(path.extname(p).slice(1).toLowerCase())).map(p => ({ path: p, name: path.basename(p) }));
}

const on = (ch, fn) => ipcMain.handle(ch, (_, ...a) => fn(...a));
on('pickImages', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Chọn ảnh', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Ảnh', extensions: EXTS.flatMap(e => [e, e.toUpperCase()]) }] });
  return expand(r.filePaths);
});
on('pickFolder', async () => expand((await dialog.showOpenDialog(win, { title: 'Chọn thư mục ảnh', properties: ['openDirectory'] })).filePaths));
on('pickOutput', async () => (await dialog.showOpenDialog(win, { title: 'Chọn nơi lưu', properties: ['openDirectory', 'createDirectory'] })).filePaths[0] || null);
on('expand', expand);
on('preview', async (file, max) => { const r = await thumbs.send('preview', { file, max }); return { ...r, data: Buffer.from(r.data, 'base64') }; });
on('device', device);
on('process', async job => {
  await device();
  try { return { ok: await worker.send('process', job) }; }
  catch (e) {
    if (e.message === 'ENGINE_CRASH') { gpuOff = true; deviceReady = null; } // next image runs on the CPU
    return { error: e.message };
  }
});
on('cancel', () => worker.proc?.send({ type: 'cancel' }));
on('reveal', p => shell.showItemInFolder(p));
on('openDir', p => shell.openPath(path.dirname(p)));
on('busy', b => { busy = b; if (!b) win?.setProgressBar(-1); });

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 900, minHeight: 620, title: 'Ảnh Nét', backgroundColor: '#14171a',
    icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('close', e => {
    if (!busy) return;
    const r = dialog.showMessageBoxSync(win, { type: 'question', message: 'Đang xử lý ảnh. Vẫn thoát?', buttons: ['Ở lại', 'Thoát'], defaultId: 0, cancelId: 0 });
    if (r === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.isMinimized() && win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => { worker.stop(); thumbs.stop(); app.quit(); });
}

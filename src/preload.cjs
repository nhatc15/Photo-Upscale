const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = ch => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  pickImages: call('pickImages'), pickFolder: call('pickFolder'), pickOutput: call('pickOutput'),
  expand: call('expand'), preview: call('preview'), process: call('process'), cancel: call('cancel'),
  device: call('device'), reveal: call('reveal'), openDir: call('openDir'), busy: call('busy'),
  pathFor: f => webUtils.getPathForFile(f),
  onProgress: cb => ipcRenderer.on('progress', (_, id, p) => cb(id, p)),
});

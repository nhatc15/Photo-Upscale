// Runs in a separate process so heavy work (or a GPU driver crash) never takes the window down.
const { Models, processImage, preview } = require('./core.cjs');
const models = new Models(process.argv[2]);
let cancelled = false;

const handlers = {
  probe: ({ candidates }) => models.probe(candidates),
  // JSON messages: the engine and Electron may use different V8 versions, so binary IPC is unsafe.
  preview: async ({ file, max }) => { const r = await preview(file, max); return { ...r, data: r.data.toString('base64') }; },
  process: async m => {
    cancelled = false;
    return processImage(models, m, {
      cancelled: () => cancelled,
      progress: p => process.send({ event: 'progress', id: m.itemId, p }),
    });
  },
};
process.on('disconnect', () => process.exit()); // never outlive the app
process.on('message', async m => {
  if (m.type === 'cancel') { cancelled = true; return; }
  try { process.send({ reply: m.id, ok: await handlers[m.type](m) }); }
  catch (e) { process.send({ reply: m.id, error: e.cancelled ? 'CANCELLED' : String(e.message || e) }); }
});

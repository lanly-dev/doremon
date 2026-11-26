// Doremon notification bridge (Windows only).
//
// Neutralino's os.showNotification() cannot report a click, so on Windows the
// app shows its own toast through notify.ps1; clicking that toast activates the
// "doremon:" protocol and brings the existing window back. Other platforms, and
// any failure in the helper, fall back to the built-in notification.

const Notifier = (() => {
  const SCRIPT = { source: 'native/notify.ps1', name: 'notify.ps1' };
  let setup = null;

  // The protocol handler Windows runs on a click is registered against this
  // copy, so it has to live where temp cleanup does not reach.
  const call = (args) =>
    ScriptRunner.run({ source: SCRIPT.source, name: SCRIPT.name, args, durable: true });

  // Base64 keeps titles and bodies off the command line, where quotes and
  // newlines would otherwise have to be escaped twice over.
  function encode(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  // Setup registers the toast identity and the protocol handler once per
  // session. A failure is logged and the built-in notification still works.
  function prepare() {
    if (!setup) {
      setup = Neutralino.app.getProcessId()
        .then((pid) => call(['-Setup', '-ParentPid', pid]))
        .catch((error) => {
          Neutralino.debug.log('Notification setup failed: ' + ((error && error.message) || error), 'WARNING');
        });
    }
    return setup;
  }

  async function show(title, body) {
    if (ScriptRunner.platform() === 'Windows') {
      try {
        await prepare();
        const pid = await Neutralino.app.getProcessId();
        await call(['-Title64', encode(title), '-Body64', encode(body), '-ParentPid', pid]);
        return;
      } catch (error) {
        Neutralino.debug.log('Toast failed, using the built-in notification: ' + ((error && error.message) || error), 'WARNING');
      }
    }
    await Neutralino.os.showNotification(title, body).catch(() => {});
  }

  return { show };
})();

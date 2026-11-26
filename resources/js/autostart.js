// Doremon "Start with Windows" bridge (Windows only).
//
// The Run key cannot be written from the webview, so this follows the same
// pattern as actions.js: run the helper script and read "ON"/"OFF" or
// "OK"/"ERR:...".

const AutoStart = (() => {
  const SCRIPT = { source: 'native/autostart.ps1', name: 'doremon-autostart.ps1' };

  const call = (args) => ScriptRunner.run({ source: SCRIPT.source, name: SCRIPT.name, args });

  // The registry is the source of truth; a missing key or a non-Windows host
  // simply reports false instead of surfacing a startup error.
  async function status() {
    if (ScriptRunner.platform() !== 'Windows') return false;
    const stdout = await call(['-Action', 'status']);
    return stdout.indexOf('ON') !== -1;
  }

  async function set(enabled) {
    if (ScriptRunner.platform() !== 'Windows') {
      throw new Error('Start with Windows is only supported on Windows.');
    }
    if (enabled) {
      const pid = await Neutralino.app.getProcessId();
      await call(['-Action', 'enable', '-ParentPid', pid]);
    } else {
      await call(['-Action', 'disable']);
    }
    return enabled;
  }

  return { status, set };
})();

// Doremon "Start with Windows" bridge (Windows only).
//
// The Run key cannot be written from the webview, so this follows the same
// pattern as actions.js: run the helper script and read "ON"/"OFF" or
// "OK"/"ERR:...".

const AutoStart = (() => {
  const SCRIPT = { source: 'native/autostart.ps1', name: 'doremon-autostart.ps1' };

  const call = (args) => ScriptRunner.run({ source: SCRIPT.source, name: SCRIPT.name, args });

  // The Run key and the Task Manager approval switch are the source of truth;
  // a missing entry or switch, or a non-Windows host, simply reports false
  // instead of surfacing a startup error. Reading also upgrades this copy's old
  // --autostart-less entry, so an older install stops prompting at logon
  // without the user touching the toggle.
  async function status() {
    if (ScriptRunner.platform() !== 'Windows') return false;
    const pid = await Neutralino.app.getProcessId();
    const stdout = await call(['-Action', 'status', '-ParentPid', pid]);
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

  // Fast status read for the paused poll and the toggle direction check. The
  // helper above is authoritative at startup and for changes; this one avoids a
  // PowerShell start on every poll. `reg query` exits with code 1 when the value
  // is missing, so a missing Run value is off and a missing approval value is on.
  // An even first approval byte is on and an odd one is off, like the helper.
  async function statusFast() {
    if (ScriptRunner.platform() !== 'Windows') return false;
    const run = await Neutralino.os.execCommand(
      'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v Doremon'
    );
    if (Number(run.exitCode) !== 0) return false;
    const runLine = String(run.stdOut || '').match(/^\s+Doremon\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/im);
    if (!runLine || !runLine[1].trim()) return false;
    const approved = await Neutralino.os.execCommand(
      'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" /v Doremon'
    );
    if (Number(approved.exitCode) !== 0) return true;
    const match = String(approved.stdOut || '').match(/REG_BINARY\s+([0-9a-fA-F]{2})/);
    if (!match) return true;
    return (parseInt(match[1], 16) & 1) === 0;
  }

  return { status, statusFast, set };
})();

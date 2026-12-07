// Doremon single-instance guard (Windows).
//
// Neutralino starts a new process for every launch, and two monitors would
// fight over the scanner's per-app lock, the tray icon and the pinned-port
// alerts. The running copy records its pid next to its preferences; a later
// launch probes that pid, raises the running window, says why it is closing and
// exits.
//
// Deleting the file on quit keeps the ordinary launch from paying for a probe.
// Only a crashed copy leaves a file behind, and that costs the next launch one
// probe to learn the pid is gone.

const Instance = (() => {
  // Read when used, not when this file loads, so the path is always the one
  // Neutralino injected for this page.
  const pidFile = () => NL_PATH + '/.storage/instance';
  const PROBE = { source: 'native/instance.ps1', name: 'instance.ps1' };
  // notify.ps1 -Raise already finds a Doremon window by pid and shows it.
  const RAISE = { source: 'native/notify.ps1', name: 'notify.ps1' };

  const selfPid = () => Neutralino.app.getProcessId().then(Number).catch(() => 0);

  async function readPid() {
    const raw = await Neutralino.filesystem.readFile(pidFile()).catch(() => '');
    const pid = Number(String(raw).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  }

  // The storage folder is created by the first preference write, which happens
  // after this guard, so a fresh copy may not have one yet.
  async function claim(pid) {
    const folder = NL_PATH + '/.storage';
    const exists = await Neutralino.filesystem.getStats(folder).then(() => true).catch(() => false);
    if (!exists) await Neutralino.filesystem.createDirectory(folder).catch(() => {});
    try {
      await Neutralino.filesystem.writeFile(pidFile(), String(pid));
    } catch (error) {
      // A read-only install still runs; it just cannot guard itself.
      Neutralino.debug.log('Single-instance file not writable: ' + ((error && error.message) || error), 'WARNING');
    }
  }

  async function alive(pid, self) {
    try {
      const verdict = await ScriptRunner.run({
        source: PROBE.source,
        name: PROBE.name,
        args: ['-TargetPid', String(pid), '-SelfPid', String(self)],
      });
      return { running: verdict === 'ALIVE' };
    } catch (error) {
      // A broken probe must not keep Doremon from starting, but the caller
      // reports it instead of letting two monitors start silently.
      const message = (error && error.message) || String(error);
      Neutralino.debug.log('Single-instance probe failed: ' + message, 'WARNING');
      return { running: false, error: message };
    }
  }

  async function reveal(pid) {
    try {
      await ScriptRunner.run({ source: RAISE.source, name: RAISE.name, args: ['-Raise', 'doremon:show/' + pid] });
    } catch (error) {
      // The running copy may still be creating its window; it appears anyway.
      Neutralino.debug.log('Could not raise the running window: ' + ((error && error.message) || error), 'WARNING');
    }
  }

  async function prompt(message) {
    try {
      await Neutralino.os.showMessageBox('Doremon', message, 'OK', 'INFO');
    } catch (error) {
      Neutralino.debug.log('Could not show the single-instance prompt: ' + ((error && error.message) || error), 'WARNING');
    }
  }

  async function guard() {
    if (ScriptRunner.platform() !== 'Windows') return { role: 'primary' };
    const self = await selfPid();
    if (!self) return { role: 'primary' };

    const saved = await readPid();
    let error = '';
    // A watchdog reload keeps the process id, so an equal pid means this copy.
    if (saved && saved !== self) {
      const probe = await alive(saved, self);
      if (probe.running) {
        // The Run key's --autostart marker keeps a logon start quiet; a manual
        // start still gets the prompt, even when it also passes --window-hidden.
        if (!NL_ARGS.includes('--autostart')) {
          // The duplicate's own window is only a flash behind the running one.
          await Neutralino.window.hide().catch(() => {});
          // One attempt to show the running window, then the prompt regardless:
          // the user is told why this launch is closing.
          await reveal(saved);
          await prompt('Doremon is already running.');
        }
        return { role: 'secondary' };
      }
      error = probe.error || '';
    }
    await claim(self);
    return { role: 'primary', error };
  }

  async function release() {
    const self = await selfPid();
    if (self && (await readPid()) === self) {
      await Neutralino.filesystem.remove(pidFile()).catch(() => {});
    }
  }

  return { guard, release };
})();

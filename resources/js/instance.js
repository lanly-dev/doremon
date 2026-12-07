// Doremon single-instance guard (Windows).
//
// Neutralino starts a new process for every launch, and two monitors would
// fight over the scanner's per-app lock, the tray icon and the pinned-port
// alerts. The running copy records its pid next to its preferences; a later
// launch probes that pid, asks the running window to show itself and exits.
//
// Deleting the file on quit keeps the ordinary launch free of native calls.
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
      return verdict === 'ALIVE';
    } catch (error) {
      // A broken probe must not keep Doremon from starting.
      Neutralino.debug.log('Single-instance probe failed: ' + ((error && error.message) || error), 'WARNING');
      return false;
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

  // A start from the autostart entry belongs in the tray, so it must not pull a
  // window open at logon just because a copy is already running.
  const quietStart = () => typeof NL_ARGS !== 'undefined' && NL_ARGS.includes('--window-hidden');

  async function guard() {
    if (ScriptRunner.platform() !== 'Windows') return 'primary';
    const self = await selfPid();
    if (!self) return 'primary';

    const saved = await readPid();
    // A watchdog reload keeps the process id, so an equal pid means this copy.
    if (saved && saved !== self && (await alive(saved, self))) {
      if (!quietStart()) await reveal(saved);
      return 'secondary';
    }
    await claim(self);
    return 'primary';
  }

  async function release() {
    const self = await selfPid();
    if (self && (await readPid()) === self) {
      await Neutralino.filesystem.remove(pidFile()).catch(() => {});
    }
  }

  return { guard, release };
})();

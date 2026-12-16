// Doremon scanner bridge.
//
// Neutralino has no process/port enumeration API, so Doremon runs one
// long-lived helper process (PowerShell on Windows, sh elsewhere) that emits a
// snapshot as tab-separated lines every interval. Spawning the helper once
// avoids paying interpreter start-up cost on every refresh.

const Scanner = (() => {
  const SCRIPTS = {
    Windows: { source: 'native/scanner.ps1', name: 'doremon-scanner.ps1' },
    Darwin: { source: 'native/scanner.sh', name: 'doremon-scanner.sh' },
    Linux: { source: 'native/scanner.sh', name: 'doremon-scanner.sh' },
  };

  const script = () => SCRIPTS[ScriptRunner.platform()] || SCRIPTS.Linux;

  const handlers = {
    snapshot: () => {},
    status: () => {},
    error: () => {},
  };

  let proc = null;
  let buffer = '';
  let partial = null;
  let interval = 2000;
  let restartTimer = null;
  let restartAttempts = 0;
  let stopRequested = false;
  let parentPid = 0;

  function fail(message) {
    handlers.error(message);
  }

  function buildCommand(scriptPath, intervalMs) {
    const args = ScriptRunner.platform() === 'Windows'
      ? ['-Interval', intervalMs, '-Parent', parentPid]
      : [intervalMs, parentPid];
    return ScriptRunner.command(scriptPath, args);
  }

  // The helper exits on its own if this process disappears (e.g. the app is
  // force-killed), so it can never linger in the background.
  async function resolveParentPid() {
    if (parentPid) return parentPid;
    try {
      parentPid = Number(await Neutralino.app.getProcessId()) || 0;
    } catch (error) {
      parentPid = 0;
    }
    return parentPid;
  }

  function handleLine(line) {
    if (!line) return;
    const tab = line.indexOf('\t');
    const tag = tab === -1 ? line : line.slice(0, tab);

    if (tag === 'BEGIN') {
      const fields = line.split('\t');
      partial = {
        ts: Number(fields[1]) || Date.now(),
        cores: Number(fields[2]) || 1,
        processes: [],
        sockets: [],
        icons: {},
        sources: null,
        autostart: null,
      };
      return;
    }

    if (!partial) return;

    if (tag === 'P') {
      const f = line.split('\t');
      partial.processes.push({
        pid: Number(f[1]) || 0,
        name: f[2] || 'unknown',
        cpuSeconds: Number(f[3]) || 0,
        mem: Number(f[4]) || 0,
        threads: Number(f[5]) || 0,
        title: f[6] || '',
        description: f[7] || '',
        company: f[8] || '',
        path: f[9] || '',
        privateBytes: Number(f[10]) || 0,
        handles: Number(f[11]) || 0,
        gdi: Number(f[12]) || 0,
        user: Number(f[13]) || 0,
        ppid: Number(f[14]) || 0,
      });
      return;
    }

    // App icons: one base64 PNG per executable path, sent once per scanner run.
    if (tag === 'I') {
      const f = line.split('\t');
      if (f[1] && f[2]) partial.icons[f[1]] = f[2];
      return;
    }

    if (tag === 'L') {
      const f = line.split('\t');
      partial.sockets.push({
        proto: (f[1] || 'tcp').toLowerCase(),
        addr: f[2] || '',
        port: Number(f[3]) || 0,
        state: f[4] || '',
        pid: Number(f[5]) || 0,
      });
      return;
    }

    // Which enumeration pass produced the rows: `native`/`fallback` per pass on
    // Windows, `ps` plus the socket tool on POSIX.
    if (tag === 'M') {
      const f = line.split('\t');
      partial.sources = { processes: f[1] || '', sockets: f[2] || '' };
      return;
    }

    // The Windows helper reports whether Doremon's own Run entry is allowed to
    // start, so the tray tick follows Task Manager. POSIX helpers send no A.
    if (tag === 'A') {
      const f = line.split('\t');
      if (f[1] === '0' || f[1] === '1') partial.autostart = f[1] === '1';
      return;
    }

    if (tag === 'END') {
      const snapshot = partial;
      partial = null;
      snapshot.endedAt = Number(line.split('\t')[1]) || Date.now();
      restartAttempts = 0;
      handlers.snapshot(snapshot);
    }
  }

  function consume() {
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      handleLine(line);
    }
  }

  function scheduleRestart() {
    clearTimeout(restartTimer);
    restartAttempts += 1;
    if (restartAttempts > 4) {
      handlers.status('error');
      fail('Scanner stopped unexpectedly and could not be restarted. Use Retry to start it again.');
      return;
    }
    fail('Scanner exited unexpectedly — restarting (attempt ' + restartAttempts + ' of 4)…');
    restartTimer = setTimeout(() => {
      start(interval);
    }, 1200 * restartAttempts);
  }

  async function start(intervalMs) {
    clearTimeout(restartTimer);
    if (proc) await stop({ silent: true });
    interval = intervalMs || interval;
    stopRequested = false;
    buffer = '';
    partial = null;
    handlers.status('starting');

    try {
      const plan = script();
      const scriptPath = await ScriptRunner.path(plan.source, plan.name);
      await resolveParentPid();
      const command = buildCommand(scriptPath, interval);
      proc = await Neutralino.os.spawnProcess(command);
      if (!proc) throw new Error('Could not start the scanner process');
      handlers.status('running', { command, pid: proc.pid });
    } catch (error) {
      proc = null;
      handlers.status('error');
      fail((error && error.message) || String(error));
    }
  }

  async function stop(options) {
    const silent = options && options.silent;
    const running = proc;
    proc = null;
    buffer = '';
    partial = null;
    stopRequested = true;
    clearTimeout(restartTimer);
    if (!silent) handlers.status('paused');
    if (!running) return;
    try {
      await Neutralino.os.updateSpawnedProcess(running.id, 'exit');
    } catch (error) {
      Neutralino.debug.log('Scanner stop failed: ' + ((error && error.message) || error), 'WARNING');
    }
  }

  function init(options) {
    Object.assign(handlers, options || {});

    // A reload throws away this module's process handle but leaves the spawned
    // helper running. Ask it to exit on unload; the helper's own per-app lock
    // makes the next page's scanner take over even if this call cannot finish.
    window.addEventListener('pagehide', () => {
      stop({ silent: true }).catch(() => {});
    });

    Neutralino.events.on('spawnedProcess', (event) => {
      const detail = event.detail || {};
      if (!proc || detail.id !== proc.id) return;

      if (detail.action === 'stdOut') {
        buffer += detail.data || '';
        consume();
        return;
      }

      if (detail.action === 'stdErr') {
        const text = String(detail.data || '').trim();
        if (text) Neutralino.debug.log('Scanner stderr: ' + text, 'WARNING');
        return;
      }

      if (detail.action === 'exit') {
        if (stopRequested) return;
        proc = null;
        scheduleRestart();
      }
    });
  }

  return { init, start, stop };
})();

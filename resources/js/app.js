// Doremon UI and monitoring logic.
//
// Everything here runs in the app window (the Neutralino webview). Snapshots
// arrive from scanner.js; this file diffs them to detect ports opening and
// closing, works out per-process CPU, and paints the three views.

(() => {
  const $ = (id) => document.getElementById(id);

  // Neutralino only accepts storage keys matching ^[a-zA-Z-_0-9]{1,50}$, so the
  // old dotted key was rejected on every read and write: settings, pins and
  // alerts never persisted. Keep this key dot-free.
  const PREFS_KEY = 'doremon-prefs';
  const EVENT_LIMIT = 500;
  const EVENT_RENDER_LIMIT = 300;
  const ALERT_LIMIT = 100;
  const ALERT_KINDS = new Set(['group', 'port', 'system', 'unknown']);
  // A group row follows its count on every snapshot. Coalesce those saves so
  // the file is written at most this often; events and user actions still save
  // at once, and quit, hide and unload flush what is pending.
  const PREFS_SAVE_DELAY_MS = 10000;
  // A group alert toasts once; a later bounce of up to this many instances off
  // that count stays silent, and only a bigger change earns another toast.
  const GROUP_TOAST_STEP = 5;
  // Points kept for the count graph on an expanded group alert.
  const GROUP_SAMPLE_LIMIT = 120;
  // A steady count still gets a point this often, so the graph keeps moving
  // while the level holds.
  const GROUP_SAMPLE_HEARTBEAT_MS = 60000;
  // Distinct executable paths kept per group for the alert source line.
  const GROUP_SOURCE_LIMIT = 12;
  // The tray status line includes live counts, which change almost every
  // snapshot. Rebuilding the native menu that often is wasteful and can pile
  // up native tray work, so refresh the counts at most this often; state changes
  // such as pause, alerts or pin counts still apply immediately.
  const TRAY_STATUS_REFRESH_MS = 30000;
  // A lost tray icon is repaired by native/tray.ps1. Window show and focus can
  // fire together; skip a repeat focus check for this long after one has run.
  const TRAY_CHECK_MIN_MS = 10000;
  // A tick gap this long means the machine slept or the page was frozen. The
  // shell can drop tray icons on wake, so check the icon when the page resumes.
  const TRAY_WAKE_GAP_MS = 5000;
  // While monitoring is paused the scanner is stopped, so read the Run entry
  // and approval switch on this cadence to keep the tray tick current.
  const AUTOSTART_POLL_MS = 2000;
  // Neutralino's webview client does not reconnect after its WebSocket drops.
  // The native tray keeps running, but tray clicks travel over that socket, so
  // a stale client looks alive and silently ignores "Open Doremon". Probe a
  // cheap native call and reload the window if the bridge stops answering.
  const BRIDGE_CHECK_MS = 30000;
  const BRIDGE_TIMEOUT_MS = 10000;
  const RECONNECT_MIN_MS = 60000;
  // Where the watchdog parks its findings until a live bridge can write them to
  // the log file; see reportBridgeFailure().
  const WATCHDOG_KEY = 'doremon.watchdog';
  const STATUS_HINT = 'Close the window to keep monitoring from the tray.';
  // A filtered table with fewer rows than this gets a clear-filter hint under
  // the last row; a longer list relies on the footer count.
  const SHORT_LIST_ROWS = 8;
  const isWindows = () => typeof NL_OS !== 'undefined' && NL_OS === 'Windows';

  // Windows will not let an unelevated process read the image path of protected
  // system processes, so those groups get a built-in description instead of the
  // publisher/file details the scanner reads from the executable. Keys are
  // lower-case process names, without .exe.
  // Windows gives a Store app its window through ApplicationFrameHost.exe. The
  // window title is that app's name, so the row name carries a Store app label
  // instead of leaving a bare title next to the host's name.
  const STORE_HOSTS = new Set(['applicationframehost']);

  const GROUP_HINTS = {
    svchost: 'Windows service host — many instances are normal',
    services: 'Windows Service Control Manager',
    lsass: 'Windows security and sign-in',
    csrss: 'Windows subsystem process',
    wininit: 'Windows start-up application',
    winlogon: 'Windows sign-in and lock screen',
    smss: 'Windows session manager',
    dwm: 'Desktop Window Manager',
    fontdrvhost: 'Windows font driver host',
    searchindexer: 'Windows Search indexer',
    msmpeng: 'Microsoft Defender antivirus engine',
    system: 'Windows kernel and drivers',
    idle: 'Windows idle process',
    registry: 'Windows registry process',
    memcompression: 'Windows memory compression',
    'secure system': 'Windows security process',
    msedgewebview2: 'Microsoft Edge WebView2 — embedded browser used by apps',
    chrome: 'Google Chrome browser',
    msedge: 'Microsoft Edge browser',
    node: 'Node.js runtime',
    explorer: 'Windows File Explorer and desktop',
    conhost: 'Console Window Host',
    applicationframehost: 'Windows app window host',
    runtimebroker: 'Windows app permissions broker',
    sihost: 'Windows shell infrastructure host',
    taskhostw: 'Windows task host',
    ctfmon: 'Windows text input service',
    textinputhost: 'Windows text input host',
    startmenuexperiencehost: 'Windows Start menu',
    shellexperiencehost: 'Windows shell experience host',
    powershell: 'Windows PowerShell',
    cmd: 'Windows Command Processor',
    code: 'Visual Studio Code editor',
    windowsterminal: 'Windows Terminal',
  };

  const state = {
    tab: 'ports',
    query: '',
    pidFilter: null,
    // Executable name an Apps row put in view. Processes only, session only.
    nameFilter: null,
    // Executable path -> base64 PNG from the scanner. Session only: the files
    // change rarely and the rows are rebuilt every snapshot.
    icons: new Map(),
    showAllSockets: false,
    pinOnly: false,
    unknownOnly: false,
    // Opt-in: alert when a process with no publisher, description or built-in
    // explanation starts listening. Off by default.
    alertUnknown: false,
    // Processes "Show" filter: all, apps, background or windows. A title makes
    // a row an app; otherwise the path decides between Windows and background.
    procCategory: 'all',
    // "Hide UDP churn" keeps UDP opens/closes out of the log; pinned ports are
    // exempt and the Activity header reports the tally.
    hideUdp: false,
    hiddenUdp: 0,
    // Pinned ports: proto|port -> { proto, port, up }. `up` stays null until the
    // first snapshot, so launching the app never alerts about existing ports.
    pinned: new Map(),
    paused: false,
    interval: 2000,
    cores: 1,
    processes: [],
    sockets: [],
    listeners: new Map(),
    prevCpu: new Map(),
    prevTs: 0,
    // Activity log, newest first. The newest EVENT_LIMIT entries persist in
    // preferences; eventSeq labels rows for this session only.
    events: [],
    eventSeq: 0,
    eventCount: 0,
    // Group, pinned-port and unknown-listener alerts, newest first. `read`
    // drives the tab count and the red tray icon; opening the Alerts tab in a
    // visible window marks them all read.
    alerts: [],
    // Group key of the alert whose count graph is open; one at a time.
    openAlert: null,
    // Memory profile: one target at a time, samples kept for the session only.
    profile: {
      target: null,
      running: false,
      status: 'ready',
      durationMin: 10,
      savedMinutes: 10,
      oneDay: false,
      // Duration and snapshot interval captured at Start, so editing the
      // controls after a run does not change how its samples are drawn.
      runMinutes: 0,
      runInterval: 0,
      endsAt: 0,
      nextSampleAt: 0,
      samples: [],
    },
    unreadAlerts: 0,
    // The native window's visibility. WebView2 reports the page as visible even
    // while the window sits in the tray, so alert read state uses this instead.
    windowVisible: false,
    lastSnapshotAt: 0,
    // Page-load time, so a first snapshot is only called missing after the
    // same grace period that marks later snapshots stale.
    startedAt: Date.now(),
    // Which passes produced the last snapshot (the scanner's M line); null when
    // the helper does not report it.
    snapshotSources: null,
    // Processes suspended from this app. Windows does not expose a reliable
    // "is suspended" flag, so the app remembers what it changed this session.
    suspended: new Set(),
    // Process-name groups the user expanded; every group starts collapsed.
    expandedGroups: new Set(),
    // A name with more than this many instances gets one alert row that follows
    // the count. 0 turns the check off.
    groupLimit: 50,
    // Windows Run-key registration (tray toggle). Read back from the registry
    // at start-up, so an entry removed by hand also unticks the menu item.
    autostart: false,
    autostartBusy: false,
    // Paused-monitor poll for the Run entry and approval switch; the scanner's
    // A line covers the running case.
    autostartPoll: null,
    autostartPollBusy: false,
    sort: {
      ports: { key: 'port', dir: 1 },
      processes: { key: 'cpuPct', dir: -1 },
      apps: { key: 'mem', dir: -1 },
    },
    traySignature: '',
    trayShape: '',
    trayUpdatedAt: 0,
    trayBusy: false,
    trayPending: false,
    trayChecked: false,
    explorerPids: '',
    hintTimer: null,
    scanner: { state: 'starting', detail: '' },
  };

  /* ---------------------------------------------------------------- helpers */

  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }

  function fmtPct(value) {
    const n = Number(value) || 0;
    if (n >= 100) return n.toFixed(0) + '%';
    if (n >= 10) return n.toFixed(1) + '%';
    return n.toFixed(2) + '%';
  }

  function fmtAge(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 10) return 'just now';
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + String(m % 60).padStart(2, '0') + 'm';
    const d = Math.floor(h / 24);
    return d + 'd ' + String(h % 24).padStart(2, '0') + 'h';
  }

  function fmtClock(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
  }

  const normalState = (socket) => String(socket.state || '').toLowerCase();

  // A socket counts as a "port" when something is listening / bound to it.
  // Established connections churn constantly, so they never raise port events.
  const isMonitored = (socket) => socket.proto === 'udp' || normalState(socket) === 'listen' || normalState(socket) === 'bound';

  const matchesQuery = (haystack) => !state.query || String(haystack).toLowerCase().includes(state.query);

  const pinKey = (proto, port) => String(proto).toLowerCase() + '|' + port;

  const isPinned = (proto, port) => state.pinned.has(pinKey(proto, port));

  // UDP churn is the noisy part of the log; TCP and pinned-port events always pass.
  const hidesEvent = (entry) => state.hideUdp && entry.proto === 'udp' && !isPinned(entry.proto, entry.port);

  function togglePin(proto, port) {
    const key = pinKey(proto, port);
    const label = String(proto).toUpperCase() + ' :' + port;
    if (state.pinned.has(key)) {
      state.pinned.delete(key);
      flashStatus('Unpinned ' + label);
    } else {
      state.pinned.set(key, { proto: String(proto).toLowerCase(), port, up: null });
      flashStatus('Pinned ' + label);
    }
    savePrefs();
    render();
  }

  // Alerts compare the port's net state between snapshots rather than individual
  // sockets, so a process restart (close + open in one tick) stays quiet.
  function evaluatePinned(listeners) {
    for (const entry of state.pinned.values()) {
      let owner = null;
      for (const record of listeners.values()) {
        if (record.proto !== entry.proto || record.port !== entry.port) continue;
        if (!owner) owner = record;
      }
      const up = Boolean(owner);
      if (entry.up !== null && entry.up !== up) notifyPinned(entry, up, owner);
      entry.up = up;
    }
  }

  function notifyPinned(entry, up, owner) {
    const label = 'Port ' + entry.port + ' (' + entry.proto.toUpperCase() + ')';
    const who = owner && owner.name && owner.name !== 'unknown' ? ' — ' + owner.name + ' (' + owner.pid + ')' : '';
    const title = up ? 'Pinned port opened' : 'Pinned port closed';
    const body = up ? label + ' is listening' + who : label + ' is no longer listening';
    flashStatus(title.replace('Pinned port', 'Pinned') + ': ' + body);
    Notifier.show(title, body);
    recordAlert('port', title, body);
  }

  // New listeners owned by an unknown process. The check uses the same test as
  // the Unknown filter and is opt-in. Like pinned ports, the first snapshot
  // only sets the baseline, so listeners already open at launch stay quiet.
  // New ports for one PID in the same snapshot make one alert.
  function checkUnknownListeners(opened, groups) {
    if (!state.alertUnknown || !opened.length) return;
    const groupByName = new Map();
    for (const group of groups) groupByName.set(group.name, group);
    const byPid = new Map();
    for (const record of opened) {
      const group = groupByName.get(record.name);
      if (!group || !isUnknownGroup(group)) continue;
      let entry = byPid.get(record.pid);
      if (!entry) {
        entry = { group, pid: record.pid, records: [] };
        byPid.set(record.pid, entry);
      }
      entry.records.push(record);
    }
    for (const { group, pid, records } of byPid.values()) {
      const list = records
        .sort((a, b) => a.proto.localeCompare(b.proto) || a.port - b.port)
        .map((record) => record.proto.toUpperCase() + ' :' + record.port)
        .join(', ');
      const proc = state.processes.find((item) => item.pid === pid);
      const title = 'Unknown listener: ' + group.name;
      const body = 'Listening on ' + list + ' · PID ' + pid + ' · ' + ((proc && proc.path) || 'path unavailable');
      flashStatus(title + ' on ' + list);
      Notifier.show(title, body);
      recordAlert('unknown', title, body);
    }
  }

  /* -------------------------------------------------------------- snapshots */

  function buildSnapshot(snapshot) {
    const ts = snapshot.endedAt || snapshot.ts || Date.now();
    const cores = snapshot.cores || state.cores || 1;
    state.cores = cores;

    // An icon arrives once per executable path; the image stays in memory for
    // the session.
    if (snapshot.icons) {
      for (const path of Object.keys(snapshot.icons)) state.icons.set(path, snapshot.icons[path]);
    }

    const dt = state.prevTs ? (ts - state.prevTs) / 1000 : 0;
    const nameByPid = new Map();
    for (const proc of snapshot.processes) nameByPid.set(proc.pid, proc.name);

    // Per-process CPU comes from the cumulative CPU seconds reported by the
    // scanner: the delta over wall-clock time, normalised by core count.
    const processes = snapshot.processes.map((proc) => {
      const previous = state.prevCpu.get(proc.pid);
      let cpuPct = 0;
      if (dt > 0.05 && typeof previous === 'number') {
        const delta = proc.cpuSeconds - previous;
        if (delta > 0) cpuPct = Math.min((delta / dt) / cores * 100, 100 * cores);
      }
      return Object.assign({}, proc, { cpuPct });
    });

    const prevCpu = new Map();
    for (const proc of snapshot.processes) prevCpu.set(proc.pid, proc.cpuSeconds);
    state.prevCpu = prevCpu;
    state.prevTs = ts;

    // Diff the listener set to learn which ports opened and closed.
    const nextListeners = new Map();
    const opened = [];
    for (const socket of snapshot.sockets) {
      if (!isMonitored(socket)) continue;
      const key = socket.proto + '|' + socket.port + '|' + socket.pid;
      let record = nextListeners.get(key);
      if (!record) {
        const previous = state.listeners.get(key);
        record = {
          key,
          proto: socket.proto,
          port: socket.port,
          pid: socket.pid,
          state: normalState(socket) === 'listen' ? 'Listen' : socket.state,
          name: nameByPid.get(socket.pid) || (previous && previous.name) || 'unknown',
          addrs: [],
          openedAt: previous ? previous.openedAt : ts,
        };
        nextListeners.set(key, record);
        if (!previous) opened.push(record);
      }
      if (socket.addr && record.addrs.indexOf(socket.addr) === -1) record.addrs.push(socket.addr);
    }

    const closed = [];
    for (const [key, record] of state.listeners) {
      if (!nextListeners.has(key)) closed.push(record);
    }

    const portsByPid = new Map();
    for (const record of nextListeners.values()) portsByPid.set(record.pid, (portsByPid.get(record.pid) || 0) + 1);

    const connsByPid = new Map();
    let connTotal = 0;
    for (const socket of snapshot.sockets) {
      if (normalState(socket) !== 'established') continue;
      connTotal += 1;
      connsByPid.set(socket.pid, (connsByPid.get(socket.pid) || 0) + 1);
    }

    for (const proc of processes) {
      proc.portCount = portsByPid.get(proc.pid) || 0;
      proc.connCount = connsByPid.get(proc.pid) || 0;
    }

    for (const pid of state.suspended) {
      if (!nameByPid.has(pid)) state.suspended.delete(pid);
    }

    state.listeners = nextListeners;
    state.sockets = snapshot.sockets;
    state.processes = processes;
    state.connTotal = connTotal;
    state.lastSnapshotAt = Date.now();
    state.snapshotSources = snapshot.sources || null;

    // An Explorer restart can drop the tray icon; Neutralino cannot add it
    // again, so repair it when Explorer's pid changes. The Windows scanner
    // reports process names without ".exe" ("explorer"), so accept both forms.
    // The first snapshots also retry the start-up check until the helper
    // succeeds.
    const explorerPids = processes
      .filter((proc) => {
        const name = String(proc.name || '').toLowerCase();
        return name === 'explorer' || name === 'explorer.exe';
      })
      .map((proc) => proc.pid)
      .sort((a, b) => a - b)
      .join(',');
    if (explorerPids) {
      if (state.explorerPids && state.explorerPids !== explorerPids) ensureTrayIcon(true);
      state.explorerPids = explorerPids;
    }
    if (!state.trayChecked) ensureTrayIcon(true);

    sampleProfile(Date.now());

    // The scanner reads Doremon's Run entry and the Task Manager approval
    // switch on every snapshot, so the tray tick follows a change made outside
    // the app. POSIX snapshots carry no autostart field.
    if (typeof snapshot.autostart === 'boolean' && state.autostart !== snapshot.autostart) {
      state.autostart = snapshot.autostart;
    }

    evaluatePinned(nextListeners);

    // The first snapshot sets the listener baseline, so restored events are
    // not mixed with an open event for every port already listening at launch.
    if (state.loggedFirstSnapshot) {
      const closedAdded = recordEvents(closed, 'closed', ts);
      const openedAdded = recordEvents(opened, 'opened', ts);
      if (closedAdded || openedAdded) savePrefs();
    }

    const groups = processGroups(processes, state.sort.processes);
    checkGroupLimits(groups, { pruneMissing: true });
    if (state.loggedFirstSnapshot) checkUnknownListeners(opened, groups);

    if (!state.loggedFirstSnapshot) {
      state.loggedFirstSnapshot = true;
      Neutralino.debug.log(
        'First snapshot: ' + processes.length + ' processes, ' + snapshot.sockets.length + ' sockets, ' + nextListeners.size + ' listeners, ' + cores + ' cores',
        'INFO'
      );
    }

    render();
    if (state.tab === 'profile' && !state.profile.running) updateProfileTargetLabel();
  }

  function recordEvents(records, kind, ts) {
    if (!records.length) return false;
    state.eventCount += records.length;
    const visible = records.filter((record) => !hidesEvent(record));
    state.hiddenUdp += records.length - visible.length;
    if (!visible.length) return false;
    const entries = visible.map((record) => ({
      id: ++state.eventSeq,
      ts,
      kind,
      proto: record.proto,
      port: record.port,
      pid: record.pid,
      name: record.name,
      addr: record.addrs.join(', '),
    }));
    state.events = entries.reverse().concat(state.events);
    if (state.events.length > EVENT_LIMIT) state.events.length = EVENT_LIMIT;
    return true;
  }

  /* ----------------------------------------------------------------- render */

  // Each renderer stores its total on its own panel; a shared active-panel slot
  // would let the last renderer overwrite a panel it does not own.
  function setRowTotal(panelId, total) {
    const panel = $(panelId);
    if (panel) panel.dataset.rowTotal = String(total);
  }

  // Which filters apply to the open table: the search and PID chip to every
  // table, the name chip, Show and Unknown to Processes, Pinned to Ports. All
  // sockets only widens the Ports scope, so it does not count.
  function hasActiveFilter() {
    if (state.query || state.pidFilter != null) return true;
    if (state.tab === 'ports') return state.pinOnly;
    if (state.tab === 'processes') {
      return Boolean(state.nameFilter) || state.procCategory !== 'all' || state.unknownOnly;
    }
    return false;
  }

  function clearFilters() {
    state.query = '';
    state.pidFilter = null;
    state.nameFilter = null;
    state.procCategory = 'all';
    state.unknownOnly = false;
    state.pinOnly = false;
    $('search').value = '';
    $('procCategory').value = 'all';
    $('unknownOnly').checked = false;
    $('pinOnly').checked = false;
    renderFilterChips();
    savePrefs();
    render();
  }

  // The footer shows the rows the open table displays after filters, and the
  // rows it holds without them. An expanded process group adds one row per
  // member. Activity and Alerts are lists, so they show a plain count.
  function updateRowCount() {
    const panel = document.querySelector('.panel.is-active');
    const out = $('statusRows');
    if (!panel || !out) return;
    if (panel.id === 'panel-profile') {
      out.textContent = '';
      return;
    }
    const body = panel.querySelector('tbody');
    const rows = body ? body.querySelectorAll('tr').length : panel.querySelectorAll('ul > li').length;
    const stored = Number(panel.dataset.rowTotal);
    const all = Number.isFinite(stored) ? Math.max(stored, rows) : rows;
    const unit = all === 1 ? ' row' : ' rows';
    out.textContent = all > rows ? rows + ' of ' + all + unit : all + unit;

    const filtered = hasActiveFilter();
    const clear = panel.querySelector('[data-filter-clear]');
    if (clear) clear.classList.toggle('hidden', !filtered);
    const hint = panel.querySelector('[data-filter-hint]');
    if (hint) hint.classList.toggle('hidden', !(filtered && rows > 0 && rows < SHORT_LIST_ROWS));
  }

  function render() {
    renderStats();
    renderPorts();
    renderProcesses();
    renderApps();
    renderActivity();
    renderAlerts();
    updateRowCount();
    renderHealth();
    updateTray();
  }

  function renderStats() {
    $('statProcs').textContent = state.processes.length ? String(state.processes.length) : '—';
    $('statPorts').textContent = state.listeners.size ? String(state.listeners.size) : '0';
    $('statConns').textContent = state.sockets.length ? String(state.connTotal) : '—';

    const cpu = state.processes.reduce((sum, proc) => sum + (proc.cpuPct || 0), 0);
    $('statCpu').textContent = state.processes.length ? fmtPct(cpu) : '—';

    const mem = state.processes.reduce((sum, proc) => sum + (proc.mem || 0), 0);
    $('statMem').textContent = state.processes.length ? fmtBytes(mem) : '—';

    $('statEvents').textContent = String(state.eventCount);

    const pinnedDown = Array.from(state.pinned.values()).filter((entry) => entry.up === false).length;
    $('pinOnlyLabel').textContent = state.pinned.size
      ? 'Pinned (' + state.pinned.size + (pinnedDown ? ' · ' + pinnedDown + ' down' : '') + ')'
      : 'Pinned';

    $('tabCountPorts').textContent = String(state.listeners.size);
    $('tabCountProcs').textContent = String(state.processes.length);
    $('tabCountEvents').textContent = String(state.events.length);
    $('tabCountAlerts').textContent = state.unreadAlerts > 99 ? '99+' : String(state.unreadAlerts);
    $('tabCountAlerts').classList.toggle('is-new', state.unreadAlerts > 0);
    fitStatValues();
  }

  // A narrow window can squeeze a stat card until its value wraps. Shrink the
  // value until it fits on one line, down to a readable floor; past the floor it
  // may wrap.
  const STAT_FONT_FLOOR = 9;
  function fitStatValues() {
    document.querySelectorAll('.stat-value').forEach((el) => {
      el.style.fontSize = '';
      el.style.whiteSpace = 'nowrap';
      const available = el.clientWidth;
      let size = parseFloat(getComputedStyle(el).fontSize) || 13;
      while (el.scrollWidth > available && size > STAT_FONT_FLOOR) {
        size -= 1;
        el.style.fontSize = size + 'px';
      }
      el.style.whiteSpace = '';
    });
  }

  function portRows() {
    const now = Date.now();
    let rows;
    if (state.showAllSockets) {
      const nameByPid = new Map(state.processes.map((proc) => [proc.pid, proc.name]));
      rows = state.sockets.map((socket) => ({
        key: socket.proto + '|' + socket.port + '|' + socket.pid + '|' + socket.addr,
        proto: socket.proto,
        port: socket.port,
        state: socket.state || '—',
        addr: socket.addr || '—',
        pid: socket.pid,
        name: nameByPid.get(socket.pid) || 'unknown',
        monitored: isMonitored(socket),
        openAt: null,
        age: '',
      }));
    } else {
      rows = Array.from(state.listeners.values()).map((record) => ({
        key: record.key,
        proto: record.proto,
        port: record.port,
        state: record.state || '—',
        addr: record.addrs.join(', ') || '—',
        pid: record.pid,
        name: record.name,
        monitored: true,
        openAt: record.openedAt,
        age: fmtAge(now - record.openedAt),
      }));
    }
    if (state.pinOnly) {
      rows = rows.filter((row) => isPinned(row.proto, row.port));
      // A pinned port that is down has no listener row, so synthesise one: that
      // is the whole point of pinning a service you are waiting on.
      if (!state.showAllSockets) {
        for (const entry of state.pinned.values()) {
          const listening = rows.some((row) => row.proto === entry.proto && row.port === entry.port);
          if (listening) continue;
          rows.push({
            key: entry.proto + '|' + entry.port + '|down',
            proto: entry.proto,
            port: entry.port,
            state: 'Down',
            addr: '—',
            pid: 0,
            name: 'not listening',
            monitored: false,
            openAt: null,
            age: '',
            down: true,
          });
        }
      }
    }

    if (state.pidFilter != null) rows = rows.filter((row) => row.pid === state.pidFilter);
    if (state.query) rows = rows.filter((row) => matchesQuery(row.name + ' ' + row.pid + ' ' + row.port + ' ' + row.proto + ' ' + row.addr + ' ' + row.state));
    return sortRows(rows, state.sort.ports, 'port');
  }

  const SORTERS = {
    port: (a, b) => a.port - b.port,
    proto: (a, b) => String(a.proto).localeCompare(String(b.proto)),
    state: (a, b) => String(a.state).localeCompare(String(b.state)),
    addr: (a, b) => String(a.addr || a.addrs || '').localeCompare(String(b.addr || b.addrs || '')),
    name: (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' }),
    pid: (a, b) => (a.pid || 0) - (b.pid || 0),
    openAt: (a, b) => (a.openAt || 0) - (b.openAt || 0),
    cpuPct: (a, b) => (a.cpuPct || 0) - (b.cpuPct || 0),
    mem: (a, b) => (a.mem || 0) - (b.mem || 0),
    threads: (a, b) => (a.threads || 0) - (b.threads || 0),
    count: (a, b) => (a.count || 1) - (b.count || 1),
    portCount: (a, b) => (a.portCount || 0) - (b.portCount || 0),
    connCount: (a, b) => (a.connCount || 0) - (b.connCount || 0),
  };

  function sortRows(rows, sort, fallbackKey) {
    const key = sort.key || fallbackKey;
    const compare = SORTERS[key] || SORTERS[fallbackKey] || (() => 0);
    return rows.slice().sort((a, b) => compare(a, b) * (sort.dir || 1));
  }

  function renderPorts() {
    const rows = portRows();
    // The total is the same scope with no filters, so the footer can show how
    // many rows a filter hides. A pinned port that is down exists only in the
    // pinned view, so it stays out of the total.
    const total = state.showAllSockets ? state.sockets.length : state.listeners.size;
    const body = $('portsBody');
    $('portsEmpty').classList.toggle('hidden', rows.length > 0);

    body.innerHTML = rows
      .map((row) => {
        const selected = state.pidFilter != null && row.pid === state.pidFilter ? ' is-selected' : '';
        const dim = row.monitored ? '' : ' style="opacity:.62"';
        const pinned = isPinned(row.proto, row.port);
        return (
          '<tr class="' + (selected + (row.down ? ' is-down' : '')).trim() + '" data-pid="' + row.pid + '"' + dim + '>' +
          '<td class="pin-col">' +
          '<button type="button" class="pin-btn' + (pinned ? ' is-pinned' : '') + '" data-pin-proto="' + escapeHtml(row.proto) + '" data-pin-port="' + escapeHtml(row.port) + '" ' +
          'title="' + (pinned ? 'Unpin and stop alerts' : 'Pin: alert me when this port opens or closes') + '">' +
          (pinned ? '★' : '☆') +
          '</button>' +
          '</td>' +
          '<td class="port-cell">' + escapeHtml(row.port) + '</td>' +
          '<td class="mono">' + escapeHtml(row.proto) + '</td>' +
          '<td><span class="badge state-' + escapeHtml(normalState(row)) + '">' + escapeHtml(row.state) + '</span></td>' +
          '<td class="mono" title="' + escapeHtml(row.addr) + '">' + escapeHtml(row.addr) + '</td>' +
          '<td><div class="proc-cell"><span class="proc-name">' + escapeHtml(row.name) + '</span></div></td>' +
          '<td class="num pid-cell">' + escapeHtml(row.pid) + '</td>' +
          '<td class="num mono">' + escapeHtml(row.age || '—') + '</td>' +
          '</tr>'
        );
      })
      .join('');

    markSortedHeaders('ports');
    setRowTotal('panel-ports', total);
  }

  function processRows() {
    let rows = state.processes;
    if (state.pidFilter != null) {
      rows = rows.filter((proc) => proc.pid === state.pidFilter);
    }
    if (state.query) {
      rows = rows.filter((proc) =>
        matchesQuery(
          proc.name + ' ' + proc.pid + ' ' + (proc.title || '') + ' ' + (proc.description || '') + ' ' + (proc.company || '') + ' ' + (proc.path || '') + ' ' + (proc.portCount || '')
        )
      );
    }
    return sortRows(rows, state.sort.processes, 'cpuPct');
  }

  const GROUP_TOTALS = ['cpuPct', 'mem', 'threads', 'portCount', 'connCount'];

  // Processes sharing an executable name are one group: chrome.exe with 30 tabs
  // becomes a single line holding the group's totals. A name with one instance
  // has nothing to group, so it stays a plain row.
  function processGroups(rows, sort) {
    const byName = new Map();
    for (const proc of rows) {
      const name = proc.name || 'unknown';
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(proc);
    }

    // Sorting groups by size says nothing about their members, so those keep
    // the CPU order they had before.
    const memberSort = sort && sort.key === 'count' ? { key: 'cpuPct', dir: -1 } : sort;
    const groups = [];
    for (const [name, members] of byName) {
      const group = { name, count: members.length, members: sortRows(members, memberSort, 'cpuPct') };
      for (const field of GROUP_TOTALS) {
        group[field] = members.reduce((sum, proc) => sum + (proc[field] || 0), 0);
      }
      // A group has no PID of its own; sorting by PID uses its lowest member.
      group.pid = members.reduce((low, proc) => Math.min(low, proc.pid || 0), members[0].pid || 0);
      // Executable details are shared by every instance of a name; use the
      // first member that exposed them (protected members expose none).
      const described = members.find((proc) => proc.description || proc.company || proc.path) || {};
      group.description = described.description || '';
      group.company = described.company || '';
      group.path = described.path || '';
      // One name can run from several folders (versions, per-user copies), so
      // keep each distinct executable path for the alert row.
      const sources = [];
      const seenSources = new Set();
      for (const proc of members) {
        if (!proc.path) continue;
        const pathKey = proc.path.toLowerCase();
        if (seenSources.has(pathKey)) continue;
        seenSources.add(pathKey);
        if (sources.length < GROUP_SOURCE_LIMIT) sources.push(proc.path);
      }
      group.sources = sources;
      group.sourceCount = seenSources.size;
      groups.push(group);
    }
    return sortRows(groups, sort, 'cpuPct');
  }

  const groupKey = (name) => String(name || 'unknown').toLowerCase();

  // One location for a group: the full path when every member has the same
  // one, the deepest shared folder when they differ, otherwise nothing useful.
  function commonSource(paths) {
    if (!paths.length) return '';
    if (paths.length === 1) return paths[0];
    const folders = paths.map((path) => {
      const cut = path.lastIndexOf('\\');
      return cut > 0 ? path.slice(0, cut) : path;
    });
    const split = folders.map((folder) => folder.split('\\'));
    const first = split[0];
    let length = first.length;
    for (const parts of split) {
      let i = 0;
      while (i < length && i < parts.length && parts[i].toLowerCase() === first[i].toLowerCase()) i += 1;
      length = i;
    }
    // The drive alone is not a useful location.
    if (length < 2) return '';
    return first.slice(0, length).join('\\');
  }

  function groupHint(name) {
    return GROUP_HINTS[String(name || '').toLowerCase().replace(/\.exe$/, '')] || '';
  }

  // A group is unknown when the executable exposed no publisher/description and
  // there is no built-in hint for its name. These are the rows the Unknown
  // toggle keeps; a known name without readable metadata is not "unknown".
  function isUnknownGroup(group) {
    return !group.description && !group.company && !groupHint(group.name);
  }

  // A group's subtitle combines the publisher and the executable's own
  // description. Protected processes fall back to a name-based hint; an unknown
  // name says so rather than pretending the details were verified.
  function groupMeta(group) {
    const hint = groupHint(group.name);
    const label = [group.company, group.description].filter(Boolean).join(' · ') || hint || 'No executable details available';
    const details = [];
    if (group.description) details.push(group.description);
    if (group.company) details.push('Publisher: ' + group.company);
    if (group.path) details.push('Path: ' + group.path);
    if (!group.description && !group.company) details.push(hint || 'No executable details available.');
    if (!group.path) details.push('Executable path unavailable — protected process or access denied.');
    else details.push('Read from the executable file details; not a signature check.');
    return { label, title: details.join('\n') };
  }

  // Group alerts are one row per process name. The row follows the count while
  // the group stays over the limit, so a count that drifts around the limit no
  // longer stacks near-identical rows. Dropping back under the limit resolves
  // the row, and the next rise reopens it. A limit of 0 turns the check off.
  function groupLimitBody(count, limit, peak, base, present) {
    if (!present) return 'No instances now — under the limit of ' + limit + ' · peak ' + peak;
    if (count <= limit) return count + ' instances — under the limit of ' + limit + ' · peak ' + peak;
    const rise = count - base;
    return (
      count + ' instances — ' + (count - limit) + ' over the limit of ' + limit +
      ' · peak ' + peak + (rise > 0 ? ' · up ' + rise + ' since the alert opened' : '')
    );
  }

  function moveAlertToTop(alert) {
    state.alerts = [alert, ...state.alerts.filter((item) => item !== alert)];
  }

  function addGroupSample(row, count, t = row.ts) {
    if (!Array.isArray(row.samples)) row.samples = [];
    row.samples.push({ t, c: count });
    if (row.samples.length > GROUP_SAMPLE_LIMIT) row.samples.shift();
  }

  // Same row, new count: toast only when the count moved far enough from the
  // count of the last toast to be news, so a small bounce off the limit is
  // silent while a real rise still reaches the user.
  function maybeGroupToast(row, count) {
    const base = Number.isFinite(row.toastedCount) ? row.toastedCount : count;
    if (Math.abs(count - base) <= GROUP_TOAST_STEP) return;
    row.toastedCount = count;
    flashStatus(row.name + ': ' + count + ' instances (limit ' + state.groupLimit + ')');
    Notifier.show(row.title, row.body);
  }

  function updateGroupAlert(group, present) {
    const name = group.name;
    const count = present ? group.count : 0;
    const mem = present ? group.mem || 0 : 0;
    const sources = present && Array.isArray(group.sources) ? group.sources : [];
    const source = commonSource(sources);
    const sourceCount = present && Number.isFinite(group.sourceCount) ? group.sourceCount : sources.length;
    const limit = state.groupLimit;
    const key = groupKey(name);
    const row = state.alerts.find((alert) => alert.kind === 'group' && alert.group === key);
    const over = present && count > limit;
    if (!row) {
      if (!over) return;
      const now = Date.now();
      const title = 'Many ' + name + ' processes';
      const body = groupLimitBody(count, limit, count, count, true);
      state.alerts.unshift({
        ts: now,
        kind: 'group',
        title,
        body,
        read: alertsOnScreen(),
        group: key,
        name,
        count,
        peak: count,
        base: count,
        toastedCount: count,
        samples: [{ t: now, c: count }],
        memLow: mem,
        memHigh: mem,
        source,
        sources: sources.slice(),
        sourceCount,
        over: true,
      });
      if (state.alerts.length > ALERT_LIMIT) state.alerts.length = ALERT_LIMIT;
      flashStatus(name + ': ' + count + ' instances (limit ' + limit + ')');
      Notifier.show(title, body);
      commitAlertChange();
      return;
    }
    const wasOver = row.over !== false;
    // The peak covers the row's whole life, like the graph; base restarts with
    // each rise and drives the "up N since the alert opened" text.
    const peak = Math.max(row.peak || count, count);
    if (wasOver && over) {
      // Memory covers every snapshot while the row is over the limit and
      // freezes when it resolves, so the range is not from after the alert.
      row.memLow = Number.isFinite(row.memLow) ? Math.min(row.memLow, mem) : mem;
      row.memHigh = Number.isFinite(row.memHigh) ? Math.max(row.memHigh, mem) : mem;
      if (sources.length) {
        row.sources = sources;
        row.source = source;
        row.sourceCount = sourceCount;
      }
      // Same count, same row: no new entry. The graph still needs points, so a
      // row loaded from disk starts with one, and a steady count gets one a
      // minute. The row timestamp stays as it was; only the sample is added.
      if (row.count === count && row.peak === peak) {
        if (!Array.isArray(row.samples) || !row.samples.length) {
          row.samples = [{ t: Date.now(), c: count }];
          commitAlertChange({ deferSave: true });
          return;
        }
        const lastSample = row.samples[row.samples.length - 1];
        if (Date.now() - lastSample.t >= GROUP_SAMPLE_HEARTBEAT_MS) {
          addGroupSample(row, count, Date.now());
          commitAlertChange({ deferSave: true });
        }
        return;
      }
      row.count = count;
      row.peak = peak;
      row.body = groupLimitBody(count, limit, peak, row.base || count, true);
      row.read = alertsOnScreen();
      // The row keeps its place and start time while the count moves; only a
      // new episode moves it, so it cannot slide out from under a click.
      addGroupSample(row, count, Date.now());
      maybeGroupToast(row, count);
      commitAlertChange({ deferSave: true });
      return;
    }
    if (wasOver && !over) {
      row.count = present ? count : row.count;
      row.peak = peak;
      row.over = false;
      row.body = groupLimitBody(row.count, limit, peak, row.base || row.count, present);
      // Back under the limit is not news: no unread badge for it.
      row.read = true;
      addGroupSample(row, present ? row.count : 0, Date.now());
      commitAlertChange({ deferSave: true });
      return;
    }
    if (!wasOver && over) {
      // A new rise reuses the resolved row instead of adding another one. Only
      // this episode changes the row time and moves the row to the top; peak
      // and memory keep covering the row's whole life, like the graph.
      const now = Date.now();
      row.count = count;
      row.peak = peak;
      row.base = count;
      row.over = true;
      row.ts = now;
      row.memLow = Number.isFinite(row.memLow) ? Math.min(row.memLow, mem) : mem;
      row.memHigh = Number.isFinite(row.memHigh) ? Math.max(row.memHigh, mem) : mem;
      if (sources.length) {
        row.sources = sources;
        row.source = source;
        row.sourceCount = sourceCount;
      }
      row.body = groupLimitBody(count, limit, peak, count, true);
      row.read = alertsOnScreen();
      addGroupSample(row, count, now);
      moveAlertToTop(row);
      maybeGroupToast(row, count);
      commitAlertChange();
    }
  }

  function checkGroupLimits(groups, { pruneMissing = false } = {}) {
    if (!state.groupLimit) return;
    const present = new Set(groups.map((group) => groupKey(group.name)));
    for (const group of groups) updateGroupAlert(group, true);
    if (!pruneMissing) return;
    // A group that vanished is under the limit. Only a complete snapshot can
    // say that, so the limit-change path never prunes.
    for (const alert of state.alerts.slice()) {
      if (alert.kind !== 'group' || alert.over === false || present.has(alert.group)) continue;
      updateGroupAlert(
        { name: alert.name, count: 0, mem: 0, sources: alert.sources || [], sourceCount: alert.sourceCount || 0 },
        false
      );
    }
  }

  function procRowHtml(proc, child) {
    const selected = state.pidFilter != null && proc.pid === state.pidFilter ? ' is-selected' : '';
    const hot = (proc.cpuPct || 0) >= 25 ? ' cpu-hot' : '';
    const suspended = state.suspended.has(proc.pid);
    return (
      '<tr class="' + (selected + (child ? ' is-child' : '')).trim() + '" data-pid="' + proc.pid + '" tabindex="0">' +
      '<td><div class="proc-cell"><span class="proc-name">' + escapeHtml(proc.name) + '</span>' +
      (suspended ? '<span class="badge suspended">suspended</span>' : '') + '</div></td>' +
      '<td class="num pid-cell">' + escapeHtml(proc.pid) + '</td>' +
      '<td class="num mono' + hot + '">' + fmtPct(proc.cpuPct) + '</td>' +
      '<td class="num mono">' + fmtBytes(proc.mem) + '</td>' +
      '<td class="num mono">' + (proc.threads || 0) + '</td>' +
      '<td class="num mono">' + (proc.portCount ? proc.portCount : '·') + '</td>' +
      '<td class="num mono">' + (proc.connCount ? proc.connCount : '·') + '</td>' +
      '<td class="num mono count-cell">·</td>' +
      '<td title="' + escapeHtml(proc.title || '') + '">' + escapeHtml(proc.title || '') + '</td>' +
      '<td class="actions-col">' +
      '<button type="button" class="btn tiny ghost" data-action="' + (suspended ? 'resume' : 'suspend') + '" data-pid="' + proc.pid + '">' +
      (suspended ? 'Resume' : 'Suspend') + '</button>' +
      '<button type="button" class="btn tiny danger" data-action="kill" data-pid="' + proc.pid + '">Kill</button>' +
      '</td>' +
      '</tr>'
    );
  }

  function groupRowHtml(group) {
    const key = groupKey(group.name);
    const collapsed = !state.expandedGroups.has(key);
    const hot = group.cpuPct >= 25 ? ' cpu-hot' : '';
    const over = state.groupLimit > 0 && group.count > state.groupLimit;
    const meta = groupMeta(group);
    return (
      '<tr class="group-row" data-group="' + escapeHtml(key) + '" data-name="' + escapeHtml(group.name) + '" tabindex="0" title="' +
      (collapsed ? 'Show' : 'Hide') + ' the ' + group.count + ' processes in this group">' +
      '<td><div class="proc-cell group-cell">' +
      '<div class="group-head">' +
      '<span class="group-caret">' + (collapsed ? '▸' : '▾') + '</span>' +
      '<span class="proc-name">' + escapeHtml(group.name) + '</span>' +
      '<span class="badge group-count' + (over ? ' is-alert' : '') + '" title="' +
      (over ? 'Over the limit of ' + state.groupLimit + ' instances' : 'Processes in this group') + '">' +
      group.count + '</span>' +
      '</div>' +
      '<span class="group-desc" title="' + escapeHtml(meta.title) + '">' + escapeHtml(meta.label) + '</span>' +
      '</div></td>' +
      '<td class="num pid-cell">—</td>' +
      '<td class="num mono' + hot + '">' + fmtPct(group.cpuPct) + '</td>' +
      '<td class="num mono">' + fmtBytes(group.mem) + '</td>' +
      '<td class="num mono">' + group.threads + '</td>' +
      '<td class="num mono">' + (group.portCount ? group.portCount : '·') + '</td>' +
      '<td class="num mono">' + (group.connCount ? group.connCount : '·') + '</td>' +
      '<td class="num mono count-cell">' + group.count + '</td>' +
      '<td></td>' +
      '<td class="actions-col"></td>' +
      '</tr>' +
      (collapsed ? '' : group.members.map((proc) => procRowHtml(proc, true)).join(''))
    );
  }

  // Task Manager's three groups, built from the fields the scanner already
  // sends. A visible window title makes a process an app. Without one, an
  // executable in a root-level Windows folder, or a process with no readable
  // path (a protected system process), is a Windows process. The rest are
  // background processes.
  function processCategory(proc) {
    if (proc.title) return 'apps';
    const path = String(proc.path || '');
    if (!path) return 'windows';
    const parts = path.split(/[\\/]/);
    return parts.length > 1 && parts[1].toLowerCase() === 'windows' ? 'windows' : 'background';
  }

  function renderProcesses() {
    let rows = processRows();
    // A click on an Apps row filters by executable name. The filter lives here
    // so the Apps list keeps its own full set of rows.
    if (state.nameFilter) {
      const name = state.nameFilter.toLowerCase();
      rows = rows.filter((proc) => String(proc.name || '').toLowerCase() === name);
    }
    if (state.procCategory !== 'all') {
      rows = rows.filter((proc) => processCategory(proc) === state.procCategory);
    }
    let groups = processGroups(rows, state.sort.processes);
    if (state.unknownOnly) groups = groups.filter(isUnknownGroup);

    // The footer total is the table with no filters, so a filter's count shows
    // what it hides. An expanded group adds its members to both counts.
    const allGroups = processGroups(state.processes, state.sort.processes);
    const total = allGroups.reduce(
      (sum, group) => sum + 1 + (state.expandedGroups.has(groupKey(group.name)) ? group.members.length : 0),
      0
    );

    $('procsEmpty').classList.toggle('hidden', groups.length > 0);
    $('procsBody').innerHTML = groups.map((group) => groupRowHtml(group)).join('');

    markSortedHeaders('processes');
    setRowTotal('panel-processes', total);
  }

  // An app is a process with a visible window: the programs the user is
  // actually using. Background helpers stay in Processes.
  function appRows() {
    const windowed = processRows().filter((proc) => proc.title);
    const groups = processGroups(windowed, state.sort.apps);
    for (const group of groups) {
      let title = '';
      for (const proc of group.members) {
        if (proc.title && proc.title.length > title.length) title = proc.title;
      }
      group.title = title;
      // The icon comes from a member's executable file. A protected program
      // reports no path, or a path with no readable icon, so it keeps the
      // placeholder.
      const pictured = group.members.find((proc) => proc.path && state.icons.get(proc.path));
      group.icon = pictured ? state.icons.get(pictured.path) : '';
    }
    return groups;
  }

  function appRowHtml(group) {
    const hot = group.cpuPct >= 25 ? ' cpu-hot' : '';
    const meta = groupMeta(group);
    // The window title is what makes this row an app, so it sits under the
    // name. The executable details stay in its tooltip. A frame host gets the
    // label on its name, because its own name says nothing.
    const storeHost = STORE_HOSTS.has(String(group.name || '').toLowerCase());
    const rowName = storeHost ? group.name + ' · Store app' : group.name;
    const desc = group.title || meta.label;
    const descTitle = meta.title;
    return (
      '<tr class="app-row" data-app="' + escapeHtml(group.name) + '">' +
      '<td><div class="proc-cell group-cell">' +
      '<div class="group-head app-head">' +
      (group.icon
        ? '<img class="app-icon" src="data:image/png;base64,' + group.icon + '" alt="" />'
        : '<span class="app-icon app-icon-empty" aria-hidden="true"></span>') +
      '<span class="proc-name">' + escapeHtml(rowName) + '</span>' +
      '</div>' +
      '<span class="group-desc" title="' + escapeHtml(descTitle) + '">' + escapeHtml(desc) + '</span>' +
      '</div></td>' +
      '<td class="num mono">' + group.count + '</td>' +
      '<td class="num mono' + hot + '">' + fmtPct(group.cpuPct) + '</td>' +
      '<td class="num mono">' + fmtBytes(group.mem) + '</td>' +
      '<td class="num mono">' + (group.portCount ? group.portCount : '·') + '</td>' +
      '</tr>'
    );
  }

  function renderApps() {
    const apps = appRows();
    // The search box narrows Apps too; the total is every windowed program, one
    // row per executable name.
    const total = new Set(
      state.processes.filter((proc) => proc.title).map((proc) => proc.name || 'unknown')
    ).size;
    $('tabCountApps').textContent = String(apps.length);
    $('appsEmpty').classList.toggle('hidden', apps.length > 0);
    $('appsBody').innerHTML = apps.map((app) => appRowHtml(app)).join('');
    markSortedHeaders('apps');
    setRowTotal('panel-apps', total);
  }

  function renderActivity() {
    const list = $('eventsList');
    const events = state.events.slice(0, EVENT_RENDER_LIMIT);
    const hiddenLabel = state.hiddenUdp === 1 ? '1 UDP event hidden' : state.hiddenUdp + ' UDP events hidden';
    $('eventsEmpty').classList.toggle('hidden', events.length > 0);
    $('eventsEmpty').textContent =
      state.hideUdp && state.hiddenUdp > 0
        ? 'No visible port events. ' + hiddenLabel + ' by the filter.'
        : 'No port events yet.';
    const eventLabel = state.events.length === 1 ? ' event' : ' events';
    let summary = events.length
      ? state.events.length + eventLabel + ' · newest ' + EVENT_LIMIT + ' kept across restarts'
      : 'Ports that open and close while Doremon runs show up here. The newest ' + EVENT_LIMIT + ' stay across restarts.';
    // Keep the filter's effect visible, not just its checkbox.
    if (state.hideUdp) summary += ' · ' + hiddenLabel;
    $('activitySummary').textContent = summary;

    list.innerHTML = events
      .map(
        (event) =>
          '<li>' +
          '<span class="ts">' + fmtClock(event.ts) + '</span>' +
          '<span class="badge ' + (event.kind === 'opened' ? 'open' : 'close') + '">' + (event.kind === 'opened' ? 'open' : 'close') + '</span>' +
          '<span class="ev-port">:' + escapeHtml(event.port) + '</span>' +
          '<span class="ev-proto">' + escapeHtml(event.proto) + '</span>' +
          '<span class="ev-proc">' + escapeHtml(event.name) + ' · ' + escapeHtml(event.pid) + '</span>' +
          '<span class="ev-addr">' + escapeHtml(event.addr || '') + '</span>' +
          '</li>'
      )
      .join('');
  }

  function recountUnread() {
    state.unreadAlerts = state.alerts.reduce((count, alert) => count + (alert.read ? 0 : 1), 0);
  }

  // Every alert mutation feeds the same consumers; keep them in one place.
  // A count-only change passes deferSave, so a row that moves every snapshot
  // does not write the preferences file every time.
  function commitAlertChange({ deferSave = false } = {}) {
    recountUnread();
    if (deferSave) schedulePrefsSave();
    else savePrefs();
    renderAlerts();
    updateRowCount();
    renderStats();
    updateTray();
  }

  // An alert that lands while the Alerts tab is on screen is already read, but
  // only a visible native window can be showing it: in WebView2 a window hidden
  // to the tray still reports document.visibilityState as visible.
  function alertsOnScreen() {
    return state.windowVisible && state.tab === 'alerts' && document.visibilityState === 'visible';
  }

  function recordAlert(kind, title, body) {
    const alert = {
      ts: Date.now(),
      kind,
      title,
      body,
      read: alertsOnScreen(),
    };
    state.alerts.unshift(alert);
    if (state.alerts.length > ALERT_LIMIT) state.alerts.length = ALERT_LIMIT;
    commitAlertChange();
  }

  function markAlertsRead() {
    // A hidden window cannot have shown anyone the Alerts tab, even when Alerts
    // is the saved tab at launch or the window has not appeared yet.
    if (!alertsOnScreen()) return;
    let changed = false;
    for (const alert of state.alerts) {
      if (alert.read) continue;
      alert.read = true;
      changed = true;
    }
    if (!changed) return;
    commitAlertChange();
  }

  // Showing the window is what marks the Alerts tab read; hiding it must not.
  // Every transition advances visibilityEpoch so an in-flight native probe that
  // started before a show or hide cannot apply its stale answer afterwards.
  let visibilityEpoch = 0;
  let hideEpoch = 0;

  function setWindowVisible(visible) {
    visibilityEpoch += 1;
    state.windowVisible = Boolean(visible);
    if (!state.windowVisible) hideEpoch += 1;
    if (state.windowVisible) markAlertsRead();
  }

  // The native window is the only reliable source for this: WebView2 keeps
  // reporting the page as visible after the window is hidden to the tray. A
  // probe only counts if no newer transition happened while it was in flight;
  // a failed probe fails closed, because marking hidden alerts read is worse
  // than leaving them unread until the next event.
  async function syncWindowVisibility() {
    const epoch = visibilityEpoch;
    try {
      const visible = await Neutralino.window.isVisible();
      if (visibilityEpoch === epoch) setWindowVisible(visible);
    } catch (error) {
      if (visibilityEpoch === epoch) setWindowVisible(false);
    }
  }

  // One place for the app's own show/hide transitions; windowShow/windowHide and
  // focus/restore still keep external changes (such as the toast protocol
  // handler) in sync separately.
  async function showWindow() {
    const hiddenBefore = hideEpoch;
    try {
      if (await Neutralino.window.isMinimized()) await Neutralino.window.unminimize();
      await Neutralino.window.show();
      // A hide that lands while show() is in flight must win. The window is on
      // screen even if another window keeps the focus.
      if (hideEpoch === hiddenBefore) {
        setWindowVisible(true);
        await Neutralino.window.focus();
      }
    } catch (error) {
      Neutralino.debug.log('Could not open the window: ' + ((error && error.message) || error), 'WARNING');
    }
  }

  function hideWindow() {
    setWindowVisible(false);
    flushPrefs();
    Neutralino.window.hide().catch((error) => {
      Neutralino.debug.log('Could not hide the window: ' + ((error && error.message) || error), 'WARNING');
    });
  }

  // A small line graph of the group's instance count. Samples live in memory
  // for the session: the graph starts again after a restart, while the row's
  // count, peak and times are saved with the alert.
  const CHART_WIDTH = 300;
  const CHART_HEIGHT = 44;
  const CHART_PAD = 3;

  // Shared line-graph helpers for the alert count chart and the four profile
  // cards. The y axis fits the samples and a flat run gets a half-unit margin
  // so it sits in the middle. `valueOf` reads the metric from a sample.
  function lineGeometry(samples, valueOf) {
    let min = Infinity;
    let max = -Infinity;
    let last = 0;
    for (const sample of samples) {
      const value = Number(valueOf(sample)) || 0;
      if (value < min) min = value;
      if (value > max) max = value;
      last = value;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 0;
    }
    const t0 = samples[0].t;
    const t1 = samples[samples.length - 1].t;
    let low = min;
    let high = max;
    if (high - low < 1) {
      low -= 0.5;
      high += 0.5;
    }
    return {
      t0,
      t1,
      span: Math.max(1, t1 - t0),
      low,
      high,
      range: Math.max(1, high - low),
      min,
      max,
      last,
      single: samples.length < 2,
    };
  }

  function linePoint(geometry, sample, value, width, height) {
    const pointValue = Number(value) || 0;
    return {
      x: geometry.single
        ? width / 2
        : CHART_PAD + ((sample.t - geometry.t0) / geometry.span) * (width - CHART_PAD * 2),
      y: height - CHART_PAD - ((pointValue - geometry.low) / geometry.range) * (height - CHART_PAD * 2),
    };
  }

  function chartGeometry(samples) {
    return lineGeometry(samples, (sample) => sample.c);
  }

  function chartPoint(geometry, sample) {
    return linePoint(geometry, sample, sample.c, CHART_WIDTH, CHART_HEIGHT);
  }

  function alertChartHtml(alert) {
    const samples = Array.isArray(alert.samples) ? alert.samples : [];
    if (!samples.length) return '<span class="alert-chart-empty">Collecting samples…</span>';
    const geometry = chartGeometry(samples);
    const last = samples[samples.length - 1];
    const single = samples.length < 2;
    const meta = single
      ? fmtClock(last.t) + ' · ' + last.c + ' instances'
      : fmtClock(geometry.t0) + '–' + fmtClock(geometry.t1) + ' · ' + geometry.min + '–' + geometry.max + ' instances';
    let shape;
    if (single) {
      // One point has no trend yet, so draw its level as a flat line.
      const flatY = chartPoint(geometry, last).y.toFixed(1);
      shape =
        '<line class="chart-line" x1="' + CHART_PAD + '" y1="' + flatY + '" x2="' + (CHART_WIDTH - CHART_PAD) + '" y2="' + flatY + '"></line>';
    } else {
      const points = samples
        .map((sample) => {
          const point = chartPoint(geometry, sample);
          return point.x.toFixed(1) + ',' + point.y.toFixed(1);
        })
        .join(' ');
      shape = '<polyline class="chart-line" points="' + points + '"></polyline>';
    }
    let limitLine = '';
    if (state.groupLimit >= geometry.low && state.groupLimit <= geometry.high) {
      const limitY = chartPoint(geometry, { t: geometry.t0, c: state.groupLimit }).y.toFixed(1);
      limitLine =
        '<line class="chart-limit" x1="0" y1="' + limitY + '" x2="' + CHART_WIDTH + '" y2="' + limitY + '"></line>';
    }
    return (
      '<span class="alert-chart">' +
      '<span class="chart-plot" data-chart-group="' + escapeHtml(alert.group) + '">' +
      '<svg viewBox="0 0 ' + CHART_WIDTH + ' ' + CHART_HEIGHT + '" preserveAspectRatio="none" role="img" aria-label="' +
      escapeHtml('Instance count over time: ' + meta) + '">' +
      limitLine +
      shape +
      '</svg>' +
      '<span class="chart-dot hidden" aria-hidden="true"></span>' +
      '<span class="chart-tip hidden" aria-hidden="true"></span>' +
      '</span>' +
      '<span class="alert-chart-meta">' + escapeHtml(meta) + '</span>' +
      '</span>'
    );
  }

  // Kept so a redraw of the alert list does not drop the hover label; the
  // counts change every few seconds and rebuild the row's markup.
  let chartHover = null;

  // Hovering the line shows the nearest sample: count, time and where it sits on
  // the line. The SVG is stretched to its box, so view-box coordinates become
  // percentages of that box.
  function showChartPoint(plot, clientX) {
    const row = state.alerts.find((alert) => alert.kind === 'group' && alert.group === plot.dataset.chartGroup);
    const samples = row && Array.isArray(row.samples) ? row.samples : [];
    if (samples.length < 2) return;
    const box = plot.getBoundingClientRect();
    if (!box.width) return;
    const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    const geometry = chartGeometry(samples);
    const target = geometry.t0 + fraction * (geometry.t1 - geometry.t0);
    let nearest = samples[0];
    for (const sample of samples) {
      if (Math.abs(sample.t - target) < Math.abs(nearest.t - target)) nearest = sample;
    }
    const point = chartPoint(geometry, nearest);
    const percentX = (point.x / CHART_WIDTH) * 100;
    const dot = plot.querySelector('.chart-dot');
    const tip = plot.querySelector('.chart-tip');
    const percentY = (point.y / CHART_HEIGHT) * 100;
    dot.style.left = percentX + '%';
    dot.style.top = percentY + '%';
    dot.classList.remove('hidden');
    tip.textContent = nearest.c + ' instances · ' + fmtClock(nearest.t);
    tip.classList.remove('hidden');
    // Clamp in pixels so a wide label cannot reach into the time column on the
    // left or clip at the list's right edge.
    const half = tip.offsetWidth / 2;
    const center = (point.x / CHART_WIDTH) * box.width;
    const minX = Math.min(half + 2, box.width / 2);
    const maxX = Math.max(box.width - half - 2, box.width / 2);
    tip.style.left = Math.min(maxX, Math.max(minX, center)) + 'px';
    // Put the label on the other side of the point so it does not cover it.
    if (percentY < 50) {
      tip.style.top = 'auto';
      tip.style.bottom = '0';
    } else {
      tip.style.top = '0';
      tip.style.bottom = 'auto';
    }
    chartHover = { group: plot.dataset.chartGroup, clientX };
  }

  function hideChartPoints() {
    chartHover = null;
    $('alertsList')
      .querySelectorAll('.chart-dot:not(.hidden), .chart-tip:not(.hidden)')
      .forEach((node) => node.classList.add('hidden'));
  }

  function toggleAlertGroup(key) {
    state.openAlert = state.openAlert === key ? null : key;
    renderAlerts();
  }

  // Both ends use one unit, so a range that crosses 1 GB (1015 MB–1.05 GB)
  // reads as 0.99–1.05 GB and is easy to compare.
  function fmtMemoryRange(low, high) {
    const useGb = Math.max(low, high) >= 1073741824;
    const unit = useGb ? 1073741824 : 1048576;
    const digits = useGb ? 2 : 1;
    const text = (value) => (value / unit).toFixed(digits);
    return text(low) + '–' + text(high) + (useGb ? ' GB' : ' MB');
  }

  /* ---------------------------------------------------------------- profile */

  // Four metrics for one process or process group. Samples stay
  // in memory for the session; a restart clears any running profile.
  const PROFILE_METRICS = [
    { key: 'privateBytes', label: 'Private memory' },
    { key: 'handles', label: 'Handles' },
    { key: 'gdi', label: 'GDI objects' },
    { key: 'user', label: 'USER objects' },
  ];
  const PROFILE_LONG_RUN_MIN = 60;
  const PROFILE_LONG_INTERVAL_MS = 60000;
  const PROFILE_MAX_MINUTES = 1440;
  const PROFILE_CHART_WIDTH = 300;
  const PROFILE_CHART_HEIGHT = 68;
  let profileHover = null;
  let processMenuTarget = null;
  let processMenuRow = null;

  function fmtCount(value) {
    return Math.round(Number(value) || 0).toLocaleString('en-US');
  }

  function fmtProfileValue(key, value) {
    return key === 'privateBytes' ? fmtBytes(value) : fmtCount(value);
  }

  function fmtProfileTime(ts, withDate, withSeconds) {
    const d = new Date(ts);
    const date = withDate ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' : '';
    if (withSeconds) return date + fmtClock(ts);
    return date + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // Under an hour: m:ss, as in 9:41. From an hour: h:mm:ss so a 60-minute run
  // does not read as one minute.
  function fmtRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
    return minutes + ':' + String(seconds).padStart(2, '0');
  }

  function profileTargetProcesses() {
    const target = state.profile.target;
    if (!target) return { present: false, members: [] };
    if (target.kind === 'group') {
      const members = state.processes.filter((item) => item.name === target.name);
      return { present: members.length > 0, members };
    }
    const proc = state.processes.find((item) => item.pid === target.pid);
    return { present: Boolean(proc), members: proc ? [proc] : [] };
  }

  function profileTargetLabel() {
    const target = state.profile.target;
    if (!target) return 'No target selected';
    if (target.kind === 'group') {
      const count = profileTargetProcesses().members.length;
      return target.name + ' group · ' + count + (count === 1 ? ' process' : ' processes');
    }
    const proc = state.processes.find((item) => item.pid === target.pid);
    return (proc ? proc.name : target.name) + ' · PID ' + target.pid;
  }

  function stopProfile(status) {
    const profile = state.profile;
    profile.running = false;
    profile.status = status;
    profile.endsAt = 0;
    profile.nextSampleAt = 0;
    renderProfile();
  }

  function startProfile() {
    const profile = state.profile;
    if (!profile.target) return;
    const now = Date.now();
    profile.samples = [];
    profile.running = true;
    profile.runMinutes = profile.durationMin;
    profile.runInterval = state.interval;
    profile.endsAt = now + profile.runMinutes * 60000;
    profile.nextSampleAt = now;
    profileHover = null;
    renderProfile();
  }

  function toggleProfile() {
    if (state.profile.running) stopProfile('stopped');
    else startProfile();
  }

  function clearProfile() {
    const profile = state.profile;
    if (profile.running) return;
    profile.samples = [];
    profile.status = 'ready';
    profile.endsAt = 0;
    profile.nextSampleAt = 0;
    profileHover = null;
    renderProfile();
  }

  function setProfileTarget(target) {
    const profile = state.profile;
    const same =
      profile.target &&
      profile.target.kind === target.kind &&
      (target.kind === 'group'
        ? profile.target.name === target.name
        : profile.target.pid === target.pid);
    if (same) {
      renderProfile();
      return;
    }
    profile.running = false;
    profile.target = target;
    profile.status = 'ready';
    profile.endsAt = 0;
    profile.nextSampleAt = 0;
    profile.samples = [];
    profileHover = null;
    renderProfile();
  }

  // Capture follows the wall clock. Runs over 60 minutes take one point per
  // minute; shorter runs take one point per snapshot. A pause stops snapshots,
  // so time keeps running and the graph shows a gap when samples resume.
  function sampleProfile(now) {
    const profile = state.profile;
    if (!profile.running) return;
    if (now >= profile.endsAt) {
      stopProfile('complete');
      return;
    }
    const target = profileTargetProcesses();
    if (!target.present) {
      stopProfile('ended');
      return;
    }
    const cadence = profile.runMinutes > PROFILE_LONG_RUN_MIN ? PROFILE_LONG_INTERVAL_MS : 0;
    if (cadence && now < profile.nextSampleAt) return;
    const sums = { privateBytes: 0, handles: 0, gdi: 0, user: 0 };
    for (const proc of target.members) {
      sums.privateBytes += Number(proc.privateBytes) || 0;
      sums.handles += Number(proc.handles) || 0;
      sums.gdi += Number(proc.gdi) || 0;
      sums.user += Number(proc.user) || 0;
    }
    profile.samples.push({ t: now, privateBytes: sums.privateBytes, handles: sums.handles, gdi: sums.gdi, user: sums.user });
    if (cadence) {
      while (profile.nextSampleAt <= now) profile.nextSampleAt += cadence;
    }
    if (state.tab === 'profile') renderProfile();
  }

  function tickProfile() {
    const profile = state.profile;
    if (!profile.running) return;
    if (Date.now() >= profile.endsAt) {
      stopProfile('complete');
      return;
    }
    if (state.tab === 'profile') renderProfileStatus();
  }

  function profileGeometry(samples, key) {
    return lineGeometry(samples, (sample) => sample[key]);
  }

  function profilePoint(geometry, key, sample) {
    return linePoint(geometry, sample, sample[key], PROFILE_CHART_WIDTH, PROFILE_CHART_HEIGHT);
  }

  function profileUsesDates() {
    const profile = state.profile;
    if (profile.runMinutes > PROFILE_LONG_RUN_MIN) return true;
    const samples = profile.samples;
    if (samples.length < 2) return false;
    return new Date(samples[0].t).toDateString() !== new Date(samples[samples.length - 1].t).toDateString();
  }

  function profileGapLimit() {
    const profile = state.profile;
    const interval = profile.runMinutes > PROFILE_LONG_RUN_MIN ? PROFILE_LONG_INTERVAL_MS : profile.runInterval || state.interval;
    return interval * 3;
  }

  function profileChartSvg(samples, key, geometry, metric) {
    let shape;
    if (samples.length === 1) {
      const flatY = profilePoint(geometry, key, samples[0]).y.toFixed(1);
      shape =
        '<line class="chart-line" x1="' + CHART_PAD + '" y1="' + flatY + '" x2="' + (PROFILE_CHART_WIDTH - CHART_PAD) + '" y2="' + flatY + '"></line>';
    } else {
      const gap = profileGapLimit();
      const segments = [];
      let current = [];
      for (const sample of samples) {
        if (current.length && sample.t - current[current.length - 1].t > gap) {
          segments.push(current);
          current = [];
        }
        current.push(sample);
      }
      if (current.length) segments.push(current);
      shape = segments
        .map((segment) => {
          if (segment.length === 1) {
            const point = profilePoint(geometry, key, segment[0]);
            const x1 = Math.max(0, point.x - 2).toFixed(1);
            const x2 = Math.min(PROFILE_CHART_WIDTH, point.x + 2).toFixed(1);
            const y = point.y.toFixed(1);
            return '<line class="chart-line" x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '"></line>';
          }
          const points = segment
            .map((sample) => {
              const point = profilePoint(geometry, key, sample);
              return point.x.toFixed(1) + ',' + point.y.toFixed(1);
            })
            .join(' ');
          return '<polyline class="chart-line" points="' + points + '"></polyline>';
        })
        .join('');
    }
    return (
      '<svg viewBox="0 0 ' + PROFILE_CHART_WIDTH + ' ' + PROFILE_CHART_HEIGHT + '" preserveAspectRatio="none" role="img" aria-label="' +
      escapeHtml(metric.label + ' over time') +
      '">' +
      shape +
      '</svg>'
    );
  }

  function profileCardHtml(metric) {
    const samples = state.profile.samples;
    const geometry = samples.length ? profileGeometry(samples, metric.key) : null;
    const current = geometry ? fmtProfileValue(metric.key, geometry.last) : '—';
    const peak = geometry ? fmtProfileValue(metric.key, geometry.max) : '—';
    let visual;
    let meta = '';
    if (!geometry) {
      visual = '<span class="profile-collecting">Collecting samples…</span>';
    } else {
      const withDate = profileUsesDates();
      const range =
        metric.key === 'privateBytes'
          ? fmtMemoryRange(geometry.min, geometry.max)
          : fmtCount(geometry.min) + '–' + fmtCount(geometry.max);
      visual =
        profileChartSvg(samples, metric.key, geometry, metric) +
        '<span class="chart-dot hidden" aria-hidden="true"></span>' +
        '<span class="chart-tip hidden" aria-hidden="true"></span>';
      meta =
        '<div class="profile-meta"><span>' +
        escapeHtml(fmtProfileTime(geometry.t0, withDate)) +
        '</span><span class="profile-range">' +
        escapeHtml(range) +
        '</span><span>' +
        escapeHtml(fmtProfileTime(geometry.t1, withDate)) +
        '</span></div>';
    }
    return (
      '<article class="profile-card">' +
      '<div class="profile-card-head"><span class="profile-metric">' +
      escapeHtml(metric.label) +
      '</span><span class="profile-current">' +
      escapeHtml(current) +
      '</span></div>' +
      '<div class="profile-peak">peak ' +
      escapeHtml(peak) +
      '</div>' +
      '<div class="profile-plot" data-profile-metric="' +
      metric.key +
      '">' +
      visual +
      '</div>' +
      meta +
      '</article>'
    );
  }

  function renderProfileStatus() {
    const profile = state.profile;
    const toggle = $('profileToggle');
    const duration = $('profileDuration');
    const oneDay = $('profileOneDay');
    const clear = $('profileClear');
    const status = $('profileStatus');
    if (!toggle || !duration || !oneDay || !clear || !status) return;
    toggle.textContent = profile.running ? 'Stop' : 'Start';
    toggle.disabled = !profile.target;
    toggle.classList.toggle('danger', profile.running);
    duration.disabled = profile.running || profile.oneDay;
    oneDay.disabled = profile.running;
    oneDay.checked = profile.oneDay;
    if (document.activeElement !== duration) duration.value = String(profile.durationMin);
    clear.disabled = profile.running || !profile.samples.length;
    let text = '';
    let stateClass = '';
    if (!profile.target) {
      text = '';
    } else if (profile.running) {
      text = 'Recording · ' + fmtRemaining(profile.endsAt - Date.now()) + ' left' + (state.paused ? ' · paused' : '');
      stateClass = 'is-recording';
    } else if (profile.status === 'complete') {
      text = 'Complete';
    } else if (profile.status === 'ended') {
      text = 'Process ended';
    } else if (profile.status === 'stopped') {
      text = 'Stopped';
    } else {
      text = 'Ready';
    }
    status.textContent = text;
    status.className = 'profile-status' + (stateClass ? ' ' + stateClass : '');
    const runMinutes = profile.running || profile.samples.length ? profile.runMinutes : profile.durationMin;
    status.title = runMinutes > PROFILE_LONG_RUN_MIN ? 'One sample per minute' : 'One sample per snapshot';
  }

  function updateProfileTargetLabel() {
    const targetEl = $('profileTarget');
    if (targetEl) targetEl.textContent = profileTargetLabel();
  }

  function renderProfile() {
    if (!$('profileTarget')) return;
    const profile = state.profile;
    const hasTarget = Boolean(profile.target);
    updateProfileTargetLabel();
    $('profileEmpty').classList.toggle('hidden', hasTarget);
    $('profileControls').classList.toggle('hidden', !hasTarget);
    $('profileCards').classList.toggle('hidden', !hasTarget);
    if (!hasTarget) {
      $('profileCards').innerHTML = '';
      renderProfileStatus();
      return;
    }
    renderProfileStatus();
    $('profileCards').innerHTML = PROFILE_METRICS.map(profileCardHtml).join('');
    if (profileHover) {
      const plot = $('profileCards').querySelector('.profile-plot[data-profile-metric="' + profileHover.metric + '"]');
      if (plot) showProfilePoint(plot, profileHover.clientX);
      else profileHover = null;
    }
  }

  function showProfilePoint(plot, clientX) {
    const key = plot.dataset.profileMetric;
    const metric = PROFILE_METRICS.find((item) => item.key === key);
    const samples = state.profile.samples;
    if (!metric || !samples.length) return;
    const box = plot.getBoundingClientRect();
    if (!box.width) return;
    const fraction = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    const geometry = profileGeometry(samples, key);
    const target = geometry.t0 + fraction * (geometry.t1 - geometry.t0);
    let nearest = samples[0];
    for (const sample of samples) {
      if (Math.abs(sample.t - target) < Math.abs(nearest.t - target)) nearest = sample;
    }
    const point = profilePoint(geometry, key, nearest);
    const percentX = (point.x / PROFILE_CHART_WIDTH) * 100;
    const percentY = (point.y / PROFILE_CHART_HEIGHT) * 100;
    const dot = plot.querySelector('.chart-dot');
    const tip = plot.querySelector('.chart-tip');
    if (!dot || !tip) return;
    dot.style.left = percentX + '%';
    dot.style.top = percentY + '%';
    dot.classList.remove('hidden');
    tip.textContent = fmtProfileValue(key, nearest[key]) + ' · ' + fmtProfileTime(nearest.t, profileUsesDates(), true);
    tip.classList.remove('hidden');
    const half = tip.offsetWidth / 2;
    const center = (point.x / PROFILE_CHART_WIDTH) * box.width;
    const minX = Math.min(half + 2, box.width / 2);
    const maxX = Math.max(box.width - half - 2, box.width / 2);
    tip.style.left = Math.min(maxX, Math.max(minX, center)) + 'px';
    if (percentY < 50) {
      tip.style.top = 'auto';
      tip.style.bottom = '0';
    } else {
      tip.style.top = '0';
      tip.style.bottom = 'auto';
    }
    profileHover = { metric: key, clientX };
  }

  function hideProfileHover() {
    profileHover = null;
    const cards = $('profileCards');
    if (!cards) return;
    cards.querySelectorAll('.chart-dot:not(.hidden), .chart-tip:not(.hidden)').forEach((node) => node.classList.add('hidden'));
  }

  function profileTargetFromRow(row) {
    if (!row) return null;
    if (row.dataset.group) return row.dataset.name ? { kind: 'group', name: row.dataset.name } : null;
    const pid = Number(row.dataset.pid);
    return pid > 0 ? { kind: 'process', pid } : null;
  }

  function openProcessMenu(target, clientX, clientY, row) {
    if (!isWindows() || !target) return;
    let label = '';
    let resolved;
    if (target.kind === 'group') {
      if (!target.name || !state.processes.some((item) => item.name === target.name)) return;
      resolved = { kind: 'group', name: target.name };
      label = 'Profile ' + target.name + ' group';
    } else if (target.kind === 'process') {
      const proc = state.processes.find((item) => item.pid === target.pid);
      if (!proc) return;
      resolved = { kind: 'process', pid: proc.pid };
      label = 'Profile ' + proc.name + ' memory';
    } else {
      return;
    }
    processMenuTarget = resolved;
    processMenuRow = row || null;
    const menu = $('processMenu');
    const item = $('profileMenuItem');
    item.textContent = label;
    item.title = label;
    menu.classList.remove('hidden');
    const box = menu.getBoundingClientRect();
    const maxX = Math.max(4, window.innerWidth - box.width - 4);
    const maxY = Math.max(4, window.innerHeight - box.height - 4);
    menu.style.left = Math.min(Math.max(4, clientX), maxX) + 'px';
    menu.style.top = Math.min(Math.max(4, clientY), maxY) + 'px';
    item.focus({ preventScroll: true });
  }

  function hideProcessMenu() {
    const menu = $('processMenu');
    if (!menu) return;
    if (!menu.classList.contains('hidden')) menu.classList.add('hidden');
    processMenuTarget = null;
    processMenuRow = null;
  }

  function openProfileForTarget(target) {
    if (!target) return false;
    if (target.kind === 'process') {
      const proc = state.processes.find((item) => item.pid === target.pid);
      if (!proc) return false;
      setProfileTarget({ kind: 'process', pid: proc.pid, name: proc.name });
    } else if (target.kind === 'group') {
      if (!target.name || !state.processes.some((item) => item.name === target.name)) return false;
      setProfileTarget({ kind: 'group', name: target.name });
    } else {
      return false;
    }
    setActiveTab('profile');
    return true;
  }

  function wireProfileUi() {
    $('profileToggle').addEventListener('click', toggleProfile);
    $('profileClear').addEventListener('click', clearProfile);

    $('profileDuration').addEventListener('change', (event) => {
      const parsed = Math.round(Number(event.target.value));
      const value = Number.isFinite(parsed)
        ? Math.max(1, Math.min(PROFILE_MAX_MINUTES, parsed))
        : state.profile.durationMin;
      state.profile.durationMin = value;
      event.target.value = String(value);
      renderProfileStatus();
    });

    $('profileOneDay').addEventListener('change', (event) => {
      const profile = state.profile;
      if (event.target.checked) {
        profile.savedMinutes = profile.durationMin;
        profile.oneDay = true;
        profile.durationMin = PROFILE_MAX_MINUTES;
      } else {
        profile.oneDay = false;
        profile.durationMin = profile.savedMinutes || 10;
      }
      renderProfileStatus();
    });

    $('profileCards').addEventListener('mousemove', (event) => {
      const plot = event.target.closest('.profile-plot');
      if (plot && state.profile.samples.length) showProfilePoint(plot, event.clientX);
      else hideProfileHover();
    });
    $('profileCards').addEventListener('mouseleave', hideProfileHover);

    $('procsBody').addEventListener('contextmenu', (event) => {
      if (!isWindows()) return;
      const row = event.target.closest('tr');
      if (!row) return;
      event.preventDefault();
      const target = profileTargetFromRow(row);
      if (target) openProcessMenu(target, event.clientX, event.clientY, row);
      else hideProcessMenu();
    });

    $('procsBody').addEventListener('keydown', (event) => {
      if (!isWindows()) return;
      const contextKey = event.key === 'ContextMenu' || event.key === 'Apps' || (event.shiftKey && event.key === 'F10');
      if (!contextKey) return;
      const row = event.target.closest('tr[data-pid], tr[data-group]');
      if (!row) return;
      event.preventDefault();
      const target = profileTargetFromRow(row);
      if (!target) return;
      const rect = row.getBoundingClientRect();
      openProcessMenu(target, rect.left + 48, Math.min(window.innerHeight - 44, rect.bottom), row);
    });

    $('profileMenuItem').addEventListener('click', () => {
      const target = processMenuTarget;
      hideProcessMenu();
      if (!target || !openProfileForTarget(target)) return;
      const profileTab = document.querySelector('.tab[data-tab="profile"]');
      if (profileTab) profileTab.focus({ preventScroll: true });
    });

    document.addEventListener('click', (event) => {
      const menu = $('processMenu');
      if (menu && !menu.contains(event.target)) hideProcessMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const menu = $('processMenu');
      const open = menu && !menu.classList.contains('hidden');
      const row = processMenuRow;
      hideProcessMenu();
      if (open && row && row.isConnected) row.focus({ preventScroll: true });
    });
    window.addEventListener('blur', hideProcessMenu);
    window.addEventListener('resize', hideProcessMenu);
    const wrap = $('procsBody').closest('.table-wrap');
    if (wrap) wrap.addEventListener('scroll', hideProcessMenu, true);
  }

  // Memory is the group's total across its processes. The source is the
  // executable path of a member; protected processes expose none.
  function alertFactsHtml(alert) {
    const hasMem = Number.isFinite(alert.memHigh) && alert.memHigh > 0;
    const mem = hasMem ? 'memory ' + fmtMemoryRange(alert.memLow, alert.memHigh) : '';
    const paths = Array.isArray(alert.sources) && alert.sources.length
      ? alert.sources
      : alert.source
        ? [alert.source]
        : [];
    const common = commonSource(paths);
    const total = Number.isFinite(alert.sourceCount) && alert.sourceCount > paths.length
      ? alert.sourceCount
      : paths.length;
    let source = 'source unknown';
    if (total === 1 && paths.length === 1) source = 'source ' + paths[0];
    else if (total > 1) source = 'source ' + total + ' paths' + (common ? ' in ' + common : '');
    const extra = total > paths.length ? '\n… and ' + (total - paths.length) + ' more' : '';
    const title = paths.length
      ? paths.join('\n') + extra
      : 'Executable path unavailable — protected process or access denied.';
    return (
      '<span class="alert-facts">' +
      (mem ? '<span class="alert-mem">' + escapeHtml(mem) + '</span>' : '') +
      '<span class="alert-source" title="' + escapeHtml(title) + '">' +
      escapeHtml(source) +
      '</span>' +
      '</span>'
    );
  }

  function renderAlerts() {
    const list = $('alertsList');
    const alerts = state.alerts.slice(0, ALERT_LIMIT);
    $('alertsEmpty').classList.toggle('hidden', alerts.length > 0);
    const unread = state.unreadAlerts ? ' · ' + state.unreadAlerts + ' new' : '';
    $('alertsSummary').textContent = alerts.length
      ? alerts.length + ' alert' + (alerts.length === 1 ? '' : 's') + unread
      : 'Group, pinned-port and unknown-listener alerts show up here.';

    list.innerHTML = alerts
      .map((alert) => {
        const group = alert.kind === 'group';
        const open = group && state.openAlert === alert.group;
        return (
          '<li class="alert-item' + (group ? ' is-clickable' : '') + (open ? ' is-open' : '') + '"' +
          (group
            ? ' data-alert-group="' + escapeHtml(alert.group) + '" role="button" tabindex="0" aria-expanded="' +
              (open ? 'true' : 'false') + '"'
            : '') +
          '>' +
          '<span class="ts">' + fmtClock(alert.ts) + '</span>' +
          '<span class="badge alert">' + escapeHtml(alert.kind === 'system' ? 'notice' : alert.kind) + '</span>' +
          '<span class="alert-text">' +
          '<span class="alert-title">' + escapeHtml(alert.title) + '</span>' +
          '<span class="alert-body" title="' + escapeHtml(alert.body) + '">' + escapeHtml(alert.body) + '</span>' +
          (group ? alertFactsHtml(alert) : '') +
          (open ? alertChartHtml(alert) : '') +
          '</span>' +
          '</li>'
        );
      })
      .join('');
    // The list is rebuilt on every count change; put the hover back so the
    // label does not flicker away under a still pointer.
    if (chartHover) {
      const plot = Array.from(list.querySelectorAll('.chart-plot')).find(
        (node) => node.dataset.chartGroup === chartHover.group
      );
      if (plot) showChartPoint(plot, chartHover.clientX);
    }
  }

  function markSortedHeaders(panel) {
    const table = $('panel-' + panel);
    const sort = state.sort[panel];
    table.querySelectorAll('th.sortable').forEach((th) => {
      const active = th.dataset.sort === sort.key;
      th.classList.toggle('is-sorted', active);
      th.classList.toggle('desc', active && sort.dir === -1);
    });
  }

  /* ---------------------------------------------------------------- version */

  // scripts/build.mjs stamps each build with its git commit; a `neu run`
  // development session has no stamp and shows "dev" instead.
  async function showBuildLabel() {
    const label = $('buildLabel');
    const version = 'v' + (typeof NL_APPVERSION !== 'undefined' ? NL_APPVERSION : '');

    let info = null;
    try {
      const response = await fetch('js/build-info.json', { cache: 'no-store' });
      if (response.ok) info = await response.json();
    } catch (error) {
      info = null;
    }

    // `neu run` loads resources/ from disk, so the stamp lying there belongs to
    // the last build and cannot describe the code that is actually running.
    const devRun = typeof NL_RESMODE !== 'undefined' && NL_RESMODE === 'directory';
    label.textContent = version + ' · ' + (!devRun && info && info.commit ? info.commit.slice(0, 7) : 'dev');

    const details = [];
    if (devRun) details.push('Development run: resources/ is loaded from disk, so this is not a built version');
    if (info && info.notes) details.push(info.notes);
    if (info && info.builtAt) details.push('built ' + new Date(info.builtAt).toLocaleString());
    if (info && info.dirty) details.push('built from a tree with uncommitted changes');
    label.title = details.length ? details.join('\n') : 'Development build: no stamped commit';
  }

  /* ------------------------------------------------------------------- tray */

  const countOf = (value, one, many) => value + ' ' + (value === 1 ? one : many);

  function pinnedDownCount() {
    return Array.from(state.pinned.values()).filter((entry) => entry.up === false).length;
  }

  function pinnedStatusSuffix() {
    if (!state.pinned.size) return '';
    const down = pinnedDownCount();
    return ' · ' + state.pinned.size + ' pinned' + (down ? ' (' + down + ' down)' : '');
  }

  function trayIconPath() {
    // Pause and unread alerts each have an icon; the combined icon keeps both
    // marks visible when the two states overlap.
    if (state.paused) {
      return state.unreadAlerts > 0
        ? '/resources/icons/trayIconPausedAlert.png'
        : '/resources/icons/trayIconPaused.png';
    }
    return state.unreadAlerts > 0 ? '/resources/icons/trayIconAlert.png' : '/resources/icons/trayIcon.png';
  }

  // Check that the shell still has Doremon's icon and add it again when it is
  // missing; see native/tray.ps1.
  let trayRepairBusy = false;
  let trayLastCheck = 0;
  async function ensureTrayIcon(force = false) {
    if (!isWindows() || trayRepairBusy) return;
    const now = Date.now();
    if (!force && now - trayLastCheck < TRAY_CHECK_MIN_MS) return;
    trayRepairBusy = true;
    trayLastCheck = now;
    try {
      await TrayRepair.ensure(trayIconPath());
      state.trayChecked = true;
    } catch (error) {
      Neutralino.debug.log('Tray repair failed: ' + ((error && error.message) || error), 'WARNING');
    } finally {
      trayRepairBusy = false;
    }
  }

  async function updateTray() {
    const icon = trayIconPath();
    const pinnedDown = pinnedDownCount();
    const menu = [
      {
        id: 'status',
        text:
          state.scanner.state === 'error'
            ? 'Scanner error'
            : (state.paused ? 'Paused · ' : '') +
              countOf(state.listeners.size, 'port', 'ports') +
              ' · ' +
              countOf(state.processes.length, 'process', 'processes') +
              pinnedStatusSuffix(),
        isDisabled: true,
      },
      { text: '-' },
      { id: 'show', text: 'Open Doremon' },
      { id: 'pause', text: state.paused ? 'Resume monitoring' : 'Pause monitoring', isChecked: state.paused },
      ...(isWindows() ? [{ id: 'autostart', text: 'Start with Windows', isChecked: state.autostart }] : []),
      { text: '-' },
      { id: 'quit', text: 'Quit Doremon' },
    ];

    const signature = JSON.stringify({ icon, menu });
    // Check the in-flight update before the signature: a fast pause then resume
    // can produce the signature that was last applied, and returning there
    // would drop the resume while the pause update is still on its way.
    if (state.trayBusy) {
      // Keep the latest state-change request (pause, alert icon, etc.) even if
      // a previous native update is still in flight.
      state.trayPending = true;
      return;
    }
    if (signature === state.traySignature) return;

    // The counts are the only part of the menu that changes on every snapshot.
    // Keep the rest (icon, pause, autostart, pinned state, scanner error) on an
    // immediate path, and let the counts refresh on a slow cadence.
    const shape = JSON.stringify({
      icon,
      paused: state.paused,
      autostart: state.autostart,
      pinned: state.pinned.size,
      pinnedDown,
      scanner: state.scanner.state,
    });
    const now = Date.now();
    if (shape === state.trayShape && now - state.trayUpdatedAt < TRAY_STATUS_REFRESH_MS) return;

    state.trayBusy = true;
    try {
      await Neutralino.os.setTray({ icon, menuItems: menu });
      state.traySignature = signature;
      // Record the shape only after the tray accepted it; a failed call must
      // not suppress the retry for the next TRAY_STATUS_REFRESH_MS.
      state.trayShape = shape;
      state.trayUpdatedAt = now;
    } catch (error) {
      Neutralino.debug.log('setTray failed: ' + ((error && error.message) || error), 'WARNING');
    } finally {
      state.trayBusy = false;
      if (state.trayPending) {
        state.trayPending = false;
        updateTray();
      }
    }
  }

  /* ------------------------------------------------------------------- ui */

  function setActiveTab(tab) {
    state.tab = tab;
    // Each toolbar control is shown only on the table it affects: the port
    // filters on Ports, the group alert limit and unknown filter on Processes.
    $('groupLimitWrap').classList.toggle('hidden', tab !== 'processes');
    $('unknownWrap').classList.toggle('hidden', tab !== 'processes');
    $('categoryWrap').classList.toggle('hidden', tab !== 'processes');
    $('pinOnlyWrap').classList.toggle('hidden', tab !== 'ports');
    $('allSocketsWrap').classList.toggle('hidden', tab !== 'ports');
    renderFilterChips();
    document.querySelectorAll('.tab').forEach((button) => button.classList.toggle('is-active', button.dataset.tab === tab));
    document.querySelectorAll('.panel').forEach((panel) => panel.classList.toggle('is-active', panel.id === 'panel-' + tab));
    if (tab === 'alerts') markAlertsRead();
    if (tab === 'profile') renderProfile();
    savePrefs();
    updateRowCount();
  }

  function setPidFilter(pid) {
    state.pidFilter = state.pidFilter === pid ? null : pid;
    if (state.pidFilter != null) state.nameFilter = null;
    renderFilterChips();
    render();
  }

  // An Apps row links to Processes the way a process row links to Ports: the
  // target table opens with one name in view, and a chip clears it. The group
  // is expanded so its processes are on screen, not just the summary row.
  function setNameFilter(name) {
    state.nameFilter = name;
    state.pidFilter = null;
    state.expandedGroups.add(groupKey(name));
    setActiveTab('processes');
    render();
  }

  // The tab row holds six buttons and the filter controls on the right. A
  // narrow window can make the two groups wider than the row, so the controls
  // move to a second line and the buttons give up some side padding. Measure
  // with the class off, because the class changes the layout the test reads.
  function fitTabs() {
    const tabs = document.querySelector('.tabs');
    if (!tabs) return;
    tabs.classList.remove('is-tight');
    if (tabs.scrollWidth > tabs.clientWidth) tabs.classList.add('is-tight');
  }

  // Only one filter runs at a time. The PID chip belongs to every table that
  // applies the PID filter: Ports, Processes and Apps. The name chip belongs to
  // Processes alone, the one table it filters.
  function renderFilterChips() {
    const pidChip = $('pidChip');
    const pidTable = state.tab === 'ports' || state.tab === 'processes' || state.tab === 'apps';
    if (state.pidFilter == null || !pidTable) {
      pidChip.classList.add('hidden');
      pidChip.textContent = '';
    } else {
      const proc = state.processes.find((item) => item.pid === state.pidFilter);
      pidChip.classList.remove('hidden');
      pidChip.textContent = 'PID ' + state.pidFilter + (proc ? ' · ' + proc.name : '');
      pidChip.title = 'Clear filter';
    }

    const nameChip = $('nameChip');
    if (!state.nameFilter || state.tab !== 'processes') {
      nameChip.classList.add('hidden');
      nameChip.textContent = '';
    } else {
      nameChip.classList.remove('hidden');
      nameChip.textContent = 'App ' + state.nameFilter;
      nameChip.title = 'Clear filter';
    }
    fitTabs();
  }

  function setScannerStatus(kind, detail) {
    state.scanner = { state: kind, detail: detail || '' };
    if (kind === 'starting') $('statusScanner').textContent = 'Starting scanner…';
    else if (kind === 'running') $('statusScanner').textContent = 'Monitoring · every ' + state.interval / 1000 + 's' + (detail ? ' · ' + detail : '');
    else if (kind === 'paused') $('statusScanner').textContent = 'Paused';
    else if (kind === 'error') $('statusScanner').textContent = 'Scanner not running';

    renderHealth();
  }

  function showStatusWarning(id, label, detail) {
    const warning = $(id);
    warning.textContent = label;
    warning.title = detail;
    warning.classList.remove('hidden');
  }

  function hideStatusWarning(id) {
    $(id).classList.add('hidden');
  }

  // Setup and instance failures both come back on later launches, so the same
  // message is current news. Reuse its stored row instead of stacking
  // duplicates, but make it unread unless the Alerts tab is on screen right now.
  function upsertSystemAlert(title, body) {
    const known = state.alerts.find((alert) => alert.kind === 'system' && alert.title === title && alert.body === body);
    if (known) {
      known.ts = Date.now();
      known.read = alertsOnScreen();
      state.alerts = [known, ...state.alerts.filter((alert) => alert !== known)];
      commitAlertChange();
      return;
    }
    recordAlert('system', title, body);
  }

  // A failed setup may leave notifications unclickable. Keep that in the status
  // bar for the rest of the session, and record it in Alerts so the unread badge
  // and the red tray icon carry it while the window is hidden.
  async function reportNotificationFailure(message) {
    const title = 'Clickable notification setup failed';
    const body = 'Toast setup failed: ' + message + '. Clicking a notification may not bring Doremon back. Restarting Doremon tries again.';
    showStatusWarning('statusNotify', title, body);
    await syncWindowVisibility();
    upsertSystemAlert(title, body);
  }

  // The single-instance probe runs before preferences load, so its failure is
  // reported once the app is up: the status bar for this session, and an Alerts
  // entry so the notice survives and the unread badge carries it.
  function reportInstanceFailure(message) {
    const title = 'Single-instance check failed';
    // Helper errors arrive with newlines and a trailing period of their own.
    const detail = message
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.$/, '');
    const body = 'Could not verify whether Doremon is already running: ' + detail + '. This launch continued, so a second copy may be running.';
    showStatusWarning('statusInstance', title, body);
    upsertSystemAlert(title, body);
  }

  function showError(message) {
    $('errorText').textContent = message;
    $('errorBar').classList.remove('hidden');
  }

  function hideError() {
    $('errorBar').classList.add('hidden');
  }

  function stopAutostartPoll() {
    if (state.autostartPoll !== null) {
      clearInterval(state.autostartPoll);
      state.autostartPoll = null;
    }
    state.autostartPollBusy = false;
  }

  async function refreshAutostart() {
    if (state.autostartBusy || state.autostartPollBusy) return;
    state.autostartPollBusy = true;
    try {
      const enabled = await AutoStart.statusFast();
      if (enabled !== state.autostart) {
        state.autostart = enabled;
        updateTray();
      }
    } catch (error) {
      // Keep the last known state; the next poll or the toggle retries.
    } finally {
      state.autostartPollBusy = false;
    }
  }

  function startAutostartPoll() {
    if (!isWindows()) return;
    stopAutostartPoll();
    refreshAutostart();
    state.autostartPoll = setInterval(refreshAutostart, AUTOSTART_POLL_MS);
  }

  function togglePause() {
    state.paused = !state.paused;
    const button = $('pauseBtn');
    button.textContent = state.paused ? 'Resume' : 'Pause';
    button.classList.toggle('is-paused', state.paused);
    if (state.paused) {
      Scanner.stop();
      setScannerStatus('paused');
      startAutostartPoll();
    } else {
      stopAutostartPoll();
      Scanner.start(state.interval);
    }
    renderProfileStatus();
    updateTray();
  }

  async function toggleAutostart() {
    if (state.autostartBusy) return;
    if (typeof NL_RESMODE !== 'undefined' && NL_RESMODE === 'directory') {
      showError('Start with Windows works in the packaged app, not under `neu run`.');
      return;
    }
    state.autostartBusy = true;
    let current = state.autostart;
    try {
      current = await AutoStart.statusFast();
    } catch (error) {
      try {
        current = await AutoStart.status();
      } catch (ignored) {
        // Both reads failed; the displayed state is the best fallback.
      }
    }
    state.autostart = current;
    const next = !current;
    try {
      await AutoStart.set(next);
      state.autostart = next;
      hideError();
      flashStatus(next ? 'Doremon will start with Windows' : 'Doremon will no longer start with Windows');
    } catch (error) {
      showError('Could not change Start with Windows: ' + ((error && error.message) || error));
    } finally {
      state.autostartBusy = false;
      updateTray();
    }
  }

  function startScanner() {
    state.paused = false;
    $('pauseBtn').textContent = 'Pause';
    $('pauseBtn').classList.remove('is-paused');
    stopAutostartPoll();
    Scanner.start(state.interval);
    updateTray();
  }

  function flashStatus(text) {
    const hint = $('statusHint');
    hint.textContent = text;
    clearTimeout(state.hintTimer);
    state.hintTimer = setTimeout(() => {
      hint.textContent = STATUS_HINT;
    }, 6000);
  }

  async function handleAction(action, pid) {
    if (!pid) return;
    const proc = state.processes.find((item) => item.pid === pid);
    const label = (proc ? proc.name : 'PID ' + pid) + ' (' + pid + ')';

    if (pid <= 4) {
      showError('PID ' + pid + ' is a protected system process.');
      return;
    }
    if (pid === Number(NL_PID)) {
      showError('Doremon will not act on its own process.');
      return;
    }

    // Every state-changing action is confirmed first.
    if (action === 'kill' || action === 'suspend') {
      const kill = action === 'kill';
      const choice = await Neutralino.os.showMessageBox(
        kill ? 'Kill process?' : 'Suspend process?',
        label + (kill ? '\n\nUnsaved work in this process will be lost.' : '\n\nIts threads will be frozen until you resume it.'),
        'YES_NO',
        kill ? 'WARNING' : 'QUESTION'
      );
      if (String(choice || '').toUpperCase() !== 'YES') return;
    }

    try {
      await ProcActions.run(action, pid);
    } catch (error) {
      showError('Could not ' + action + ' ' + label + ': ' + ((error && error.message) || error));
      return;
    }

    if (action === 'suspend') state.suspended.add(pid);
    else if (action === 'resume') state.suspended.delete(pid);
    if (action === 'kill') state.processes = state.processes.filter((item) => item.pid !== pid);

    hideError();
    flashStatus({ kill: 'Killed', suspend: 'Suspended', resume: 'Resumed' }[action] + ' ' + label);
    render();
  }

  async function quit() {
    bridgeQuitting = true;
    try {
      await Scanner.stop();
    } catch (error) {
      /* ignore */
    }
    // A deferred alert save may still be pending; write it before leaving.
    flushPrefs();
    // The last pin or tab change is saved asynchronously; let it land first.
    await prefsWrite.catch(() => {});
    await Instance.release();
    await Neutralino.app.exit();
  }

  // A scanner that dies quietly looks like a quiet machine, so the status bar
  // carries the age of the last snapshot and which pass produced it. Two
  // intervals without one turns the dot amber; a snapshot that never arrives
  // past the same grace period, or a stopped scanner with none, turns it red.
  function renderHealth() {
    const health = $('statusHealth');
    const age = state.lastSnapshotAt ? Date.now() - state.lastSnapshotAt : null;
    const overdueAfter = Math.max(4000, state.interval * 2 + 500);
    const sources = state.snapshotSources;
    const seconds = age === null ? 0 : Math.max(0, Math.round(age / 1000));
    const ageText = seconds < 60 ? seconds + 's' : fmtAge(age);

    let kind;
    let text;
    if (state.paused) {
      kind = 'idle';
      text = age === null ? 'paused · no snapshot' : 'paused · ' + ageText + ' ago';
    } else if (age === null) {
      if (state.scanner.state === 'error') {
        kind = 'missing';
        text = 'no snapshot · scanner stopped';
      } else if (Date.now() - state.startedAt > overdueAfter) {
        kind = 'missing';
        text = 'no snapshot yet';
      } else {
        kind = 'idle';
        text = 'waiting for first snapshot…';
      }
    } else if (age > overdueAfter) {
      kind = 'stale';
      text = 'stale · ' + ageText + ' ago';
    } else {
      kind = 'ok';
      text = ageText + ' ago';
    }

    let path = '';
    if (age !== null && sources && sources.processes && sources.sockets) {
      path = sources.processes === sources.sockets
        ? sources.processes
        : sources.processes + '+' + sources.sockets;
    }
    $('healthText').textContent = path ? text + ' · ' + path : text;
    health.classList.toggle('is-ok', kind === 'ok');
    health.classList.toggle('is-stale', kind === 'stale');
    health.classList.toggle('is-missing', kind === 'missing');
    health.classList.toggle('is-idle', kind === 'idle');
    health.title =
      'Last snapshot ' + (age === null ? 'never received' : ageText + ' ago') +
      (age !== null && sources ? ' · process pass ' + sources.processes + ', socket pass ' + sources.sockets : '') +
      (kind === 'stale' ? ' · overdue, the scanner may be stuck' : '');
  }

  let lastTickAt = 0;

  function tick() {
    const now = Date.now();
    if (lastTickAt && now - lastTickAt > TRAY_WAKE_GAP_MS) ensureTrayIcon(true);
    lastTickAt = now;
    renderHealth();
    tickProfile();
    if (state.scanner.state === 'running' && state.lastSnapshotAt) {
      $('statusScanner').textContent = 'Monitoring · every ' + state.interval / 1000 + 's';
    }
  }

  /* ---------------------------------------------------------------- prefs */

  function logPrefsFailure(message) {
    Neutralino.debug.log(message, 'WARNING').catch(() => {});
  }

  // Neutralino reports an unreadable file with the same missing-key code as a
  // first run. Listing the folder does not open the file, so an entry that is
  // there means the read failed. If the folder cannot be listed, treat the file
  // as present when the app folder still has a .storage entry; a first run is
  // only a missing storage folder, and failing closed cannot overwrite data.
  async function prefsFileExists() {
    const folder = NL_PATH + '/.storage';
    try {
      const entries = await Neutralino.filesystem.readDirectory(folder);
      return entries.some((entry) => entry.entry === PREFS_KEY + '.neustorage');
    } catch (error) {
      try {
        const entries = await Neutralino.filesystem.readDirectory(NL_PATH);
        return entries.some((entry) => entry.entry === '.storage');
      } catch (parentError) {
        return true;
      }
    }
  }

  // Writes are queued in call order so a slower earlier save cannot overwrite a
  // newer one, and quit() can wait for the last one. A failure is logged once
  // per failure streak instead of silently explaining nothing about why nothing
  // persists (for example, an executable folder that is read-only).
  let prefsWrite = Promise.resolve();
  let prefsWriteFailed = false;
  let prefsReadFailed = false;
  let prefsSaveTimer = null;

  async function loadPrefs() {
    let raw;
    try {
      raw = await Neutralino.storage.getData(PREFS_KEY);
    } catch (error) {
      const code = error && error.code;
      // A missing key is the ordinary first run, but an unreadable file reports
      // the same code. Only skip when the file really is absent; any other
      // failure must not overwrite stored pins and history with the defaults.
      if (code === 'NE_ST_NOSTKEX' && !(await prefsFileExists())) return;
      prefsReadFailed = true;
      const message = 'Could not read saved preferences: ' + ((error && error.message) || error);
      logPrefsFailure(message);
      showStatusWarning('statusPrefs', 'Preferences could not be read', message + ' The stored file was left untouched; restart Doremon to try again.');
      return;
    }
    try {
      const prefs = JSON.parse(raw);
      if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('not a JSON object');
      if ([1000, 2000, 5000].includes(prefs.interval)) state.interval = prefs.interval;
      if (typeof prefs.showAllSockets === 'boolean') state.showAllSockets = prefs.showAllSockets;
      if (typeof prefs.hideUdp === 'boolean') state.hideUdp = prefs.hideUdp;
      if (typeof prefs.alertUnknown === 'boolean') state.alertUnknown = prefs.alertUnknown;
      if (['ports', 'processes', 'apps', 'activity', 'alerts', 'profile'].includes(prefs.tab)) state.tab = prefs.tab;
      if (typeof prefs.pinOnly === 'boolean') state.pinOnly = prefs.pinOnly;
      if (typeof prefs.unknownOnly === 'boolean') state.unknownOnly = prefs.unknownOnly;
      if (['all', 'apps', 'background', 'windows'].includes(prefs.procCategory)) state.procCategory = prefs.procCategory;
      if (Number.isFinite(prefs.groupLimit)) state.groupLimit = Math.max(0, Math.min(9999, Math.round(prefs.groupLimit)));
      if (Array.isArray(prefs.expandedGroups)) {
        state.expandedGroups = new Set(prefs.expandedGroups.filter((name) => typeof name === 'string'));
      }
      // Builds before the native socket pass labelled UDP pins `tudp`, a name the
      // scanner no longer reports. Rewrite those pins to `udp` or they would read
      // as down and alert on the first snapshot.
      let pinsMigrated = false;
      if (Array.isArray(prefs.pinned)) {
        state.pinned = new Map();
        for (const item of prefs.pinned) {
          if (!item || typeof item.port !== 'number') continue;
          let proto = String(item.proto || 'tcp').toLowerCase();
          if (proto === 'tudp') {
            proto = 'udp';
            pinsMigrated = true;
          }
          state.pinned.set(pinKey(proto, item.port), { proto, port: item.port, up: null });
        }
      }
      if (Array.isArray(prefs.alerts)) {
        const loaded = prefs.alerts
          .filter((alert) => alert && Number.isFinite(alert.ts) && typeof alert.title === 'string' && typeof alert.body === 'string')
          .slice(0, ALERT_LIMIT)
          .map((alert) => {
            const title = alert.title.slice(0, 200);
            const kind = ALERT_KINDS.has(alert.kind) ? alert.kind : 'group';
            const item = {
              ts: alert.ts,
              kind,
              title,
              body: alert.body.slice(0, 500),
              read: Boolean(alert.read),
            };
            if (kind === 'group') {
              const name = typeof alert.name === 'string' && alert.name
                ? alert.name
                : title.replace(/^Many /, '').replace(/ processes$/, '');
              item.group = typeof alert.group === 'string' && alert.group ? alert.group : groupKey(name);
              item.name = name;
              item.count = Number.isFinite(alert.count) ? alert.count : null;
              item.peak = Number.isFinite(alert.peak) ? alert.peak : item.count;
              item.base = Number.isFinite(alert.base) ? alert.base : item.count;
              item.toastedCount = Number.isFinite(alert.toastedCount) ? alert.toastedCount : item.count;
              item.over = typeof alert.over === 'boolean' ? alert.over : true;
              item.memLow = Number.isFinite(alert.memLow) ? alert.memLow : null;
              item.memHigh = Number.isFinite(alert.memHigh) ? alert.memHigh : null;
              item.source = typeof alert.source === 'string' ? alert.source : '';
              item.sources = Array.isArray(alert.sources)
                ? alert.sources.filter((path) => typeof path === 'string' && path).slice(0, GROUP_SOURCE_LIMIT)
                : [];
              item.sourceCount = Number.isFinite(alert.sourceCount)
                ? Math.max(alert.sourceCount, item.sources.length)
                : item.sources.length;
              // The graph is a session record; it starts with one point at the
              // saved count. A row saved without a count gets no point, so the
              // chart cannot draw NaN.
              item.samples = Number.isFinite(item.count) ? [{ t: Date.now(), c: item.count }] : [];
            }
            return item;
          });
        // Older builds added a row for every crossing, so one name could fill
        // the list. Keep the newest row per group and drop the rest.
        const seenGroups = new Set();
        state.alerts = loaded.filter((alert) => {
          if (alert.kind !== 'group') return true;
          if (seenGroups.has(alert.group)) return false;
          seenGroups.add(alert.group);
          return true;
        });
        recountUnread();
      }
      if (Array.isArray(prefs.events)) {
        state.events = [];
        state.eventSeq = 0;
        for (const event of prefs.events) {
          if (state.events.length >= EVENT_LIMIT) break;
          if (!event || typeof event !== 'object') continue;
          if (!Number.isFinite(event.ts)) continue;
          if (event.kind !== 'opened' && event.kind !== 'closed') continue;
          if (typeof event.proto !== 'string' || typeof event.name !== 'string') continue;
          if (!Number.isFinite(event.port) || event.port < 0 || event.port > 65535) continue;
          if (!Number.isFinite(event.pid) || event.pid < 0) continue;
          state.events.push({
            id: ++state.eventSeq,
            ts: event.ts,
            kind: event.kind,
            proto: event.proto.slice(0, 16).toLowerCase(),
            port: Math.round(event.port),
            pid: Math.round(event.pid),
            name: event.name.slice(0, 200),
            addr: typeof event.addr === 'string' ? event.addr.slice(0, 300) : '',
          });
        }
        state.eventCount = state.events.length;
      }
      // Persist the rewrite once the whole file has loaded, so the save carries
      // the values parsed above rather than defaults for the blocks not yet read.
      if (pinsMigrated) savePrefs();
    } catch (error) {
      // The value is unusable. Leave a trace; the next save replaces it with
      // the defaults loaded above.
      logPrefsFailure('Could not read saved preferences: ' + ((error && error.message) || error));
    }
  }

  function prefsPayload() {
    return JSON.stringify({
      interval: state.interval,
      showAllSockets: state.showAllSockets,
      hideUdp: state.hideUdp,
      alertUnknown: state.alertUnknown,
      tab: state.tab,
      pinOnly: state.pinOnly,
      unknownOnly: state.unknownOnly,
      procCategory: state.procCategory,
      expandedGroups: Array.from(state.expandedGroups),
      groupLimit: state.groupLimit,
      events: state.events.slice(0, EVENT_LIMIT).map((event) => ({
        ts: event.ts,
        kind: event.kind,
        proto: event.proto,
        port: event.port,
        pid: event.pid,
        name: event.name,
        addr: event.addr || '',
      })),
      alerts: state.alerts.slice(0, ALERT_LIMIT).map((alert) => {
        const item = {
          ts: alert.ts,
          kind: alert.kind,
          title: alert.title,
          body: alert.body,
          read: alert.read,
        };
        if (alert.kind === 'group') {
          item.group = alert.group;
          item.name = alert.name;
          item.count = alert.count;
          item.peak = alert.peak;
          item.base = alert.base;
          item.toastedCount = alert.toastedCount;
          item.over = alert.over;
          item.memLow = alert.memLow;
          item.memHigh = alert.memHigh;
          item.source = alert.source;
          item.sources = Array.isArray(alert.sources) ? alert.sources.slice(0, GROUP_SOURCE_LIMIT) : [];
          item.sourceCount = alert.sourceCount;
        }
        return item;
      }),
      pinned: Array.from(state.pinned.values()).map((entry) => ({ proto: entry.proto, port: entry.port })),
    });
  }

  // Coalesced save: the first deferred change starts one timer; later changes
  // ride on it, so the file is written once per delay at most. Any immediate
  // save clears it and writes the latest state.
  function schedulePrefsSave() {
    if (prefsSaveTimer) return;
    prefsSaveTimer = setTimeout(() => {
      prefsSaveTimer = null;
      savePrefs();
    }, PREFS_SAVE_DELAY_MS);
  }

  function flushPrefs() {
    if (prefsSaveTimer) savePrefs();
  }

  function savePrefs() {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
    }
    if (prefsReadFailed) return;
    const payload = prefsPayload();
    prefsWrite = prefsWrite
      .catch(() => {})
      .then(() => Neutralino.storage.setData(PREFS_KEY, payload))
      .then(
        () => {
          prefsWriteFailed = false;
          hideStatusWarning('statusPrefs');
        },
        (error) => {
          if (prefsWriteFailed) return;
          prefsWriteFailed = true;
          const message = 'Could not save preferences: ' + ((error && error.message) || error);
          logPrefsFailure(message);
          showStatusWarning('statusPrefs', 'Preferences not saved', message + ' The folder holding Doremon must be writable.');
        }
      );
  }

  /* ------------------------------------------------------------------ wire */

  /* ------------------------------------------------------------ connection */

  let bridgeBusy = false;
  let bridgeQuitting = false;
  let bridgeLastOkAt = 0;
  let bridgeLastOkPerf = 0;
  let bridgeLastTickAt = 0;
  let bridgeLastTickPerf = 0;
  let bridgeChecks = 0;

  function fmtMs(value) {
    return value === null || value === undefined ? 'unknown' : value + 'ms';
  }

  // The socket is already dead when a probe times out, so Neutralino.debug.log
  // (which travels over it) cannot record anything at that moment. Park the
  // numbers in localStorage and write them to the log file from the reloaded
  // window, which has a fresh bridge.
  function recordBridgeLoss(source, tickGapMs, tickGapPerfMs) {
    // A deliberate quit also closes the socket; that is not a lost bridge, and
    // an existing record is the first failure, which is the one worth keeping
    // (a close event can arrive right after the timeout that caused a reload).
    if (bridgeQuitting) return;
    const now = Date.now();
    const sinceLastOkMs = bridgeLastOkAt ? now - bridgeLastOkAt : null;
    const sinceLastOkPerfMs = bridgeLastOkPerf ? performance.now() - bridgeLastOkPerf : null;
    const detail = {
      source: source,
      at: now,
      sinceLastOkMs: sinceLastOkMs,
      // Positive drift means the wall clock ran while the monotonic clock did
      // not, which is what a machine suspend looks like from inside the page.
      clockDriftMs:
        sinceLastOkMs === null || sinceLastOkPerfMs === null
          ? null
          : sinceLastOkMs - sinceLastOkPerfMs,
      tickGapMs: tickGapMs,
      tickGapPerfMs: tickGapPerfMs,
      checks: bridgeChecks,
    };
    try {
      if (!localStorage.getItem(WATCHDOG_KEY)) {
        localStorage.setItem(WATCHDOG_KEY, JSON.stringify(detail));
      }
    } catch (error) {
      /* logging is best effort; recovery must still run */
    }
  }

  function reportBridgeFailure() {
    let detail = null;
    try {
      detail = JSON.parse(localStorage.getItem(WATCHDOG_KEY) || 'null');
    } catch (error) {
      return;
    }
    if (!detail || !detail.at) return;
    const message =
      'Bridge watchdog: ' +
      (detail.source === 'timeout' ? 'probe timed out' : 'connection closed') +
      ' at ' +
      new Date(detail.at).toISOString() +
      '; last successful check ' +
      fmtMs(detail.sinceLastOkMs) +
      ' earlier (' +
      detail.checks +
      ' checks since load); timer fired ' +
      fmtMs(detail.tickGapMs) +
      ' after the previous one (' +
      BRIDGE_CHECK_MS +
      'ms schedule), monotonic ' +
      fmtMs(detail.tickGapPerfMs) +
      '; clock drift ' +
      fmtMs(detail.clockDriftMs);
    Promise.resolve(Neutralino.debug.log(message, 'WARNING')).then(
      () => {
        try {
          localStorage.removeItem(WATCHDOG_KEY);
        } catch (error) {
          /* ignore */
        }
      },
      () => {
        /* keep the record for the next reload */
      }
    );
  }

  // Reload rather than reconnect: Neutralino 6.10 keeps its socket private and
  // refuses a second init(), so the page cannot open a fresh one itself.
  function reloadForReconnect() {
    const now = Date.now();
    let last = 0;
    try {
      last = Number(sessionStorage.getItem('doremon.reconnectedAt')) || 0;
    } catch (error) {
      /* sessionStorage can be unavailable; a reload is still safe */
    }
    if (now - last < RECONNECT_MIN_MS) return;
    try {
      sessionStorage.setItem('doremon.reconnectedAt', String(now));
    } catch (error) {
      /* ignore */
    }
    location.reload();
  }

  function checkNativeBridge() {
    if (bridgeBusy) return;
    bridgeBusy = true;
    const startedAt = Date.now();
    const startedPerf = performance.now();
    // How late this tick fired tells a suspended or frozen renderer (timers
    // stop, then fire late) from an ordinary check against a dead socket.
    const tickGapMs = bridgeLastTickAt ? startedAt - bridgeLastTickAt : null;
    const tickGapPerfMs = bridgeLastTickPerf ? startedPerf - bridgeLastTickPerf : null;
    bridgeLastTickAt = startedAt;
    bridgeLastTickPerf = startedPerf;
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      bridgeBusy = false;
      setWindowVisible(false);
      recordBridgeLoss('timeout', tickGapMs, tickGapPerfMs);
      reloadForReconnect();
    }, BRIDGE_TIMEOUT_MS);

    const finish = () => {
      // A rejected call still proves the socket is alive; only a timeout means
      // the native bridge is gone.
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      bridgeBusy = false;
      bridgeLastOkAt = Date.now();
      bridgeLastOkPerf = performance.now();
      bridgeChecks += 1;
    };
    const visibilityAtStart = visibilityEpoch;
    Promise.resolve(Neutralino.window.isVisible())
      .then(
        (visible) => {
          if (settled) return;
          // The probe is also the safety net for a missed windowShow/windowHide
          // or a rejected start-up probe. Ignore an answer that predates a newer
          // transition, and fail closed if the probe itself failed.
          if (visibilityEpoch === visibilityAtStart) setWindowVisible(visible);
          finish();
        },
        () => {
          if (settled) return;
          if (visibilityEpoch === visibilityAtStart) setWindowVisible(false);
          finish();
        }
      )
      .catch(() => {
        if (settled) return;
        if (visibilityEpoch === visibilityAtStart) setWindowVisible(false);
        finish();
      });
  }

  function setSettingsTab(name) {
    document.querySelectorAll('[data-settings-tab]').forEach((button) => {
      const active = button.dataset.settingsTab === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-settings-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.settingsPanel !== name);
    });
  }

  function openSettings() {
    setSettingsTab('help');
    $('settingsBackdrop').classList.remove('hidden');
    $('settingsBtn').setAttribute('aria-expanded', 'true');
    $('settingsClose').focus();
  }

  function closeSettings() {
    $('settingsBackdrop').classList.add('hidden');
    $('settingsBtn').setAttribute('aria-expanded', 'false');
    $('settingsBtn').focus();
  }

  function wireUi() {
    $('search').addEventListener('input', (event) => {
      state.query = event.target.value.trim().toLowerCase();
      render();
    });

    $('interval').addEventListener('change', (event) => {
      state.interval = Number(event.target.value) || 2000;
      savePrefs();
      setScannerStatus(state.paused ? 'paused' : 'starting');
      if (state.paused) {
        $('statusScanner').textContent = 'Paused';
      } else {
        Scanner.start(state.interval);
      }
    });

    $('pauseBtn').addEventListener('click', togglePause);
    $('settingsBtn').addEventListener('click', openSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('settingsBackdrop').addEventListener('click', (event) => {
      if (event.target === $('settingsBackdrop')) closeSettings();
    });
    document.querySelectorAll('[data-settings-tab]').forEach((button) => {
      button.addEventListener('click', () => setSettingsTab(button.dataset.settingsTab));
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('settingsBackdrop').classList.contains('hidden')) closeSettings();
    });
    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-clear-filters]')) {
        event.preventDefault();
        clearFilters();
      }
    });
    window.addEventListener('beforeunload', flushPrefs);

    wireProfileUi();

    $('retryBtn').addEventListener('click', () => {
      hideError();
      startScanner();
    });
    $('dismissBtn').addEventListener('click', hideError);

    $('allSockets').addEventListener('change', (event) => {
      state.showAllSockets = event.target.checked;
      savePrefs();
      render();
    });

    $('hideUdp').addEventListener('change', (event) => {
      state.hideUdp = event.target.checked;
      if (state.hideUdp) {
        // Turning the filter on clears the UDP churn already listed; the tally
        // keeps those removals visible in the header.
        const kept = state.events.filter((entry) => !hidesEvent(entry));
        state.hiddenUdp += state.events.length - kept.length;
        state.events = kept;
      }
      savePrefs();
      renderActivity();
    });

    $('alertUnknown').addEventListener('change', (event) => {
      state.alertUnknown = event.target.checked;
      savePrefs();
    });

    $('pinOnly').addEventListener('change', (event) => {
      state.pinOnly = event.target.checked;
      savePrefs();
      render();
    });

    $('groupLimit').addEventListener('change', (event) => {
      const parsed = Number(event.target.value);
      const value = Number.isFinite(parsed) ? Math.max(0, Math.min(9999, Math.round(parsed))) : state.groupLimit;
      state.groupLimit = value;
      event.target.value = String(value);
      savePrefs();
      // A lowered limit can flag groups that are already running.
      checkGroupLimits(processGroups(state.processes, state.sort.processes));
      renderProcesses();
    });

    $('unknownOnly').addEventListener('change', (event) => {
      state.unknownOnly = event.target.checked;
      savePrefs();
      renderProcesses();
    });

    $('procCategory').addEventListener('change', (event) => {
      state.procCategory = event.target.value;
      savePrefs();
      renderProcesses();
    });

    $('clearEvents').addEventListener('click', () => {
      state.events = [];
      state.eventCount = 0;
      state.hiddenUdp = 0;
      savePrefs();
      renderStats();
      renderActivity();
    });

    $('clearAlerts').addEventListener('click', () => {
      state.alerts = [];
      state.openAlert = null;
      commitAlertChange();
    });

    const alertRow = (event) => event.target.closest('[data-alert-group]');
    $('alertsList').addEventListener('click', (event) => {
      const item = alertRow(event);
      if (item) toggleAlertGroup(item.dataset.alertGroup);
    });
    $('alertsList').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const item = alertRow(event);
      if (!item) return;
      event.preventDefault();
      toggleAlertGroup(item.dataset.alertGroup);
    });
    $('alertsList').addEventListener('mousemove', (event) => {
      const plot = event.target.closest('.chart-plot');
      if (plot) showChartPoint(plot, event.clientX);
      else hideChartPoints();
    });
    $('alertsList').addEventListener('mouseleave', hideChartPoints);

    document.querySelectorAll('.tab').forEach((button) => {
      button.addEventListener('click', () => setActiveTab(button.dataset.tab));
    });

    window.addEventListener('resize', () => {
      fitTabs();
      fitStatValues();
    });

    document.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const panel = th.closest('.panel').id.replace('panel-', '');
        const sort = state.sort[panel];
        if (sort.key === th.dataset.sort) sort.dir = -sort.dir;
        else {
          sort.key = th.dataset.sort;
          sort.dir = ['name', 'proto', 'state', 'addr'].includes(sort.key) ? 1 : -1;
        }
        render();
      });
    });

    $('portsBody').addEventListener('click', (event) => {
      const pinButton = event.target.closest('button[data-pin-port]');
      if (pinButton) {
        event.stopPropagation();
        togglePin(pinButton.dataset.pinProto, Number(pinButton.dataset.pinPort));
        return;
      }
      const row = event.target.closest('tr');
      if (!row) return;
      const pid = Number(row.dataset.pid);
      if (pid > 0) setPidFilter(pid);
    });

    $('procsBody').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (button) {
        event.stopPropagation();
        handleAction(button.dataset.action, Number(button.dataset.pid));
        return;
      }
      const groupRow = event.target.closest('tr[data-group]');
      if (groupRow) {
        const key = groupRow.dataset.group;
        if (state.expandedGroups.has(key)) state.expandedGroups.delete(key);
        else state.expandedGroups.add(key);
        savePrefs();
        renderProcesses();
        return;
      }
      const row = event.target.closest('tr');
      if (!row || !row.dataset.pid) return;
      state.pidFilter = Number(row.dataset.pid);
      state.nameFilter = null;
      renderFilterChips();
      setActiveTab('ports');
      render();
    });

    $('appsBody').addEventListener('click', (event) => {
      const row = event.target.closest('tr[data-app]');
      if (row) setNameFilter(row.dataset.app);
    });

    $('pidChip').addEventListener('click', () => {
      state.pidFilter = null;
      renderFilterChips();
      render();
    });

    $('nameChip').addEventListener('click', () => {
      state.nameFilter = null;
      renderFilterChips();
      render();
    });

    Neutralino.events.on('trayMenuItemClicked', async (event) => {
      const id = (event.detail && event.detail.id) || '';
      if (id === 'show') {
        showWindow();
      } else if (id === 'pause') {
        togglePause();
      } else if (id === 'autostart') {
        toggleAutostart();
      } else if (id === 'quit') {
        quit();
      }
    });

    Neutralino.events.on('serverOffline', () => {
      recordBridgeLoss('close event', null, null);
      reloadForReconnect();
    });

    Neutralino.events.on('windowClose', hideWindow);

    Neutralino.events.on('windowShow', () => {
      setWindowVisible(true);
      render();
      ensureTrayIcon();
    });

    Neutralino.events.on('windowHide', () => {
      setWindowVisible(false);
    });

    // The toast protocol handler raises the window with the Win32 ShowWindow,
    // outside Neutralino's window API. Focus and restore events cover that path
    // even if it does not emit windowShow.
    const markWindowVisible = () => {
      setWindowVisible(true);
      ensureTrayIcon();
    };
    Neutralino.events.on('windowFocus', markWindowVisible);
    Neutralino.events.on('windowRestore', markWindowVisible);
    // A page visibility change can arrive without a matching window event, so
    // reconcile with native visibility instead of trusting the page.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncWindowVisibility();
    });
  }

  /* ------------------------------------------------------------------ init */

  async function init() {
    Neutralino.init();
    // Two monitors would fight over the scanner lock, the tray icon and the
    // pins; a second launch raises the running window, says so and leaves.
    const instance = await Instance.guard();
    if (instance.role === 'secondary') {
      await Neutralino.app.exit();
      return;
    }
    setInterval(checkNativeBridge, BRIDGE_CHECK_MS);
    reportBridgeFailure();
    wireUi();
    await loadPrefs();
    // Restore the saved tab only after native visibility is known, so a launch
    // hidden in the tray cannot mark alerts read.
    await syncWindowVisibility();

    Notifier.onSetupFailure(reportNotificationFailure);
    if (instance.error) reportInstanceFailure(instance.error);

    $('interval').value = String(state.interval);
    $('allSockets').checked = state.showAllSockets;
    $('hideUdp').checked = state.hideUdp;
    $('alertUnknown').checked = state.alertUnknown;
    $('pinOnly').checked = state.pinOnly;
    $('unknownOnly').checked = state.unknownOnly;
    $('procCategory').value = state.procCategory;
    $('groupLimit').value = String(state.groupLimit);
    if (!isWindows()) {
      const profileTab = document.querySelector('.tab[data-tab="profile"]');
      if (profileTab) profileTab.classList.add('hidden');
      if (state.tab === 'profile') state.tab = 'ports';
    }
    setActiveTab(state.tab);
    renderAlerts();
    renderActivity();
    updateRowCount();
    renderStats();

    Scanner.init({
      snapshot: buildSnapshot,
      status: (kind, detail) => {
        // A (re)started scanner has no previous counters to diff against, so
        // clear them to avoid a bogus CPU spike on the first new snapshot.
        if (kind === 'starting') {
          state.prevTs = 0;
          state.prevCpu = new Map();
        }
        setScannerStatus(kind, kind === 'running' && detail && detail.pid ? 'pid ' + detail.pid : '');
        if (kind === 'running') hideError();
        updateTray();
      },
      error: (message) => {
        Neutralino.debug.log('Scanner error: ' + message, 'ERROR');
        showError(message);
        setScannerStatus('error');
        updateTray();
      },
    });

    setScannerStatus('starting');
    updateTray();

    // The Run key and its Task Manager switch are the source of truth for the
    // tray tick. The scanner also reports changes on every snapshot.
    AutoStart.status()
      .then((enabled) => {
        state.autostart = enabled;
        updateTray();
      })
      .catch(() => {});

    Scanner.start(state.interval);
    setInterval(tick, 1000);
    await showBuildLabel();
  }

  document.addEventListener('DOMContentLoaded', init);
})();

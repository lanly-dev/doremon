// Doremon Windows tray repair bridge.
//
// Neutralino 6.10's TaskbarCreated handler uses a separate, empty tray record,
// so after Explorer restarts it cannot add the icon again. os.setTray only
// sends NIM_MODIFY, which also does nothing when the icon is gone. This bridge
// runs native/tray.ps1, which checks the icon on Doremon's window and adds it
// again when the shell has lost it.

const TrayRepair = (() => {
  const SCRIPT = { source: 'native/tray.ps1', name: 'tray.ps1' };

  async function iconBase64(path) {
    // os.setTray takes a resource path under /resources/, while the webview
    // serves the document root at /.
    const response = await fetch(path.replace(/^\/resources\//, '/'));
    if (!response.ok) throw new Error('Tray icon unavailable: HTTP ' + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  async function ensure(iconPath) {
    const pid = Number(await Neutralino.app.getProcessId());
    const icon64 = await iconBase64(iconPath);
    await ScriptRunner.run({
      source: SCRIPT.source,
      name: SCRIPT.name,
      args: ['-TargetPid', String(pid), '-Icon64', icon64],
    });
  }

  return { ensure };
})();

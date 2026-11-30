// Doremon native helper runner.
//
// Neutralino bundles resources, so a native helper is not on disk at run time.
// Each bridge fetches its script over the app's own resource server and leaves
// a copy where the platform interpreter can execute it. This is the single
// copy of that logic: the fetch, the interpreter command line, and the
// "OK" / "ERR:<message>" contract the short-lived helpers share.

const ScriptRunner = (() => {
  const platform = () => (typeof NL_OS === 'string' && NL_OS) || 'Windows';

  function join(dir, name) {
    const sep = dir.includes('\\') ? '\\' : '/';
    return dir.replace(/[\\/]+$/, '') + sep + name;
  }

  // Temp suits a helper this session runs straight away. `durable` is for a
  // path something else may run much later — the toast protocol handler that
  // lives in the registry — where temp cleanup would take the script with it.
  async function folder(durable) {
    if (durable) {
      const local = await Neutralino.os.getEnv('LOCALAPPDATA').catch(() => '');
      if (local) {
        const dir = join(join(local, 'Doremon'), 'native');
        // createDirectory throws when the directory already exists, and this one
        // is meant to outlive the session, so create it only when it is missing.
        const exists = await Neutralino.filesystem.getStats(dir).then(() => true).catch(() => false);
        if (!exists) await Neutralino.filesystem.createDirectory(dir);
        return dir;
      }
    }
    return Neutralino.os.getPath('temp');
  }

  // Written on every call, so a copy that has since disappeared is simply
  // remade instead of failing until the app restarts.
  async function path(source, name, options = {}) {
    const url = '/' + source;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Helper script unavailable (' + url + ' → HTTP ' + response.status + ')');
    }
    const text = await response.text();
    const target = join(await folder(options.durable), name);
    await Neutralino.filesystem.writeFile(target, text);
    return target;
  }

  function command(scriptPath, args) {
    const quoted = '"' + scriptPath + '"';
    const tail = args && args.length ? ' ' + args.join(' ') : '';
    const head = platform() === 'Windows'
      ? 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '
      : 'sh ';
    return head + quoted + tail;
  }

  async function run({ source, name, args, durable }) {
    const scriptPath = await path(source, name, { durable });
    const result = await Neutralino.os.execCommand(command(scriptPath, args));
    const stdout = String(result.stdOut || '').trim();
    if (result.exitCode !== 0 || stdout.indexOf('ERR:') === 0) {
      const message =
        stdout.replace(/^ERR:/, '').trim() ||
        String(result.stdErr || '').trim() ||
        'exit code ' + result.exitCode;
      throw new Error(message);
    }
    return stdout;
  }

  return { platform, path, command, run };
})();

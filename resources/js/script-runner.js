// Doremon native helper runner.
//
// Neutralino bundles resources, so a native helper is not on disk at run time.
// Each bridge fetches its script over the app's own resource server and leaves
// a copy where the platform interpreter can execute it. This is the single
// copy of that logic: the fetch, the interpreter command line, and the
// "OK" / "ERR:<message>" contract the short-lived helpers share.

const ScriptRunner = (() => {
  const copies = {};

  const platform = () => (typeof NL_OS === 'string' && NL_OS) || 'Windows';

  function join(dir, name) {
    const sep = dir.includes('\\') ? '\\' : '/';
    return dir.replace(/[\\/]+$/, '') + sep + name;
  }

  // Temp is fine for a helper that runs straight away. `stable` keeps the copy
  // outside it for a handler something else may run long after this session
  // has moved on, where temp cleanup would otherwise take the script with it.
  async function folder(stable) {
    if (stable) {
      const local = await Neutralino.os.getEnv('LOCALAPPDATA').catch(() => '');
      if (local) {
        const dir = join(join(local, 'Doremon'), 'native');
        await Neutralino.filesystem.createDirectory(dir);
        return dir;
      }
    }
    return Neutralino.os.getPath('temp');
  }

  async function path(source, name, stable) {
    if (copies[name]) return copies[name];
    const url = '/' + source;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Helper script unavailable (' + url + ' → HTTP ' + response.status + ')');
    }
    const text = await response.text();
    const target = join(await folder(stable), name);
    await Neutralino.filesystem.writeFile(target, text);
    copies[name] = target;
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

  async function run(options) {
    const scriptPath = await path(options.source, options.name, options.stable);
    const result = await Neutralino.os.execCommand(command(scriptPath, options.args));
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

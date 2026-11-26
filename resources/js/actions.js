// Doremon process actions (kill / suspend / resume).
//
// Actions are rare, so each one runs the platform helper as a short-lived
// command and reads back "OK" or "ERR:<message>".

const ProcActions = (() => {
  const WINDOWS = { source: 'native/actions.ps1', name: 'doremon-actions.ps1' };
  const POSIX = { source: 'native/actions.sh', name: 'doremon-actions.sh' };

  async function run(action, pid) {
    const windows = ScriptRunner.platform() === 'Windows';
    const script = windows ? WINDOWS : POSIX;
    const args = windows ? ['-Action', action, '-TargetPid', pid] : [action, pid];
    await ScriptRunner.run({ source: script.source, name: script.name, args });
    return true;
  }

  return { run };
})();

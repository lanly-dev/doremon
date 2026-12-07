# Doremon single-instance probe (Windows).
#
# The running copy records its pid next to its preferences, and a later launch
# asks this script whether that pid is still Doremon. A pid alone proves
# nothing — the process may have exited or Windows may have recycled the id —
# so the image is compared with the caller's. The caller then raises the window
# through notify.ps1 -Raise, which already knows how to find and show it.
#
#   -TargetPid <id>   the pid recorded by the running copy
#   -SelfPid <id>     the caller's own pid
#
# Prints ALIVE when both are the same executable, else GONE.

param(
  [int]$TargetPid = 0,
  [int]$SelfPid = 0
)

$ErrorActionPreference = 'Stop'
$out = [Console]::Out

# The parameter cannot be called $Pid: that is the automatic variable holding
# this script's own process id, which is PowerShell rather than Doremon.
if ($TargetPid -le 0 -or $SelfPid -le 0) {
  $out.WriteLine('ERR:missing pid')
  exit 1
}

try {
  $target = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
  if (-not $target) {
    $out.WriteLine('GONE')
    exit 0
  }
  $self = Get-Process -Id $SelfPid -ErrorAction SilentlyContinue
  if (-not $self) {
    $out.WriteLine('ERR:cannot resolve the calling process')
    exit 1
  }

  # The image path is the precise test, but an elevated copy hides its path
  # from an unelevated caller. The image name still separates Doremon from an
  # unrelated program that inherited the id.
  $targetPath = $null
  try { $targetPath = $target.Path } catch { $targetPath = $null }
  if ($targetPath) {
    $out.WriteLine($(if ($targetPath -eq $self.Path) { 'ALIVE' } else { 'GONE' }))
  } else {
    $out.WriteLine($(if ($target.ProcessName -eq $self.ProcessName) { 'ALIVE' } else { 'GONE' }))
  }
  exit 0
} catch {
  $out.WriteLine('ERR:' + $_.Exception.Message)
  exit 1
}

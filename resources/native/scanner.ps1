# Doremon Windows scanner.
# Streams one snapshot per interval to stdout as tab-separated lines:
#   BEGIN <tsMs> <cores>
#   P <pid> <name> <cpuSeconds> <memBytes> <threads> <windowTitle> <description> <company> <path>
#   L <proto> <address> <port> <state> <pid>
#   END <tsMs>
# Runs as a single long-lived process so the app never pays PowerShell startup
# cost on every refresh.

param([int]$Interval = 2000, [int]$Parent = 0)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$out = [Console]::Out
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$cores = [Environment]::ProcessorCount
$clean = "`r`n`t"

# One scanner per app instance. A page reload creates a new JavaScript context
# that cannot see the previous helper, so each helper claims a lock named after
# the app's PID. A newer helper overwrites the lock; the older one sees the new
# token and exits. Keying by parent keeps two Doremon windows independent.
$lockPath = Join-Path ([System.IO.Path]::GetTempPath()) "doremon-scanner-$Parent.lock"
$session = [guid]::NewGuid().ToString('N')

function Read-ScannerLock {
  try {
    if (-not (Test-Path -LiteralPath $lockPath)) { return $null }
    # Allow the writer to replace the file while this read is open; the read is
    # brief, and denying write here turns a takeover into a failed claim.
    $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
    $stream = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
    try {
      $reader = New-Object System.IO.StreamReader($stream)
      $text = $reader.ReadToEnd()
    } finally {
      if ($reader) { $reader.Dispose() } else { $stream.Dispose() }
    }
    $lines = $text -split "`r?`n"
    if ($lines.Count -lt 2) { return $null }
    return @{ token = [string]$lines[0]; pid = [int]$lines[1] }
  } catch { return $null }
}

function Write-ScannerLock {
  for ($attempt = 0; $attempt -lt 10; $attempt++) {
    try {
      [System.IO.File]::WriteAllText($lockPath, "$session`n$PID`n")
      return $true
    } catch {
      Start-Sleep -Milliseconds 100
    }
  }
  return $false
}

function Test-ScannerOwner {
  $lock = Read-ScannerLock
  return ($null -ne $lock -and $lock.token -eq $session)
}

# A previous helper can be stuck writing a snapshot to a pipe whose reader is
# gone. It cannot observe the lock in that state, so terminate it once the
# cooperative grace period expires. Validate first: a stale lock can name a PID
# that Windows has since reused for an unrelated process.
function Stop-PreviousScanner([int]$procId) {
  if ($procId -le 0 -or $procId -eq $PID) { return }
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
  if (-not $info) { return }
  if ($info.Name -ne 'powershell.exe') { return }
  if ($info.CommandLine -notlike '*scanner.ps1*') { return }
  # Compare the parent argument as a whole number. A substring test makes
  # "-Parent 563" match "-Parent 5636", so this app could terminate the helper
  # of another window whose PID merely starts with the same digits.
  $parentArgs = [regex]::Matches([string]$info.CommandLine, '-Parent\s+"?([0-9]+)"?')
  if ($parentArgs.Count -eq 0) { return }
  if ([int]$parentArgs[$parentArgs.Count - 1].Groups[1].Value -ne $Parent) { return }
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
}

# Resolve an executable path without touching Process.MainModule, which is very
# slow when called for every process every tick. PROCESS_QUERY_LIMITED_
# INFORMATION works for most user processes; protected ones fail and fall back
# to the app's built-in descriptions.
$script:pathTypeReady = $true
try {
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class DoremonProcessPath {
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(int access, bool inherit, int pid);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW", ExactSpelling = true)]
  private static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder text, ref int size);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);

  public static string Get(int pid) {
    const int PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (handle == IntPtr.Zero) return "";
    try {
      StringBuilder text = new StringBuilder(1024);
      int size = text.Capacity;
      if (!QueryFullProcessImageName(handle, 0, text, ref size)) return "";
      return text.ToString(0, size);
    } finally {
      CloseHandle(handle);
    }
  }
}
"@ -ErrorAction Stop
} catch {
  $script:pathTypeReady = $false
}

# Executable version resources rarely change, and groups such as svchost have
# dozens of instances sharing one file. Read each path once per scanner run.
$script:versionCache = @{}

function CleanField([string]$value, [int]$maxLength) {
  if ([string]::IsNullOrEmpty($value)) { return '' }
  $text = ($value -replace '[\t\r\n]', ' ').Trim()
  if ($text.Length -gt $maxLength) { $text = $text.Substring(0, $maxLength) }
  return $text
}

function Get-DoremonProcessDetails([int]$ProcessId) {
  $empty = @{ description = ''; company = ''; path = '' }
  if (-not $script:pathTypeReady) { return $empty }

  $path = ''
  try { $path = [DoremonProcessPath]::Get($ProcessId) } catch { $path = '' }
  if ([string]::IsNullOrEmpty($path)) { return $empty }

  $cached = $script:versionCache[$path]
  if ($null -ne $cached) { return $cached }

  $description = ''
  $company = ''
  try {
    $info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($path)
    $description = CleanField $info.FileDescription 160
    $company = CleanField $info.CompanyName 120
  } catch { }

  $details = @{
    description = $description
    company = $company
    path = (CleanField $path 240)
  }
  $script:versionCache[$path] = $details
  return $details
}

function Emit([string]$line) {
  $out.WriteLine($line)
  $out.Flush()
}

$previous = Read-ScannerLock
if (-not (Write-ScannerLock)) {
  # A reader with a stale sharing mode can block the write; removing the file
  # also makes that reader observe that it no longer owns the lock.
  Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
  if (-not (Write-ScannerLock)) {
    [Console]::Error.WriteLine('ERR: could not claim the scanner lock')
    exit 1
  }
}
if ($null -ne $previous -and $previous.pid -gt 0 -and $previous.pid -ne $PID) {
  # Prefer a cooperative handoff: the previous helper checks the lock between
  # snapshots and exits on its own.
  $deadline = [DateTime]::UtcNow.AddSeconds(2)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (-not (Get-Process -Id $previous.pid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 100
  }
  if (Get-Process -Id $previous.pid -ErrorAction SilentlyContinue) {
    Stop-PreviousScanner $previous.pid
    Start-Sleep -Milliseconds 500
  }
}
if (-not (Test-ScannerOwner)) { exit }

while ($true) {
  if (-not (Test-ScannerOwner)) { exit }
  # Exit when the app is gone, so a force-killed app cannot leave this scanner polling forever.
  if ($Parent -gt 0 -and -not (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { exit }

  # The CIM network queries and the NetTCPIP module leave native allocations and
  # handles that the managed heap does not account for; without a collection the
  # process climbs past 240 MB within minutes. Collect between snapshots, in the
  # idle window, so the pause is not charged to a snapshot's own timing.
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
  [GC]::Collect()

  $started = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Emit "BEGIN`t$started`t$cores"

  foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
    $cpu = 0.0
    $mem = 0.0
    $threads = 0
    $title = ''
    try {
      if ($null -ne $p.CPU) { $cpu = [math]::Round([double]$p.CPU, 3) }
      if ($null -ne $p.WorkingSet64) { $mem = [double]$p.WorkingSet64 }
      if ($null -ne $p.Threads) { $threads = $p.Threads.Count }
      if (-not [string]::IsNullOrEmpty($p.MainWindowTitle)) {
        $title = $p.MainWindowTitle
        foreach ($ch in @("`t", "`r", "`n")) { $title = $title.Replace($ch, ' ') }
      }
    } catch { }

    $details = Get-DoremonProcessDetails $p.Id
    Emit "P`t$($p.Id)`t$($p.ProcessName)`t$cpu`t$mem`t$threads`t$title`t$($details.description)`t$($details.company)`t$($details.path)"
  }

  foreach ($c in @(Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
    $state = [string]$c.State
    if ([string]::IsNullOrEmpty($state)) { $state = 'Listen' }
    Emit "L`ttcp`t$($c.LocalAddress)`t$($c.LocalPort)`t$state`t$($c.OwningProcess)"
  }

  foreach ($u in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)) {
    Emit "L`ttudp`t$($u.LocalAddress)`t$($u.LocalPort)`tBound`t$($u.OwningProcess)"
  }

  Emit "END`t$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"

  $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $started
  $wait = $Interval - $elapsed
  if ($wait -lt 250) { $wait = 250 }
  # Check ownership while waiting so a takeover does not have to wait a whole
  # interval (the old helper may be sleeping when the new page starts).
  $remaining = $wait
  while ($remaining -gt 0) {
    if (-not (Test-ScannerOwner)) { exit }
    $step = [Math]::Min(250, $remaining)
    Start-Sleep -Milliseconds $step
    $remaining -= $step
  }
}

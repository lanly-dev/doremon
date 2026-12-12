# Doremon "Start with Windows" helper.
# Reads or edits the per-user Run key and the Task Manager switch that can
# disable it without removing the entry.
# Prints "ON"/"OFF" for -Action status, "OK" after a change, or "ERR:<message>".
# status also appends --autostart to this executable's entry from before that
# marker existed.
#
# -Action status|enable|disable -ParentPid <app pid>

param(
  [Parameter(Mandatory = $true)][ValidateSet('status', 'enable', 'disable')][string]$Action,
  [int]$ParentPid = 0
)

$ErrorActionPreference = 'Stop'
$out = [Console]::Out
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvalKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$valueName = 'Doremon'

function Fail([string]$message) {
  $out.WriteLine('ERR:' + $message)
  exit 1
}

# Task Manager and Settings turn a Run entry off by writing a 12-byte value
# here; they do not remove the entry. The first byte is even when the entry may
# run and odd when it is off. No value means the entry may run. Keep this rule
# in step with the scanner's Get-AutostartState and autostart.js statusFast.
function Test-ApprovalDisabled {
  try {
    $value = (Get-ItemProperty -Path $approvalKey -Name $valueName -ErrorAction Stop).$valueName
    return ($value -is [byte[]] -and $value.Length -gt 0 -and (($value[0] -band 1) -eq 1))
  } catch {
    # A missing value, missing key or failed read all mean there is no off
    # switch to honor.
    return $false
  }
}

function Set-Approval([bool]$enabled) {
  if (-not (Test-Path -Path $approvalKey)) {
    if (-not $enabled) { return }
    New-Item -Path $approvalKey -Force | Out-Null
  }
  if ($enabled) {
    # 02 with no timestamp is what Task Manager writes for an enabled entry.
    $bytes = [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    New-ItemProperty -Path $approvalKey -Name $valueName -Value $bytes -PropertyType Binary -Force | Out-Null
  } else {
    # Doremon's off removes the Run entry, so a disabled approval value has
    # nothing left to describe.
    Remove-ItemProperty -Path $approvalKey -Name $valueName -ErrorAction SilentlyContinue
  }
}

try {
  $registered = $null
  try {
    $registered = (Get-ItemProperty -Path $runKey -Name $valueName -ErrorAction Stop).$valueName
  } catch {
    $registered = $null
  }

  if ($Action -eq 'status') {
    $disabled = Test-ApprovalDisabled
    $on = [bool]$registered -and -not $disabled
    # Older versions wrote the Run key without --autostart, so a logon start
    # looked manual and prompted. Upgrade that entry in place, but only when it
    # points at this executable: another copy's or a wrapper's entry is not ours
    # to rewrite. A locked key keeps its value; the result follows the Run entry
    # and the approval switch. Matching is case-sensitive like the guard's test.
    $ownsEntry = $false
    if ($registered -and $ParentPid -gt 0) {
      try {
        $selfPath = (Get-Process -Id $ParentPid -ErrorAction Stop).Path
        $ownsEntry = $registered.StartsWith('"' + $selfPath + '"', [StringComparison]::OrdinalIgnoreCase)
      } catch { }
    }
    if ($ownsEntry -and $registered -cnotmatch '(^|\s)--autostart(\s|$)') {
      try { Set-ItemProperty -Path $runKey -Name $valueName -Value ($registered.TrimEnd() + ' --autostart') } catch { }
    }
    $out.WriteLine($(if ($on) { 'ON' } else { 'OFF' }))
    exit 0
  }

  if ($Action -eq 'disable') {
    if ($null -ne $registered) { Remove-ItemProperty -Path $runKey -Name $valueName -ErrorAction Stop }
    Set-Approval $false
    $out.WriteLine('OK')
    exit 0
  }

  if ($ParentPid -le 0) { Fail 'Missing the application process id.' }
  $process = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
  if (-not $process -or -not $process.Path) { Fail 'Could not locate the Doremon executable.' }

  # --window-hidden is a Neutralino flag: the app starts in the tray, no window.
  # --autostart is Doremon's own marker, so the single-instance guard can keep
  # this launch quiet without silencing manual starts that use --window-hidden.
  $command = '"' + $process.Path + '" --window-hidden --autostart'
  if (-not (Test-Path -Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
  Set-ItemProperty -Path $runKey -Name $valueName -Value $command
  Set-Approval $true
  $out.WriteLine('OK')
} catch {
  Fail $_.Exception.Message
}

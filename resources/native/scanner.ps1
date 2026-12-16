# Doremon Windows scanner.
# Streams one snapshot per interval to stdout as tab-separated lines:
#   BEGIN <tsMs> <cores>
#   P <pid> <name> <cpuSeconds> <memBytes> <threads> <windowTitle> <description> <company> <path> [<privateBytes> <handles> <gdi> <user> <ppid>]
#   L <proto> <address> <port> <state> <pid>
#   M <processSource> <socketSource>
#   A <0|1>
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

# The Run entry and the Task Manager approval switch, read on every snapshot so
# the tray tick follows a change made in Task Manager. Keep the value name and
# the odd/even rule in step with native/autostart.ps1 and autostart.js statusFast.
$autostartValue = 'Doremon'
$autostartRunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$autostartApprovalKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'

function Get-AutostartState {
  try {
    $run = Get-ItemProperty -Path $autostartRunKey -Name $autostartValue -ErrorAction Stop
    if ([string]::IsNullOrWhiteSpace([string]$run.$autostartValue)) { return 0 }
  } catch {
    return 0
  }
  $approved = $null
  try { $approved = (Get-ItemProperty -Path $autostartApprovalKey -Name $autostartValue -ErrorAction Stop).$autostartValue } catch { }
  if ($approved -is [byte[]] -and $approved.Length -gt 0 -and (($approved[0] -band 1) -eq 1)) { return 0 }
  return 1
}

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

# Socket enumeration through the IP helper API. Get-NetTCPConnection and
# Get-NetUDPEndpoint spend ~65 ms of CPU and ~500 ms of wall time per snapshot
# inside the NetTCPIP module and CIM; the extended tables answer the same
# question in one call, about 3 ms. Both tables carry the owning PID.
$script:socketTypeReady = $true
try {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Net;
using System.Runtime.InteropServices;

public static class DoremonSockets {
  const int AF_INET = 2;
  const int AF_INET6 = 23;
  const int TCP_TABLE_OWNER_PID_ALL = 5;
  const int UDP_TABLE_OWNER_PID = 1;
  const uint ERROR_INSUFFICIENT_BUFFER = 122;
  // A table can grow between its sizing call and its read. Retry a few times
  // rather than dropping rows: a missing socket reads as a closed port.
  const int TABLE_ATTEMPTS = 4;

  [DllImport("iphlpapi.dll")]
  static extern uint GetExtendedTcpTable(IntPtr pTcpTable, ref int pdwSize, bool bOrder, int ulAf, int tableClass, uint reserved);
  [DllImport("iphlpapi.dll")]
  static extern uint GetExtendedUdpTable(IntPtr pUdpTable, ref int pdwSize, bool bOrder, int ulAf, int tableClass, uint reserved);

  // Both calls follow the same shape: a null buffer reports the size needed,
  // and the real call answers ERROR_INSUFFICIENT_BUFFER if rows were added in
  // between, filling in the new size. Reallocate and ask again, a bounded
  // number of times, and report failure rather than returning a short table.
  static IntPtr ReadTable(bool tcp, int af, int tableClass) {
    int size = 0;
    if (tcp) { GetExtendedTcpTable(IntPtr.Zero, ref size, false, af, tableClass, 0); }
    else { GetExtendedUdpTable(IntPtr.Zero, ref size, false, af, tableClass, 0); }
    for (int attempt = 0; attempt < TABLE_ATTEMPTS && size > 0; attempt++) {
      IntPtr buffer = Marshal.AllocHGlobal(size);
      int asked = size;
      uint result;
      if (tcp) { result = GetExtendedTcpTable(buffer, ref asked, false, af, tableClass, 0); }
      else { result = GetExtendedUdpTable(buffer, ref asked, false, af, tableClass, 0); }
      if (result == 0) { return buffer; }
      Marshal.FreeHGlobal(buffer);
      if (result != ERROR_INSUFFICIENT_BUFFER) { return IntPtr.Zero; }
      size = asked;
    }
    return IntPtr.Zero;
  }

  static string StateName(int state) {
    switch (state) {
      case 1: return "Closed";
      case 2: return "Listen";
      case 3: return "SynSent";
      case 4: return "SynReceived";
      case 5: return "Established";
      case 6: return "FinWait1";
      case 7: return "FinWait2";
      case 8: return "CloseWait";
      case 9: return "Closing";
      case 10: return "LastAck";
      case 11: return "TimeWait";
      case 12: return "DeleteTcb";
      default: return "Unknown";
    }
  }

  static int Port(uint raw) { return (int)(((raw & 0xFF) << 8) | ((raw >> 8) & 0xFF)); }

  // IPv6 rows carry a scope id, and link-local sockets are indistinguishable
  // without it; the CIM cmdlets print it as a %zone suffix.
  static string Address(byte[] bytes, int scope) {
    string text = new IPAddress(bytes).ToString();
    if (scope > 0) { text += "%" + scope; }
    return text;
  }

  static bool AppendTcp(List<string> list, int af) {
    IntPtr buffer = ReadTable(true, af, TCP_TABLE_OWNER_PID_ALL);
    if (buffer == IntPtr.Zero) { return false; }
    try {
      int count = Marshal.ReadInt32(buffer);
      IntPtr row = (IntPtr)((long)buffer + 4);
      for (int i = 0; i < count; i++) {
        if (af == AF_INET) {
          int state = Marshal.ReadInt32(row, 0);
          uint address = (uint)Marshal.ReadInt32(row, 4);
          uint port = (uint)Marshal.ReadInt32(row, 8);
          int pid = Marshal.ReadInt32(row, 20);
          list.Add("tcp\t" + new IPAddress(BitConverter.GetBytes(address)) + "\t" + Port(port) + "\t" + StateName(state) + "\t" + pid);
          row = (IntPtr)((long)row + 24);
        } else {
          // The IPv6 row begins with the address; only the IPv4 row has the
          // state first. Reading it as an IPv4 layout yields port 0 and Unknown.
          byte[] address = new byte[16];
          Marshal.Copy(row, address, 0, 16);
          int scope = Marshal.ReadInt32(row, 16);
          uint port = (uint)Marshal.ReadInt32(row, 20);
          int state = Marshal.ReadInt32(row, 48);
          int pid = Marshal.ReadInt32(row, 52);
          list.Add("tcp\t" + Address(address, scope) + "\t" + Port(port) + "\t" + StateName(state) + "\t" + pid);
          row = (IntPtr)((long)row + 56);
        }
      }
    } finally { Marshal.FreeHGlobal(buffer); }
    return true;
  }

  static bool AppendUdp(List<string> list, int af) {
    IntPtr buffer = ReadTable(false, af, UDP_TABLE_OWNER_PID);
    if (buffer == IntPtr.Zero) { return false; }
    try {
      int count = Marshal.ReadInt32(buffer);
      IntPtr row = (IntPtr)((long)buffer + 4);
      for (int i = 0; i < count; i++) {
        if (af == AF_INET) {
          uint address = (uint)Marshal.ReadInt32(row, 0);
          uint port = (uint)Marshal.ReadInt32(row, 4);
          int pid = Marshal.ReadInt32(row, 8);
          list.Add("udp\t" + new IPAddress(BitConverter.GetBytes(address)) + "\t" + Port(port) + "\tBound\t" + pid);
          row = (IntPtr)((long)row + 12);
        } else {
          byte[] address = new byte[16];
          Marshal.Copy(row, address, 0, 16);
          int scope = Marshal.ReadInt32(row, 16);
          uint port = (uint)Marshal.ReadInt32(row, 20);
          int pid = Marshal.ReadInt32(row, 24);
          list.Add("udp\t" + Address(address, scope) + "\t" + Port(port) + "\tBound\t" + pid);
          row = (IntPtr)((long)row + 28);
        }
      }
    } finally { Marshal.FreeHGlobal(buffer); }
    return true;
  }

  // Null rather than a partial list: a snapshot missing a table would read as
  // closed ports, so the caller falls back to the CIM cmdlets for that cycle.
  public static string[] Query() {
    var rows = new List<string>(1400);
    if (!AppendTcp(rows, AF_INET)) { return null; }
    if (!AppendTcp(rows, AF_INET6)) { return null; }
    if (!AppendUdp(rows, AF_INET)) { return null; }
    if (!AppendUdp(rows, AF_INET6)) { return null; }
    return rows.ToArray();
  }
}
"@ -ErrorAction Stop
} catch {
  $script:socketTypeReady = $false
}

# Process rows from one native pass. Reading CPU, window title and image path as
# Process properties costs a handle open per property -- and, for the title, a
# window enumeration per process -- about 75 ms of a 520-process snapshot. The
# same rows from one OpenProcess per PID, one thread snapshot and one window
# enumeration cost roughly half that, and never build the per-object property
# adapters that the cmdlet wrappers do.
$script:procTypeReady = $true
try {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

public static class DoremonProcesses {
  const int PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const uint GW_OWNER = 4;

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW", ExactSpelling = true)]
  static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder text, ref int size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetProcessHandleCount(IntPtr handle, out uint count);
  [DllImport("user32.dll", SetLastError = true)]
  static extern uint GetGuiResources(IntPtr handle, uint flags);
  [DllImport("psapi.dll", SetLastError = true)]
  static extern bool GetProcessMemoryInfo(IntPtr handle, out PROCESS_MEMORY_COUNTERS_EX counters, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW", ExactSpelling = true)]
  static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 entry);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32NextW", ExactSpelling = true)]
  static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 entry);
  [DllImport("user32.dll")]
  static extern bool EnumWindows(WindowProc callback, IntPtr param);
  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")]
  static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);

  delegate bool WindowProc(IntPtr window, IntPtr param);

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_MEMORY_COUNTERS_EX {
    public uint cb;
    public uint PageFaultCount;
    public UIntPtr PeakWorkingSetSize;
    public UIntPtr WorkingSetSize;
    public UIntPtr QuotaPeakPagedPoolUsage;
    public UIntPtr QuotaPagedPoolUsage;
    public UIntPtr QuotaPeakNonPagedPoolUsage;
    public UIntPtr QuotaNonPagedPoolUsage;
    public UIntPtr PagefileUsage;
    public UIntPtr PeakPagefileUsage;
    public UIntPtr PrivateUsage;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint dwSize;
    public uint cntUsage;
    public uint th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID;
    public uint cntThreads;
    public uint th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
    public string szExeFile;
  }

  struct ProcessRow {
    public int Pid;
    public string Name;
    public long Memory;
    public int Threads;
  }

  // Parent PIDs come from one toolhelp snapshot per pass. The process tree view
  // uses them to find Doremon's own children (WebView2 and helpers).
  static Dictionary<int, int> ParentPids() {
    var parents = new Dictionary<int, int>();
    IntPtr snapshot = CreateToolhelp32Snapshot(0x2, 0);
    if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) { return parents; }
    try {
      var entry = new PROCESSENTRY32();
      entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32First(snapshot, ref entry)) {
        do {
          parents[(int)entry.th32ProcessID] = (int)entry.th32ParentProcessID;
        } while (Process32Next(snapshot, ref entry));
      }
    } finally { CloseHandle(snapshot); }
    return parents;
  }

  static readonly Dictionary<string, string[]> versions = new Dictionary<string, string[]>();
  static readonly string[] noDetails = new string[] { "", "", "" };

  // Mirrors the scanner's CleanField: one line, trimmed, capped.
  static string Field(string text, int maxLength) {
    if (string.IsNullOrEmpty(text)) { return ""; }
    string cleaned = text.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
    return cleaned.Length > maxLength ? cleaned.Substring(0, maxLength) : cleaned;
  }

  static string Title(string text) {
    if (string.IsNullOrEmpty(text)) { return ""; }
    return text.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
  }

  static string[] Details(string path) {
    string[] cached;
    if (versions.TryGetValue(path, out cached)) { return cached; }
    string description = "";
    string company = "";
    try {
      FileVersionInfo info = FileVersionInfo.GetVersionInfo(path);
      description = Field(info.FileDescription, 160);
      company = Field(info.CompanyName, 120);
    } catch { }
    string[] details = new string[] { description, company, Field(path, 240) };
    versions[path] = details;
    return details;
  }

  // One window enumeration instead of Process.MainWindowTitle per process. The
  // first visible unowned top-level window is the same window that property
  // reports for a normal application.
  static Dictionary<int, string> WindowTitles() {
    var titles = new Dictionary<int, string>(200);
    var text = new StringBuilder(512);
    EnumWindows(delegate(IntPtr window, IntPtr param) {
      if (!IsWindowVisible(window) || GetWindow(window, GW_OWNER) != IntPtr.Zero) { return true; }
      uint pid = 0;
      GetWindowThreadProcessId(window, out pid);
      if (pid == 0 || titles.ContainsKey((int)pid)) { return true; }
      text.Length = 0;
      if (GetWindowText(window, text, text.Capacity) > 0) { titles[(int)pid] = text.ToString(); }
      return true;
    }, IntPtr.Zero);
    return titles;
  }

  public static string[] Query() {
    Dictionary<int, string> titles = WindowTitles();
    Dictionary<int, int> parents = ParentPids();

    // Names, PIDs and working sets come from the process list: OpenProcess is
    // denied for protected processes, but this property still reads them.
    var names = new List<ProcessRow>(600);
    foreach (Process process in Process.GetProcesses()) {
      try {
        var row = new ProcessRow();
        row.Pid = process.Id;
        try { row.Name = process.ProcessName; } catch { }
        try { row.Memory = process.WorkingSet64; } catch { }
        try { row.Threads = process.Threads.Count; } catch { }
        names.Add(row);
      } finally { process.Dispose(); }
    }

    var rows = new List<string>(names.Count);
    var pathText = new StringBuilder(1024);
    foreach (ProcessRow entry in names) {
      int pid = entry.Pid;
      double cpu = 0;
      long memory = entry.Memory;
      long privateBytes = 0;
      uint handleCount = 0;
      uint gdiObjects = 0;
      uint userObjects = 0;
      int parentPid = 0;
      parents.TryGetValue(pid, out parentPid);
      string path = "";
      IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (handle != IntPtr.Zero) {
        try {
          long creation, exit, kernelTime, userTime;
          if (GetProcessTimes(handle, out creation, out exit, out kernelTime, out userTime)) {
            cpu = Math.Round((kernelTime + userTime) / 10000000.0, 3);
          }
          PROCESS_MEMORY_COUNTERS_EX counters;
          counters.cb = (uint)Marshal.SizeOf(typeof(PROCESS_MEMORY_COUNTERS_EX));
          if (GetProcessMemoryInfo(handle, out counters, counters.cb)) {
            try { privateBytes = (long)counters.PrivateUsage.ToUInt64(); } catch { }
          }
          uint count;
          if (GetProcessHandleCount(handle, out count)) { handleCount = count; }
          gdiObjects = GetGuiResources(handle, 0);
          userObjects = GetGuiResources(handle, 1);
          int size = pathText.Capacity;
          pathText.Length = 0;
          if (QueryFullProcessImageName(handle, 0, pathText, ref size)) { path = pathText.ToString(0, size); }
        } finally { CloseHandle(handle); }
      }

      string title;
      if (!titles.TryGetValue(pid, out title)) { title = ""; }
      string[] details = path.Length > 0 ? Details(path) : noDetails;
      rows.Add("P\t" + pid.ToString(CultureInfo.InvariantCulture) + "\t" + entry.Name + "\t" +
        cpu.ToString(CultureInfo.InvariantCulture) + "\t" + memory.ToString(CultureInfo.InvariantCulture) + "\t" +
        entry.Threads.ToString(CultureInfo.InvariantCulture) + "\t" + Title(title) + "\t" +
        details[0] + "\t" + details[1] + "\t" + details[2] + "\t" +
        privateBytes.ToString(CultureInfo.InvariantCulture) + "\t" +
        handleCount.ToString(CultureInfo.InvariantCulture) + "\t" +
        gdiObjects.ToString(CultureInfo.InvariantCulture) + "\t" +
        userObjects.ToString(CultureInfo.InvariantCulture) + "\t" +
        parentPid.ToString(CultureInfo.InvariantCulture));
    }
    return rows.ToArray();
  }
}
"@ -ErrorAction Stop
} catch {
  $script:procTypeReady = $false
}

# Rows from the CIM cmdlets, for a host where the type cannot be compiled or a
# snapshot whose tables could not be read in full after retrying.
function Emit-CimSockets {
  foreach ($c in @(Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
    $state = [string]$c.State
    if ([string]::IsNullOrEmpty($state)) { $state = 'Listen' }
    Emit "L`ttcp`t$($c.LocalAddress)`t$($c.LocalPort)`t$state`t$($c.OwningProcess)"
  }

  foreach ($u in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)) {
    Emit "L`tudp`t$($u.LocalAddress)`t$($u.LocalPort)`tBound`t$($u.OwningProcess)"
  }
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

# App icons. Each executable path is read once per scanner run and sent as one
# base64 PNG on an I line; the app keeps the image in memory, so a snapshot
# does not carry it again. A path that gives no icon is cached as empty and the
# app draws its placeholder instead.
$script:iconCache = @{}
$script:iconReady = $null

function Get-AppIcon([string]$path) {
  if ([string]::IsNullOrEmpty($path)) { return '' }
  if ($script:iconCache.ContainsKey($path)) { return $script:iconCache[$path] }

  if ($null -eq $script:iconReady) {
    try {
      Add-Type -AssemblyName System.Drawing -ErrorAction Stop
      $script:iconReady = $true
    } catch {
      $script:iconReady = $false
    }
  }

  $data = ''
  if ($script:iconReady) {
    $icon = $null
    $bitmap = $null
    $stream = $null
    try {
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
      if ($null -ne $icon) {
        $bitmap = $icon.ToBitmap()
        $stream = New-Object System.IO.MemoryStream
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        $data = [Convert]::ToBase64String($stream.ToArray())
      }
    } catch {
      $data = ''
    } finally {
      if ($null -ne $stream) { $stream.Dispose() }
      if ($null -ne $bitmap) { $bitmap.Dispose() }
      if ($null -ne $icon) { $icon.Dispose() }
    }
  }

  $script:iconCache[$path] = $data
  return $data
}

function Send-AppIcon([string]$path) {
  if ($script:iconCache.ContainsKey($path)) { return }
  $icon = Get-AppIcon $path
  if ($icon) { Emit "I`t$path`t$icon" }
}

# Native process rows carry the path in the last field. Only a row with a title
# can become an app row, so no other path is read.
function Send-NativeAppIcons([string[]]$rows) {
  foreach ($line in $rows) {
    $fields = $line.Split([char]9)
    if ($fields.Length -lt 10) { continue }
    if ([string]::IsNullOrEmpty($fields[6]) -or [string]::IsNullOrEmpty($fields[9])) { continue }
    Send-AppIcon $fields[9]
  }
}

# Fallback for a host where the native type cannot be compiled. Every row pays
# a handle open for CPU and the image path, and a window enumeration for the
# title.
function Emit-PsProcesses {
  $parents = @{}
  try {
    foreach ($cim in @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId -ErrorAction SilentlyContinue)) {
      $parents[[int]$cim.ProcessId] = [int]$cim.ParentProcessId
    }
  } catch { }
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

    $private = 0.0
    $handles = 0
    try {
      if ($null -ne $p.PrivateMemorySize64) { $private = [double]$p.PrivateMemorySize64 }
      if ($null -ne $p.HandleCount) { $handles = [int]$p.HandleCount }
    } catch { }
    $parentPid = 0
    if ($parents.ContainsKey([int]$p.Id)) { $parentPid = [int]$parents[[int]$p.Id] }

    $details = Get-DoremonProcessDetails $p.Id
    Emit "P`t$($p.Id)`t$($p.ProcessName)`t$cpu`t$mem`t$threads`t$title`t$($details.description)`t$($details.company)`t$($details.path)`t$private`t$handles`t0`t0`t$parentPid"
    if (-not [string]::IsNullOrEmpty($title) -and -not [string]::IsNullOrEmpty($details.path)) {
      Send-AppIcon $details.path
    }
  }
}

# One Write per snapshot. [Console]::Out flushes on every WriteLine, so ~870
# lines paid a flush each; the app can only apply a snapshot once its END line
# has arrived anyway.
$script:buffer = New-Object System.Text.StringBuilder 262144

function Emit([string]$line) {
  [void]$script:buffer.Append($line).Append("`r`n")
}

function Flush-Snapshot {
  if ($script:buffer.Length -eq 0) { return }
  try {
    $out.Write($script:buffer.ToString())
    $out.Flush()
  } finally {
    [void]$script:buffer.Clear()
  }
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

  # Every snapshot allocates several thousand short-lived strings and row
  # buffers; without a collection the process climbed past 240 MB within
  # minutes. Collect between snapshots, in the idle window, so the pause is not
  # charged to a snapshot's own timing.
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
  [GC]::Collect()

  $started = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Emit "BEGIN`t$started`t$cores"

  $processRows = $null
  if ($script:procTypeReady) {
    try { $processRows = [DoremonProcesses]::Query() } catch { $processRows = $null }
  }
  if ($null -ne $processRows) {
    foreach ($line in $processRows) { Emit $line }
    Send-NativeAppIcons $processRows
  } else {
    Emit-PsProcesses
  }

  $socketRows = $null
  if ($script:socketTypeReady) { $socketRows = [DoremonSockets]::Query() }
  if ($null -ne $socketRows) {
    foreach ($line in $socketRows) { Emit "L`t$line" }
  } else {
    Emit-CimSockets
  }

  # Tell the app which pass produced this snapshot, so it can show when the
  # slower fallback is in use instead of leaving that invisible.
  $processSource = if ($null -ne $processRows) { 'native' } else { 'fallback' }
  $socketSource = if ($null -ne $socketRows) { 'native' } else { 'fallback' }
  Emit "M`t$processSource`t$socketSource"
  Emit "A`t$(Get-AutostartState)"

  Emit "END`t$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
  Flush-Snapshot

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

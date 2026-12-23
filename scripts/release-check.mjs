#!/usr/bin/env node
/**
 * Release check for a Doremon build (Windows only).
 *
 *   npm run release-check
 *
 * It runs only on a clean git tree, builds with `scripts/build.mjs --clean`,
 * reads the footer commit label from the built app through Windows UI
 * Automation, and checks that `resources/native/tray.ps1` adds the tray icon
 * again when the shell has lost it.
 *
 * Quit a copy running from dist/ first: the build replaces that executable.
 * The saved preferences in dist/doremon/.storage are kept across the build, and
 * the built app is tested from a temporary copy so the check never changes
 * them.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const CONFIG = "neutralino.config.json";
const BUILD_INFO = "resources/js/build-info.json";
const HELPER = join("resources", "native", "tray.ps1");
const TRAY_ICON = join("resources", "icons", "trayIcon.png");

class CheckError extends Error {}

function log(message) {
  console.log(`\n\u001b[36m>\u001b[0m ${message}`);
}

function ok(message) {
  console.log(`\u001b[32mOK\u001b[0m ${message}`);
}

function fail(message) {
  throw new CheckError(message);
}

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error) fail(`git failed: ${result.error.message}`);
  if (result.status !== 0) return null;
  return String(result.stdout || "").trim();
}

/** The native checks (UI Automation find, tray delete, helper call). */
const POWERSHELL_CHECK = String.raw`
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [int]$TargetPid = 0,
  [string]$Version = '',
  [string]$Commit = '',
  [string]$HelperPath = '',
  [string]$IconPath = ''
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ReleaseCheckNative {
  [StructLayout(LayoutKind.Sequential)] public struct NOTIFYICONIDENTIFIER {
    public uint cbSize; public IntPtr hWnd; public uint uID; public Guid guidItem;
  }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct NOTIFYICONDATA {
    public uint cbSize; public IntPtr hWnd; public uint uID; public uint uFlags; public uint uCallbackMessage; public IntPtr hIcon;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    public uint dwState; public uint dwStateMask;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
    public uint uVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
    public uint dwInfoFlags; public Guid guidItem; public IntPtr hBalloonIcon;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct WNDCLASSEX {
    public uint cbSize; public uint style; public IntPtr lpfnWndProc; public int cbClsExtra; public int cbWndExtra;
    public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground;
    public string lpszMenuName; public string lpszClassName; public IntPtr hIconSm;
  }
  private delegate IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  public delegate bool EnumProc(IntPtr hwnd, IntPtr state);

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr st);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder sb, int n);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern ushort RegisterClassEx(ref WNDCLASSEX wc);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr hwnd);
  [DllImport("kernel32.dll")] private static extern IntPtr GetModuleHandle(string name);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIcon(uint msg, ref NOTIFYICONDATA data);
  [DllImport("shell32.dll")] private static extern int Shell_NotifyIconGetRect(ref NOTIFYICONIDENTIFIER id, out RECT r);
  private static WndProc proc = new WndProc(DefWindowProc);

  public static IntPtr FindWindow(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hwnd, IntPtr st) {
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      if (pid != targetPid) return true;
      var name = new StringBuilder(64); GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == "Neutralinojs_webview") { found = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static string IconState(IntPtr hwnd) {
    var id = new NOTIFYICONIDENTIFIER { cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONIDENTIFIER)), hWnd = hwnd, uID = 1000 };
    RECT rect;
    int hr = Shell_NotifyIconGetRect(ref id, out rect);
    return hr == 0 ? "present" : ("missing 0x" + hr.ToString("X8"));
  }

  public static bool DeleteIcon(IntPtr hwnd) {
    var data = new NOTIFYICONDATA();
    data.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONDATA));
    data.hWnd = hwnd; data.uID = 1000;
    data.szTip = ""; data.szInfo = ""; data.szInfoTitle = "";
    return Shell_NotifyIcon(2, ref data);
  }

  public static IntPtr CreateSyntheticWindow() {
    var wc = new WNDCLASSEX();
    wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
    wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(proc);
    wc.hInstance = GetModuleHandle(null);
    wc.lpszClassName = "Neutralinojs_webview";
    RegisterClassEx(ref wc);
    return CreateWindowEx(0, "Neutralinojs_webview", "Doremon release check", 0, 0, 0, 10, 10, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
  }

  public static void DestroySyntheticWindow(IntPtr hwnd) {
    if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
  }
}
'@

function Get-Window([int]$ProcessId) {
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    $hwnd = [ReleaseCheckNative]::FindWindow([uint32]$ProcessId)
    if ($hwnd -ne [IntPtr]::Zero) { return $hwnd }
    Start-Sleep -Milliseconds 250
  }
  return [IntPtr]::Zero
}

function Wait-Icon([IntPtr]$Window, [string]$Want, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  $last = ''
  do {
    $last = [ReleaseCheckNative]::IconState($Window)
    if ($last.StartsWith($Want)) { return $last }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  return $last
}

function Invoke-TrayHelper([int]$ProcessId, [string]$Helper, [string]$Icon) {
  $icon64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Icon))
  $output = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $Helper -TargetPid $ProcessId -Icon64 $icon64
  $text = (($output | Out-String).Trim())
  if ($LASTEXITCODE -ne 0 -or $text -ne 'OK') {
    throw ("tray helper failed: " + $text)
  }
}

try {
  if ($Action -eq 'footer') {
    $hwnd = Get-Window $TargetPid
    if ($hwnd -eq [IntPtr]::Zero) { throw ("no window for process " + $TargetPid) }
    [void][ReleaseCheckNative]::ShowWindow($hwnd, 5)
    [void][ReleaseCheckNative]::SetForegroundWindow($hwnd)
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $expected = 'v' + $Version + ' ' + [char]0x00B7 + ' ' + $Commit
    $property = [System.Windows.Automation.AutomationElement]::NameProperty
    $condition = New-Object System.Windows.Automation.PropertyCondition -ArgumentList $property, $expected
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $found = $false
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline) {
      if ($root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)) { $found = $true; break }
      Start-Sleep -Milliseconds 400
    }
    [void][ReleaseCheckNative]::ShowWindow($hwnd, 0)
    if (-not $found) { throw ("footer label not found (expected v" + $Version + " dot " + $Commit + ")") }
    Write-Output 'OK footer'
    exit 0
  }

  if ($Action -eq 'tray') {
    $hwnd = Get-Window $TargetPid
    if ($hwnd -eq [IntPtr]::Zero) { throw ("no window for process " + $TargetPid) }
    $present = Wait-Icon $hwnd 'present' 15
    if (-not $present.StartsWith('present')) { throw ("tray icon not present before delete: " + $present) }
    if (-not [ReleaseCheckNative]::DeleteIcon($hwnd)) { throw 'Shell_NotifyIcon delete failed' }
    Start-Sleep -Milliseconds 500
    $afterDelete = [ReleaseCheckNative]::IconState($hwnd)
    if ($afterDelete.StartsWith('missing')) {
      Invoke-TrayHelper $TargetPid $HelperPath $IconPath
      $afterHelper = Wait-Icon $hwnd 'present' 5
      if (-not $afterHelper.StartsWith('present')) { throw ("tray helper did not restore the icon: " + $afterHelper) }
      Write-Output 'OK tray'
      exit 0
    }
    # A tray mod or shell cache still answers for the deleted icon. Test the
    # helper's missing-icon branch on a fresh window with no cached icon.
    $fake = [ReleaseCheckNative]::CreateSyntheticWindow()
    if ($fake -eq [IntPtr]::Zero) { throw 'cannot create the test window' }
    try {
      $before = [ReleaseCheckNative]::IconState($fake)
      if (-not $before.StartsWith('missing')) { throw ("test window already has an icon: " + $before) }
      Invoke-TrayHelper $PID $HelperPath $IconPath
      $afterHelper = Wait-Icon $fake 'present' 5
      if (-not $afterHelper.StartsWith('present')) { throw ("tray helper did not add the icon: " + $afterHelper) }
    } finally {
      [ReleaseCheckNative]::DestroySyntheticWindow($fake)
    }
    Write-Output 'OK tray fallback'
    exit 0
  }

  throw ("unknown action: " + $Action)
} catch {
  Write-Output ("ERR:" + $_.Exception.Message)
  exit 1
}
`;

function runPowerShell(scriptPath, args, timeout) {
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    { encoding: "utf8", timeout },
  );
  if (result.error) fail(`PowerShell failed: ${result.error.message}`);
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
  if (result.status !== 0) {
    fail(output.replace(/^ERR:/, "") || `PowerShell exited with code ${result.status}`);
  }
  return output;
}

function restoreStorage(backup, storage, existed) {
  if (!existed) return;
  rmSync(storage, { recursive: true, force: true });
  cpSync(backup, storage, { recursive: true });
}

function stopApp(child) {
  if (!child || !child.pid) return;
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
}

async function main() {
  if (process.platform !== "win32") fail("the release check is Windows only");

  const status = git(["status", "--porcelain"]);
  if (status === null) fail("cannot read git status");
  if (status !== "") fail("working tree is not clean; commit or stash changes first");
  const commit = git(["rev-parse", "HEAD"]);
  if (!commit) fail("cannot read the current git commit");
  const short = commit.slice(0, 7);

  let config;
  try {
    config = JSON.parse(readFileSync(CONFIG, "utf8"));
  } catch (error) {
    fail(`cannot read ${CONFIG}: ${error.message}`);
  }
  const version = String(config.version || "");
  const binaryName = config?.cli?.binaryName ?? "app";
  const distDir = join("dist", binaryName);
  const storage = join(distDir, ".storage");
  const exe = join(distDir, `${binaryName}-win_x64.exe`);

  const workDir = mkdtempSync(join(tmpdir(), "doremon-release-check-"));
  const backup = join(workDir, "storage");
  const hadStorage = existsSync(storage);
  if (hadStorage) cpSync(storage, backup, { recursive: true });
  const scriptPath = join(workDir, "check.ps1");
  writeFileSync(scriptPath, POWERSHELL_CHECK);

  let app = null;
  try {
    log(`Building from clean tree ${short}`);
    const build = spawnSync(process.execPath, [join("scripts", "build.mjs"), "--clean"], {
      stdio: "inherit",
    });
    if (build.error) fail(build.error.message);
    if (build.status !== 0) fail("build failed");

    let info;
    try {
      info = JSON.parse(readFileSync(BUILD_INFO, "utf8"));
    } catch (error) {
      fail(`cannot read ${BUILD_INFO}: ${error.message}`);
    }
    if (info.commit !== commit) fail(`build stamp is ${info.commitShort || "(none)"}, expected ${short}`);
    if (info.dirty !== false) fail("build stamp says the tree was dirty");
    if (!existsSync(exe)) fail(`build did not produce ${exe}`);

    const runDir = join(workDir, "run");
    mkdirSync(runDir);
    const runExe = join(runDir, basename(exe));
    copyFileSync(exe, runExe);

    log("Checking the footer commit label");
    app = spawn(runExe, [], { cwd: runDir, stdio: "ignore" });
    const started = await new Promise((resolveStart) => {
      app.once("spawn", () => resolveStart(true));
      app.once("error", () => resolveStart(false));
    });
    if (!started) fail("cannot start the built app");

    const footer = runPowerShell(
      scriptPath,
      ["-Action", "footer", "-TargetPid", String(app.pid), "-Version", version, "-Commit", short],
      90000,
    );
    if (!footer.includes("OK footer")) fail(`footer check returned: ${footer}`);
    ok(`Footer shows v${version} · ${short}`);

    log("Checking tray icon repair");
    const tray = runPowerShell(
      scriptPath,
      [
        "-Action",
        "tray",
        "-TargetPid",
        String(app.pid),
        "-HelperPath",
        resolve(HELPER),
        "-IconPath",
        resolve(TRAY_ICON),
      ],
      60000,
    );
    if (tray.includes("OK tray fallback")) {
      ok("Tray helper added an icon to a window with none (the shell kept the app icon after delete)");
    } else if (tray.includes("OK tray")) {
      ok("Tray helper restored the deleted icon");
    } else {
      fail(`tray check returned: ${tray}`);
    }

    console.log("");
    ok("Release check passed");
  } finally {
    stopApp(app);
    restoreStorage(backup, storage, hadStorage);
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => {
  if (error instanceof CheckError) {
    console.error(`\u001b[31mRelease check failed:\u001b[0m ${error.message}`);
  } else {
    console.error(`\u001b[31mRelease check failed:\u001b[0m ${error && error.stack ? error.stack : error}`);
  }
  process.exit(1);
});

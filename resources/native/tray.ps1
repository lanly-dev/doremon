# Doremon Windows tray repair helper.
#
# Neutralino's own tray handler cannot re-add the icon after Explorer restarts,
# and os.setTray only sends NIM_MODIFY. This helper checks Doremon's window for
# icon ID 1000 and adds it again with NIM_ADD when the shell has lost it.
#
#   -TargetPid <id>   the running Doremon process
#   -Icon64 <base64>  the current tray icon PNG
#
# Prints OK, or ERR:<message>.
param(
  [int]$TargetPid = 0,
  [string]$Icon64 = ''
)

$ErrorActionPreference = 'Stop'
$out = [Console]::Out

try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DoremonTray {
  [StructLayout(LayoutKind.Sequential)]
  public struct NOTIFYICONIDENTIFIER {
    public uint cbSize;
    public IntPtr hWnd;
    public uint uID;
    public Guid guidItem;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct NOTIFYICONDATA {
    public uint cbSize;
    public IntPtr hWnd;
    public uint uID;
    public uint uFlags;
    public uint uCallbackMessage;
    public IntPtr hIcon;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    public uint dwState;
    public uint dwStateMask;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
    public uint uVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
    public uint dwInfoFlags;
    public Guid guidItem;
    public IntPtr hBalloonIcon;
  }

  public delegate bool EnumProc(IntPtr hwnd, IntPtr state);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern bool EnumWindows(EnumProc callback, IntPtr state);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  private static extern bool Shell_NotifyIcon(uint message, ref NOTIFYICONDATA data);

  [DllImport("shell32.dll")]
  private static extern int Shell_NotifyIconGetRect(ref NOTIFYICONIDENTIFIER identifier, out RECT location);

  [DllImport("user32.dll")]
  public static extern bool DestroyIcon(IntPtr icon);

  private const uint NIM_ADD = 0;
  private const uint NIF_MESSAGE = 1;
  private const uint NIF_ICON = 2;
  private const uint WM_TRAY_CALLBACK_MESSAGE = 0x0400 + 2;
  private const uint TRAY_ID = 1000;

  public static IntPtr FindWindowForPid(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hwnd, IntPtr state) {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid != targetPid) return true;
      var name = new StringBuilder(64);
      GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == "Neutralinojs_webview") {
        found = hwnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static bool Exists(IntPtr hwnd) {
    var id = new NOTIFYICONIDENTIFIER {
      cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONIDENTIFIER)),
      hWnd = hwnd,
      uID = TRAY_ID
    };
    RECT rect;
    return Shell_NotifyIconGetRect(ref id, out rect) == 0;
  }

  public static bool Add(IntPtr hwnd, IntPtr hIcon) {
    var data = new NOTIFYICONDATA();
    data.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONDATA));
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    data.uFlags = NIF_ICON | NIF_MESSAGE;
    data.uCallbackMessage = WM_TRAY_CALLBACK_MESSAGE;
    data.hIcon = hIcon;
    data.szTip = "";
    data.szInfo = "";
    data.szInfoTitle = "";
    return Shell_NotifyIcon(NIM_ADD, ref data);
  }
}
'@

  if ($TargetPid -le 0) { throw 'missing process id' }
  $hwnd = [DoremonTray]::FindWindowForPid([uint32]$TargetPid)
  if ($hwnd -eq [IntPtr]::Zero) { throw ('no window for process ' + $TargetPid) }
  if (-not [DoremonTray]::Exists($hwnd)) {
    if ([string]::IsNullOrEmpty($Icon64)) { throw 'missing icon' }
    $bytes = [Convert]::FromBase64String($Icon64)
    $stream = New-Object System.IO.MemoryStream -ArgumentList (,$bytes)
    $bitmap = [System.Drawing.Bitmap]::FromStream($stream)
    $icon = $bitmap.GetHicon()
    try {
      $added = [DoremonTray]::Add($hwnd, $icon)
    } finally {
      if ($icon -ne [IntPtr]::Zero) { [void][DoremonTray]::DestroyIcon($icon) }
      $bitmap.Dispose()
      $stream.Dispose()
    }
    if (-not $added) { throw 'Shell_NotifyIcon failed' }
  }
  $out.WriteLine('OK')
  exit 0
} catch {
  $out.WriteLine('ERR:' + $_.Exception.Message)
  exit 1
}

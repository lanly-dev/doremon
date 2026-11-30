# Doremon Windows notification helper.
#
# Neutralino's os.showNotification() cannot report a click: its client takes no
# callback and the Windows backend is a plain balloon. Doremon therefore shows
# its own toast, with protocol activation. Clicking it runs this script again
# with -Raise, which brings the existing window back instead of starting a
# second copy of the app.
#
#   -Setup                              register the toast identity and protocol
#   -Cleanup                            remove the registration and its files
#   -Title64/-Body64 + -ParentPid       show one toast for that process
#   -Raise <uri>                        show, restore and focus that window
#
# -Setup only writes keys under HKCU and one shortcut in the user's Start menu,
# all owned by Doremon, and is idempotent; -Cleanup removes that, plus the copy
# of this script the protocol handler runs from %LOCALAPPDATA%\Doremon\native.

param(
  [switch]$Setup,
  [switch]$Cleanup,
  [string]$Title64 = '',
  [string]$Body64 = '',
  [int]$ParentPid = 0,
  [string]$Raise = ''
)

$ErrorActionPreference = 'Stop'
$out = [Console]::Out
$appId = 'app.doremon'
$scheme = 'doremon'
# Windows wants a CLSID on an unpackaged app's shortcut for toast activation.
# Protocol activation never uses it, so a fixed stub GUID is enough.
$activator = '{A7F3C2E1-9D46-4B1E-8C57-2D9E6A4F0B31}'

function DecodeText([string]$value) {
  if ([string]::IsNullOrEmpty($value)) { return '' }
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($value))
}

if ($Setup) {
  try {
    $protocolKey = 'HKCU:\Software\Classes\' + $scheme
    New-Item -Path ($protocolKey + '\shell\open\command') -Force | Out-Null
    Set-ItemProperty -Path $protocolKey -Name '(default)' -Value 'URL:Doremon'
    # An empty "URL Protocol" value is what marks the key as a handler.
    New-ItemProperty -Path $protocolKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    $command = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' +
      $PSCommandPath + '" -Raise "%1"'
    Set-ItemProperty -Path ($protocolKey + '\shell\open\command') -Name '(default)' -Value $command

    # Without a registered AUMID Windows refuses to show a toast for an
    # unpackaged app; this key also supplies the header name and icon.
    $toastKey = 'HKCU:\Software\Classes\AppUserModelId\' + $appId
    New-Item -Path $toastKey -Force | Out-Null
    Set-ItemProperty -Path $toastKey -Name 'DisplayName' -Value 'Doremon'
    $process = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
    if (-not ($process -and $process.Path)) {
      throw 'cannot resolve the application executable'
    }
    Set-ItemProperty -Path $toastKey -Name 'IconUri' -Value $process.Path

    # The AUMID key alone is not enough: the shell drops the banner of a
    # desktop app that has no Start-menu shortcut, and clicking that shortcut's
    # toast only works when it carries the AUMID and a toast activator CLSID.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DoremonShortcut {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PropertyKey { public Guid fmtid; public int pid; }

  [StructLayout(LayoutKind.Explicit)]
  public struct PropVariant {
    [FieldOffset(0)] public short vt;
    [FieldOffset(8)] public IntPtr pointer;
  }

  [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int cch, IntPtr data, uint flags);
    void GetIDList(out IntPtr pidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int cch);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int cch);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int cch);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short hotkey);
    void SetHotkey(short hotkey);
    void GetShowCmd(out int showCmd);
    void SetShowCmd(int showCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int cch, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
    void Resolve(IntPtr hwnd, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
  }

  [ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IPersistFile {
    void GetClassID(out Guid clsid);
    [PreserveSig] int IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string file, uint mode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string file, [MarshalAs(UnmanagedType.Bool)] bool remember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string file);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string file);
  }

  private static readonly Guid ShellLink = new Guid("00021401-0000-0000-C000-000000000046");

  private static PropertyKey AppIdKey() {
    return new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
  }

  private static PropertyKey ActivatorKey() {
    return new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 26 };
  }

  private static IShellLinkW NewLink() {
    return (IShellLinkW)Activator.CreateInstance(Type.GetTypeFromCLSID(ShellLink));
  }

  public static void Create(string lnk, string target, string working, string name, string appId, string clsid) {
    IShellLinkW link = NewLink();
    link.SetPath(target);
    link.SetWorkingDirectory(working);
    link.SetDescription(name);
    link.SetIconLocation(target, 0);

    IPropertyStore store = (IPropertyStore)link;
    PropertyKey idKey = AppIdKey();
    PropVariant idValue = new PropVariant();
    idValue.vt = 31; // VT_LPWSTR
    idValue.pointer = Marshal.StringToCoTaskMemUni(appId);
    store.SetValue(ref idKey, ref idValue);

    IntPtr guidMemory = Marshal.AllocCoTaskMem(16);
    Marshal.StructureToPtr(new Guid(clsid), guidMemory, false);
    PropertyKey clsidKey = ActivatorKey();
    PropVariant clsidValue = new PropVariant();
    clsidValue.vt = 72; // VT_CLSID
    clsidValue.pointer = guidMemory;
    store.SetValue(ref clsidKey, ref clsidValue);
    store.Commit();

    ((IPersistFile)link).Save(lnk, true);

    Marshal.FreeCoTaskMem(idValue.pointer);
    Marshal.FreeCoTaskMem(guidMemory);
  }
}
'@

    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    New-Item -Path $programs -ItemType Directory -Force | Out-Null
    $shortcut = Join-Path $programs 'Doremon.lnk'
    [DoremonShortcut]::Create(
      $shortcut,
      $process.Path,
      (Split-Path -Parent $process.Path),
      'Doremon',
      $appId,
      $activator
    )
    $out.WriteLine('OK')
    exit 0
  } catch {
    $out.WriteLine('ERR:' + $_.Exception.Message)
    exit 1
  }
}

if ($Cleanup) {
  try {
    # Teardown for -Setup: exactly what it created, plus the helper copy the
    # handler runs, and nothing else. A piece that is already gone is not an
    # error, so running this twice is harmless.
    $protocolKey = 'HKCU:\Software\Classes\' + $scheme
    if (Test-Path -LiteralPath $protocolKey) {
      Remove-Item -LiteralPath $protocolKey -Recurse -Force
    }

    $toastParent = 'HKCU:\Software\Classes\AppUserModelId'
    $toastKey = $toastParent + '\' + $appId
    if (Test-Path -LiteralPath $toastKey) {
      Remove-Item -LiteralPath $toastKey -Recurse -Force
    }
    # -Setup has to create the shared AppUserModelId container; drop it again
    # only when nothing else has registered there.
    if ((Test-Path -LiteralPath $toastParent) -and -not (Get-ChildItem -LiteralPath $toastParent)) {
      Remove-Item -LiteralPath $toastParent -Force
    }

    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $shortcut = Join-Path $programs 'Doremon.lnk'
    if (Test-Path -LiteralPath $shortcut) {
      Remove-Item -LiteralPath $shortcut -Force
    }

    # The protocol handler runs the durable copy of this script, so remove it too,
    # then the folders only when they are left empty. -Force makes hidden entries
    # count, or Remove-Item would be handed a folder it cannot delete.
    # Path must match ScriptRunner.folder(durable) and SCRIPT.name in notifier.js.
    $data = Join-Path $env:LOCALAPPDATA 'Doremon'
    $native = Join-Path $data 'native'
    $copy = Join-Path $native 'notify.ps1'
    if (Test-Path -LiteralPath $copy) {
      Remove-Item -LiteralPath $copy -Force
    }
    foreach ($dir in @($native, $data)) {
      if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) {
        Remove-Item -LiteralPath $dir -Force
      }
    }

    $out.WriteLine('OK')
    exit 0
  } catch {
    $out.WriteLine('ERR:' + $_.Exception.Message)
    exit 1
  }
}

if ($Raise) {
  # The activation URI carries the pid so a stale toast can never raise the
  # wrong window.
  $target = 0
  if ($Raise -match '/(\d+)$') { $target = [int]$Matches[1] }
  if ($target -le 0) {
    $out.WriteLine('ERR:no process id in ' + $Raise)
    exit 1
  }
  try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class DoremonWindow {
  private delegate bool EnumProc(IntPtr hwnd, IntPtr state);

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr state);
  [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int owner);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);

  public static bool Raise(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr hwnd, IntPtr state) {
      int owner;
      GetWindowThreadProcessId(hwnd, out owner);
      // Neutralino's window keeps its title while hidden, and a title skips the
      // framework's untitled helper windows.
      if (owner == pid && GetWindowTextLength(hwnd) > 0) { found = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return false;
    ShowWindow(found, 5);                          // SW_SHOW
    if (IsIconic(found)) { ShowWindow(found, 9); } // SW_RESTORE
    SetForegroundWindow(found);                    // best effort
    return true;
  }
}
'@
    if (-not [DoremonWindow]::Raise($target)) {
      $out.WriteLine('ERR:no window for process ' + $target)
      exit 1
    }
    exit 0
  } catch {
    $out.WriteLine('ERR:' + $_.Exception.Message)
    exit 1
  }
}

$title = DecodeText $Title64
if ([string]::IsNullOrEmpty($title)) {
  $out.WriteLine('ERR:missing title')
  exit 1
}
$body = DecodeText $Body64

try {
  $escapedTitle = [System.Security.SecurityElement]::Escape($title)
  $escapedBody = [System.Security.SecurityElement]::Escape($body)
  $xml = @"
<toast activationType="protocol" launch="${scheme}:show/$ParentPid">
  <visual>
    <binding template="ToastGeneric">
      <text>$escapedTitle</text>
      <text>$escapedBody</text>
    </binding>
  </visual>
</toast>
"@

  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $document = New-Object Windows.Data.Xml.Dom.XmlDocument
  $document.LoadXml($xml)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $document
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
  $out.WriteLine('OK')
  exit 0
} catch {
  $out.WriteLine('ERR:' + $_.Exception.Message)
  exit 1
}

<#
  Hitbox PC tracker (Windows PowerShell 5.1, no install needed).

  Notes which game you're actually playing and sends each finished session to your Hitbox service
  (the same Cloudflare Worker as PS5). Rules:
  - only the window in front counts; another window in front pauses the clock
  - idle: no keyboard, mouse or controller input for 5 minutes -> those minutes are taken back out
  - a game is anything in a game library folder (Steam, Epic, GOG, ...) or any program running full screen
    that isn't a known everyday app (browsers, video players, Office, Discord...). New ones are asked about
    in Hitbox once ("Sort new games"); "Not a game" there stops tracking that program for good.
  - launchers, anti-cheat, overlays and crash reporters (by their exact names) never count
  - a game that closes and reopens within 10 minutes stays one session
  - a break longer than 15 minutes splits the session
  - sleep, shutdown and the lock screen never count
  - sessions under 2 minutes are dropped
  - no internet: sessions wait in a queue and are sent later
  - a session that runs past midnight counts on the day it started
  - tray icon next to the clock: what's being tracked, Pause tracking, Open Hitbox,
    "Add a game it doesn't see" (lists open programs; pick a windowed game once and it's always tracked), Quit
  - also finds games through Windows' list of installed programs, by publisher (Blizzard, Riot, Rockstar, EA...)
  Only game names, the program name and the times are sent.

  Setup (once):   powershell -NoProfile -ExecutionPolicy Bypass -File .\hitbox-tracker.ps1 -Setup
  Remove:         powershell -NoProfile -ExecutionPolicy Bypass -File .\hitbox-tracker.ps1 -Uninstall
#>
param([switch]$Setup, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$Home2 = Join-Path $env:LOCALAPPDATA 'HitboxTracker'
$ConfigPath = Join-Path $Home2 'config.json'
$StatePath = Join-Path $Home2 'state.json'
$LogPath = Join-Path $Home2 'log.txt'
$Installed = Join-Path $Home2 'hitbox-tracker.ps1'
$Launcher = Join-Path $Home2 'start-hidden.vbs'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Hitbox tracker.lnk'

function Write-Log([string]$msg) {
  try {
    if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 512KB) { Move-Item $LogPath ($LogPath + '.old') -Force }
    Add-Content -Path $LogPath -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg)
  } catch {}
}

# ---------------------------------------------------------------- setup / uninstall
if ($Uninstall) {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*HitboxTracker*hitbox-tracker.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (Test-Path $Shortcut) { Remove-Item $Shortcut -Force }
  Write-Host 'Hitbox tracker removed from startup and stopped.'
  Write-Host ('Its folder (' + $Home2 + ') still holds your settings and any unsent sessions; delete it if you like.')
  return
}
if ($Setup) {
  New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
  $old = $null; if (Test-Path $ConfigPath) { $old = Get-Content $ConfigPath -Raw | ConvertFrom-Json }
  Write-Host ''
  Write-Host 'Hitbox PC tracker setup' -ForegroundColor Yellow
  Write-Host 'Use the same Service address and Key as in Hitbox > Settings > Import > PlayStation 5 and PC.'
  $url = Read-Host ('Service address' + $(if ($old) { ' [Enter keeps ' + $old.url + ']' } else { '' }))
  if (-not $url -and $old) { $url = $old.url }
  $key = Read-Host ('Key' + $(if ($old) { ' [Enter keeps the saved one]' } else { '' }))
  if (-not $key -and $old) { $key = $old.key }
  $url = ($url.Trim()).TrimEnd('/')
  if ($url -notmatch '^https://') { Write-Host 'The address should start with https://' -ForegroundColor Red; return }
  try {
    Invoke-RestMethod -Uri ($url + '/pcconfig') -Headers @{ Authorization = 'Bearer ' + $key.Trim() } -TimeoutSec 20 | Out-Null
    Write-Host 'Connected to your Hitbox service.' -ForegroundColor Green
  } catch {
    Write-Host ('Could not connect: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'Check the address and key, and that the worker has the new code (with /push), then run setup again.'
    return
  }
  $extra = @(); if ($old -and $old.extraFolders) { $extra = @($old.extraFolders) }
  $exes = @(); if ($old -and $old.extraExes) { $exes = @($old.extraExes) }   # games you added from the tray stay added
  $notifyOn = $true; if ($old -and ($old.PSObject.Properties.Name -contains 'notify')) { $notifyOn = [bool]$old.notify }
  $cfg = [ordered]@{ url = $url; key = $key.Trim(); extraFolders = $extra; extraExes = $exes; notify = $notifyOn; idleMinutes = 5; breakMinutes = 15; restartMinutes = 10; minMinutes = 2 }
  $cfg | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding UTF8
  Copy-Item -Path $PSCommandPath -Destination $Installed -Force
  $cmd = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""' + $Installed + '""'
  Set-Content -Path $Launcher -Encoding ASCII -Value ('CreateObject("WScript.Shell").Run "' + $cmd + '", 0, False')
  $ws = New-Object -ComObject WScript.Shell
  $lnk = $ws.CreateShortcut($Shortcut); $lnk.TargetPath = 'wscript.exe'; $lnk.Arguments = '"' + $Launcher + '"'; $lnk.WorkingDirectory = $Home2; $lnk.Description = 'Hitbox PC tracker'; $lnk.Save()
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*HitboxTracker*hitbox-tracker.ps1*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Process wscript.exe -ArgumentList ('"' + $Launcher + '"')
  Write-Host ''
  Write-Host 'Done. The tracker is running (look for the round icon next to the clock; it may be under the ^ arrow)' -ForegroundColor Green
  Write-Host 'and will start by itself whenever you sign in to Windows.'
  Write-Host ('To add a game folder it does not know: add it to "extraFolders" in ' + $ConfigPath + ' and restart the tracker.')
  return
}

# ---------------------------------------------------------------- the tracker
$created = $false
$mutex = New-Object System.Threading.Mutex($false, 'Local\HitboxTracker', [ref]$created)
if (-not $created) { return }

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

/* Hears game controllers in the background (Raw Input), so controller-only play never looks idle.
   PS4 and PS5 pads are read button by button (their motion sensors never stop sending);
   other pads use their first bytes, coarsely, so stick drift doesn't count. */
public class HbPad : NativeWindow {
  [StructLayout(LayoutKind.Sequential)] struct RAWINPUTDEVICE { public ushort page; public ushort usage; public uint flags; public IntPtr target; }
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] d, uint n, uint size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr h, uint cmd, IntPtr data, ref uint size, uint header);
  [DllImport("user32.dll")] static extern uint GetRawInputDeviceInfo(IntPtr dev, uint cmd, IntPtr data, ref uint size);
  public static DateTime Last = DateTime.MinValue;
  Dictionary<IntPtr, string> sigs = new Dictionary<IntPtr, string>();
  Dictionary<IntPtr, int[]> ids = new Dictionary<IntPtr, int[]>();
  public HbPad() {
    CreateHandle(new CreateParams());
    RAWINPUTDEVICE[] d = new RAWINPUTDEVICE[2];
    d[0].page = 1; d[0].usage = 4; d[0].flags = 0x100; d[0].target = Handle;
    d[1].page = 1; d[1].usage = 5; d[1].flags = 0x100; d[1].target = Handle;
    RegisterRawInputDevices(d, 2, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0xFF) { try { Read(m.LParam); } catch { } }
    base.WndProc(ref m);
  }
  int[] Id(IntPtr dev) {
    int[] v; if (ids.TryGetValue(dev, out v)) return v;
    v = new int[] { 0, 0 }; uint size = 32; IntPtr b = Marshal.AllocHGlobal(32);
    try { Marshal.WriteInt32(b, 0, 32); if (GetRawInputDeviceInfo(dev, 0x2000000b, b, ref size) > 0 && Marshal.ReadInt32(b, 4) == 2) { v[0] = Marshal.ReadInt32(b, 8); v[1] = Marshal.ReadInt32(b, 12); } }
    finally { Marshal.FreeHGlobal(b); }
    ids[dev] = v; return v;
  }
  static string Q(byte[] r, int stick, int trig, int btn, int last, int mask) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < 4; i++) sb.Append(r[stick + i] / 40).Append(',');
    if (trig >= 0) sb.Append(r[trig] > 40).Append(r[trig + 1] > 40).Append(',');
    sb.Append(r[btn]).Append(',').Append(r[btn + 1]).Append(',').Append(r[last] & mask);
    return sb.ToString();
  }
  string Sig(IntPtr dev, byte[] r) {
    int[] v = Id(dev); int n = r.Length;
    if (v[0] == 0x054C) {
      bool dualSense = v[1] == 0x0CE6 || v[1] == 0x0DF2;
      if (dualSense && r[0] == 0x01 && n >= 60) return Q(r, 1, 5, 8, 10, 0x07);
      if (dualSense && r[0] == 0x31 && n >= 12) return Q(r, 2, 6, 9, 11, 0x07);
      if (r[0] == 0x11 && n >= 13) return Q(r, 3, 11, 8, 10, 0x03);
      if (r[0] == 0x01 && n >= 10) return Q(r, 1, 8, 5, 7, 0x03);
    }
    StringBuilder g = new StringBuilder();
    for (int i = 1; i < Math.Min(9, n); i++) g.Append(r[i] / 48).Append(',');
    return g.ToString();
  }
  void Read(IntPtr h) {
    uint hs = (uint)(8 + IntPtr.Size * 2), size = 0;
    GetRawInputData(h, 0x10000003, IntPtr.Zero, ref size, hs);
    if (size == 0) return;
    IntPtr buf = Marshal.AllocHGlobal((int)size);
    try {
      if (GetRawInputData(h, 0x10000003, buf, ref size, hs) != size) return;
      if (Marshal.ReadInt32(buf, 0) != 2) return;
      IntPtr dev = Marshal.ReadIntPtr(buf, 8);
      int hidSize = Marshal.ReadInt32(buf, (int)hs), count = Marshal.ReadInt32(buf, (int)hs + 4);
      if (hidSize <= 0 || count <= 0) return;
      byte[] r = new byte[hidSize]; Marshal.Copy(new IntPtr(buf.ToInt64() + hs + 8), r, 0, hidSize);
      string s = Sig(dev, r), old;
      if (sigs.TryGetValue(dev, out old) && old != s) Last = DateTime.Now;
      sigs[dev] = s;
    } finally { Marshal.FreeHGlobal(buf); }
  }
}
public static class HbWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder s, ref int n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] struct XSTATE { public uint packet; public ushort buttons; public byte lt; public byte rt; public short lx; public short ly; public short rx; public short ry; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint XGet(uint i, out XSTATE s);
  static string[] lastPad = new string[4];
  static bool padOk = true;

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT mon; public RECT work; public uint flags; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  /* the window in front covers its whole screen (exclusive or borderless full screen) */
  public static bool ForegroundFullscreen() {
    IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return false;
    StringBuilder c = new StringBuilder(64); GetClassName(h, c, 64); string cls = c.ToString();
    if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd") return false;
    RECT r; if (!GetWindowRect(h, out r)) return false;
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(mi);
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.l <= mi.mon.l && r.t <= mi.mon.t && r.r >= mi.mon.r && r.b >= mi.mon.b;
  }
  public static uint ForegroundPid() {
    IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return 0;
    uint pid; GetWindowThreadProcessId(h, out pid); return pid;
  }
  public static string PathOf(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return null;
    try { StringBuilder sb = new StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : null; }
    finally { CloseHandle(h); }
  }
  /* seconds since the last keyboard or mouse input */
  public static double IdleSeconds() {
    LASTINPUTINFO l = new LASTINPUTINFO(); l.cbSize = (uint)Marshal.SizeOf(l);
    if (!GetLastInputInfo(ref l)) return 0;
    return unchecked((uint)Environment.TickCount - l.dwTime) / 1000.0;
  }
  /* true when a controller was used since the last call (buttons, triggers, or sticks beyond a dead zone, so drift doesn't count) */
  public static bool PadUsed() {
    if (!padOk) return false; bool used = false;
    try {
      for (uint i = 0; i < 4; i++) {
        XSTATE s; if (XGet(i, out s) != 0) { lastPad[i] = null; continue; }
        string sig = s.buttons + "|" + (s.lt > 40) + "|" + (s.rt > 40) + "|" + (s.lx / 9000) + "|" + (s.ly / 9000) + "|" + (s.rx / 9000) + "|" + (s.ry / 9000);
        if (lastPad[i] != null && lastPad[i] != sig) used = true;
        lastPad[i] = sig;
      }
    } catch { padOk = false; }
    return used;
  }
}
'@

New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
if (-not (Test-Path $ConfigPath)) { Write-Log 'No config.json: run the script with -Setup first.'; return }
$script:cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
$script:idleLimit = [double]$cfg.idleMinutes * 60
$script:breakLimit = [double]$cfg.breakMinutes * 60
$script:restartLimit = [double]$cfg.restartMinutes * 60
$script:minSecs = [double]$cfg.minMinutes * 60

# Launchers, anti-cheat, overlays, crash reporters, installers, tools: never a game.
$script:NotGame = '^(steam|steamwebhelper|steamservice|steamerrorreporter(64)?|gameoverlayui|epicgameslauncher|epicwebhelper|epiconlineservicesuserhelper|eadesktop|eabackgroundservice|ealauncher|ealink|origin|originwebhelperservice|upc|uplaywebcore|ubisoftconnect|galaxyclient|galaxyclient helper|gog galaxy notifications renderer|battle\.net|agent|riotclientservices|riotclientux|riotclientuxrender|xboxpcapp|gamingservices|gamingservicesnet|easyanticheat|easyanticheat_eos|easyanticheat_setup|eacoreservice|beservice|beservice_x64|bedaisy|vgc|vgtray|crashpad_handler|crashreportclient|unitycrashhandler32|unitycrashhandler64|crashsender|crashreporter|werfault|vrserver|vrmonitor|vrcompositor|vrdashboard|vrstartup|vrwebhelper|wallpaper32|wallpaper64|webwallpaper32|ui32|unrealcefsubprocess|cefsharp\.browsersubprocess|dxsetup|ue4prereqsetup_x64|vc_redist\.x64|vc_redist\.x86|dotnetfx)$'
# Everyday apps that often run full screen but are never games
$script:NotFullscreenGame = '^(chrome|msedge|firefox|opera|opera_gx|brave|vivaldi|arc|iexplore|vlc|mpc-hc|mpc-hc64|mpc-be64|potplayermini|potplayermini64|mpv|wmplayer|video\.ui|microsoft\.media\.player|netflix|disneyplus|plex|plex media player|kodi|stremio|spotify|winword|excel|powerpnt|outlook|olk|onenote|acrobat|acrord32|discord|slack|teams|ms-teams|zoom|whatsapp|telegram|explorer|applicationframehost|systemsettings|searchhost|searchapp|startmenuexperiencehost|shellexperiencehost|textinputhost|lockapp|taskmgr|mmc|cmd|powershell|pwsh|windowsterminal|wt|code|devenv|obs64|obs32|photoshop|lightroom|adobe premiere pro|afterfx|resolve|snippingtool|screenclippinghost|photos|mspaint|notepad|notepad\+\+|magnify|steamwebhelper|nvidia share|nvcontainer|gamebar|gamebarftserver|xboxgamebar)$'

# Where games live. Steam libraries all contain \steamapps\common\; Epic and GOG custom folders are read below.
$script:GameRoots = New-Object System.Collections.Generic.List[string]
foreach ($r in @('\steamapps\common\', '\Epic Games\', '\GOG Games\', '\GOG Galaxy\Games\', '\Ubisoft Game Launcher\games\', '\EA Games\', '\Origin Games\', '\XboxGames\', '\Riot Games\', '\Rockstar Games\', '\Battle.net Games\', '\itch\apps\', '\Amazon Games\Library\')) { $script:GameRoots.Add($r.ToLower()) }
foreach ($f in @($cfg.extraFolders)) { if ($f) { $script:GameRoots.Add(($f.TrimEnd('\') + '\').ToLower()) } }
$script:EpicNames = @{}
try {
  Get-ChildItem 'C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item' -ErrorAction SilentlyContinue | ForEach-Object {
    $m = Get-Content $_.FullName -Raw | ConvertFrom-Json
    if ($m.InstallLocation) { $loc = ($m.InstallLocation.TrimEnd('\') + '\').ToLower(); $script:GameRoots.Add($loc); $script:EpicNames[$loc] = $m.DisplayName }
  }
} catch {}
try {
  foreach ($k in @('HKLM:\SOFTWARE\WOW6432Node\GOG.com\Games', 'HKLM:\SOFTWARE\GOG.com\Games')) {
    Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath; if ($p.path) { $script:GameRoots.Add(($p.path.TrimEnd('\') + '\').ToLower()) } }
  }
} catch {}
# Games installed in their own folder (Battle.net, Riot, Rockstar, standalone installers): Windows' list of installed
# programs says who published them, so anything from a games publisher counts as a game folder.
$script:Publishers = 'Blizzard|Riot Games|Rockstar|Electronic Arts|Ubisoft|CD PROJEKT|Bethesda|Valve|Epic Games|miHoYo|HoYoverse|COGNOSPHERE|Square Enix|BANDAI NAMCO|CAPCOM|SEGA|Activision|Bungie|Paradox|Grinding Gear|Digital Extremes|Wargaming|Krafton|NetEase|Mojang|Innersloth|Supercell|FromSoftware|Larian'
$script:GameNames = @{}
try {
  foreach ($k in @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
    Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.Publisher -match $script:Publishers -and $_.InstallLocation -and $_.DisplayName -notmatch 'launcher|battle\.net|app$|client|redistributable|anticheat|anti-cheat|origin|ea app|ubisoft connect|epic games launcher|steam$' } | ForEach-Object {
      $loc = ($_.InstallLocation.Trim('"').TrimEnd('\') + '\').ToLower()
      if ($loc.Length -gt 6 -and $loc -notmatch '^[a-z]:\\(program files( \(x86\))?\\)?$') { $script:GameRoots.Add($loc); $script:GameNames[$loc] = $_.DisplayName }
    }
  }
} catch {}
# Programs you added yourself from the tray icon ("Add a game it doesn't see")
$script:ExtraExes = @{}; foreach ($x in @($cfg.extraExes)) { if ($x) { $script:ExtraExes[([string]$x).ToLower()] = $true } }
$script:Ignore = @{}
$script:NameCache = @{}

function Get-GameName([string]$path) {
  $lp = $path.ToLower()
  if ($script:NameCache.ContainsKey($lp)) { return $script:NameCache[$lp] }
  $name = $null
  $i = $lp.IndexOf('\steamapps\common\')
  if ($i -ge 0) {
    $dir = $path.Substring($i + 18).Split('\')[0]
    $apps = $path.Substring(0, $i + 11)
    try {
      Get-ChildItem (Join-Path $apps 'appmanifest_*.acf') -ErrorAction SilentlyContinue | ForEach-Object {
        if (-not $name) {
          $t = Get-Content $_.FullName -Raw
          if ($t -match '"installdir"\s+"([^"]+)"' -and $Matches[1] -ieq $dir -and $t -match '"name"\s+"([^"]+)"') { $name = $Matches[1] }
        }
      }
    } catch {}
    if (-not $name) { $name = $dir }
  }
  if (-not $name) { foreach ($loc in $script:EpicNames.Keys) { if ($lp.StartsWith($loc)) { $name = $script:EpicNames[$loc]; break } } }
  if (-not $name) { foreach ($loc in $script:GameNames.Keys) { if ($lp.StartsWith($loc)) { $name = $script:GameNames[$loc]; break } } }
  if (-not $name) {
    foreach ($r in $script:GameRoots) { $j = $lp.IndexOf($r); if ($j -ge 0) { $rest = $path.Substring($j + $r.Length).Split('\'); if ($rest.Length -gt 1 -and $rest[0]) { $name = $rest[0] } else { $name = $path.Substring(0, $j + $r.Length).TrimEnd('\').Split('\')[-1] }; break } }
  }
  if (-not $name) { try { $name = (Get-Item $path).VersionInfo.ProductName } catch {} }
  if (-not $name) { $name = [IO.Path]::GetFileNameWithoutExtension($path) }
  $script:NameCache[$lp] = $name
  return $name
}
function Test-Game([string]$path, [bool]$fullscreen) {
  if (-not $path) { return $false }
  $lp = $path.ToLower(); $exe = [IO.Path]::GetFileNameWithoutExtension($lp)
  if ($exe -match $script:NotGame) { return $false }
  if ($script:Ignore.ContainsKey($exe)) { return $false }
  if ($script:ExtraExes.ContainsKey($exe)) { return $true }
  foreach ($r in $script:GameRoots) { if ($lp.Contains($r)) { return $true } }
  # anywhere else: a full-screen program that isn't Windows itself or an everyday app counts, and Hitbox asks about it once
  if ($fullscreen -and -not $lp.StartsWith(($env:WINDIR + '\').ToLower()) -and $exe -notmatch $script:NotFullscreenGame) { return $true }
  return $false
}

# ---- state: open sessions per game (by program path) and the queue of finished ones waiting to be sent
$script:open = @{}
$script:queue = New-Object System.Collections.ArrayList
$script:paused = $false
$script:lastTick = Get-Date
$script:lastPad = Get-Date
$script:lastPush = [DateTime]::MinValue
$script:lastSave = Get-Date
$script:lastCfg = [DateTime]::MinValue
$script:status = 'Waiting for a game'

function Save-State {
  try {
    $o = @{ open = @($script:open.Values | ForEach-Object { @{ path = $_.path; title = $_.title; exe = $_.exe; start = $_.start.ToString('o'); end = $_.end.ToString('o'); lastActive = $_.lastActive.ToString('o'); active = $_.active; exited = $(if ($_.exited) { $_.exited.ToString('o') } else { $null }) } }); queue = @($script:queue) }
    ($o | ConvertTo-Json -Depth 5) | Set-Content -Path $StatePath -Encoding UTF8
  } catch { Write-Log ('save failed: ' + $_.Exception.Message) }
}
function Load-State {
  if (-not (Test-Path $StatePath)) { return }
  try {
    $o = Get-Content $StatePath -Raw | ConvertFrom-Json
    foreach ($q in @($o.queue)) { if ($q) { [void]$script:queue.Add(@{ id = $q.id; title = $q.title; exe = $q.exe; start = $q.start; end = $q.end; secs = $q.secs }) } }
    foreach ($s in @($o.open)) {
      if (-not $s) { continue }
      $script:open[$s.path] = @{ path = $s.path; title = $s.title; exe = $s.exe; start = [DateTime]::Parse($s.start); end = [DateTime]::Parse($s.end); lastActive = [DateTime]::Parse($s.lastActive); active = [double]$s.active; sinceInput = 0.0; exited = $(if ($s.exited) { [DateTime]::Parse($s.exited) } else { $null }) }
    }
  } catch { Write-Log ('load failed: ' + $_.Exception.Message) }
}
function Close-Session($s) {
  $script:open.Remove($s.path)
  if ($script:nowSent -eq $s.path) { Send-Now $null }
  if ($s.active -lt $script:minSecs) { Write-Log ('dropped short session: ' + $s.title + ' ' + [int]$s.active + 's'); return }
  $item = @{ id = ('pc-' + $s.start.ToUniversalTime().ToString('yyyyMMddHHmmss') + '-' + $s.exe); title = $s.title; exe = $s.exe; start = $s.start.ToUniversalTime().ToString('o'); end = $s.end.ToUniversalTime().ToString('o'); secs = [int][Math]::Round($s.active) }
  [void]$script:queue.Add($item)
  Write-Log ('session: ' + $s.title + ' ' + $s.start.ToString('yyyy-MM-dd HH:mm') + ', ' + [int]($s.active / 60) + ' min played')
  Save-State
}
function Send-Queue {
  if ($script:queue.Count -eq 0) { return }
  $script:lastPush = Get-Date
  try {
    $body = @{ sessions = @($script:queue) } | ConvertTo-Json -Depth 5
    Invoke-RestMethod -Method Post -Uri ($script:cfg.url + '/push') -Headers @{ Authorization = 'Bearer ' + $script:cfg.key } -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 20 | Out-Null
    Write-Log ('sent ' + $script:queue.Count + ' session(s)')
    $script:queue.Clear(); Save-State
  } catch { Write-Log ('send failed, will retry: ' + $_.Exception.Message) }
}
$script:nowSent = $null; $script:nowAt = [DateTime]::MinValue
function Send-Now($s) {
  # "playing now" for Hitbox: sent when a game starts, every 10 minutes while it's played, and cleared when it ends
  try {
    $b = $(if ($s) { @{ title = $s.title; exe = $s.exe; start = $s.start.ToUniversalTime().ToString('o') } } else { @{} }) | ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri ($script:cfg.url + '/now') -Headers @{ Authorization = 'Bearer ' + $script:cfg.key } -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 15 | Out-Null
    $script:nowSent = $(if ($s) { $s.path } else { $null }); $script:nowAt = Get-Date
  } catch { Write-Log ('could not send playing-now: ' + $_.Exception.Message) }
}
function Get-Config {
  $script:lastCfg = Get-Date
  try {
    $c = Invoke-RestMethod -Uri ($script:cfg.url + '/pcconfig') -Headers @{ Authorization = 'Bearer ' + $script:cfg.key } -TimeoutSec 20
    $script:Ignore = @{}; foreach ($x in @($c.ignore)) { if ($x) { $script:Ignore[[string]$x] = $true } }
  } catch { Write-Log ('could not read the not-a-game list: ' + $_.Exception.Message) }
}
# Windows notifications when tracking starts and stops (tray menu "Notifications" turns them off)
$script:notify = $(if ($cfg.PSObject.Properties.Name -contains 'notify') { [bool]$cfg.notify } else { $true })
function Notify([string]$title, [string]$text) {
  if (-not $script:notify -or -not $tray) { return }
  try { $tray.ShowBalloonTip(5000, $title, $text, [System.Windows.Forms.ToolTipIcon]::Info) } catch {}
}
function Fmt([double]$secs) { $m = [int][Math]::Floor($secs / 60); if ($m -ge 60) { return ([int][Math]::Floor($m / 60)).ToString() + 'h ' + ($m % 60) + 'm' } return $m.ToString() + 'm' }

# ---- one look every 5 seconds
function Tick {
  $now = Get-Date
  $dt = ($now - $script:lastTick).TotalSeconds; $script:lastTick = $now
  $gap = ($dt -gt 60) -or ($dt -lt 0)               # the PC slept, the tracker was held up, or the clock was set back: that time never counts
  $step = [Math]::Max(0, [Math]::Min($dt, 10))
  if ([HbWin]::PadUsed()) { $script:lastPad = $now }
  if ([HbPad]::Last -gt $script:lastPad) { $script:lastPad = [HbPad]::Last }
  $idle = [Math]::Min([HbWin]::IdleSeconds(), ($now - $script:lastPad).TotalSeconds)
  $locked = @(Get-Process -Name LogonUI -ErrorAction SilentlyContinue).Count -gt 0

  $fgPath = $null
  if (-not $script:paused -and -not $locked -and -not $gap) {
    $fgPid = [HbWin]::ForegroundPid()
    if ($fgPid -gt 0) {
      $p = [HbWin]::PathOf($fgPid)
      if ($p -and $script:open.ContainsKey($p)) { $fgPath = $p }                     # already tracking it: keep going even if it leaves full screen
      elseif (Test-Game $p ([HbWin]::ForegroundFullscreen())) { $fgPath = $p }
    }
  }

  if ($fgPath) {
    $s = $script:open[$fgPath]
    if ($idle -lt $script:idleLimit) {
      if (-not $s) {
        $s = @{ path = $fgPath; title = (Get-GameName $fgPath); exe = [IO.Path]::GetFileNameWithoutExtension($fgPath).ToLower(); start = $now.AddSeconds(-$step); end = $now; lastActive = $now; active = 0.0; sinceInput = 0.0; exited = $null }
        $script:open[$fgPath] = $s; Write-Log ('playing: ' + $s.title + ' (' + $fgPath + ')')
        Notify 'Hitbox is tracking' ($s.title + ' · started ' + $now.ToString('HH:mm'))
      }
      $s.active += $step; $s.end = $now; $s.lastActive = $now; $s.exited = $null
      if ($idle -le $step + 1) { $s.sinceInput = 0.0 } else { $s.sinceInput += $step }
      $script:status = 'Tracking: ' + $s.title + ' (' + (Fmt $s.active) + ')'
      if ($script:nowSent -ne $s.path -or ($now - $script:nowAt).TotalMinutes -ge 10) { Send-Now $s }
    } else {
      # idle for 5 minutes: take back the time counted since the last input
      if ($s -and $s.sinceInput -gt 0) { $s.active -= $s.sinceInput; $s.end = $s.end.AddSeconds(-$s.sinceInput); $s.lastActive = $s.end; $s.sinceInput = 0.0 }
      $script:status = 'Idle: ' + (Get-GameName $fgPath) + ' (not counting)'
    }
  } elseif ($script:paused) { $script:status = 'Paused' }
  elseif ($locked) { $script:status = 'Screen locked (not counting)' }
  else { $script:status = $(if ($script:open.Count) { 'Game not in front (not counting)' } else { 'Waiting for a game' }) }

  # close sessions: game closed for 10 minutes (so a quick restart stays one session), or a break over 15 minutes
  foreach ($s in @($script:open.Values)) {
    if ($s.path -ne $fgPath) { $s.sinceInput = 0.0 }
    $name = [IO.Path]::GetFileNameWithoutExtension($s.path)
    $running = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -eq $s.path -or -not $_.Path } catch { $true } }).Count -gt 0
    if (-not $running -and -not $s.exited) {
      $s.exited = $now
      Notify 'Stopped playing' ($s.title + ' · ' + (Fmt $s.active) + ' counted')
    }
    if ($running -and $s.exited) { $s.exited = $null; Notify 'Hitbox is tracking again' ($s.title + ' · same session') }
    $quiet = ($now - $s.lastActive).TotalSeconds
    if ((-not $running -and ($now - $s.exited).TotalSeconds -ge $script:restartLimit -and $quiet -ge $script:restartLimit) -or $quiet -ge $script:breakLimit) {
      if ($running) { Notify 'Stopped tracking' ($s.title + ' · no play for ' + [int]($script:breakLimit / 60) + ' minutes, ' + (Fmt $s.active) + ' counted') }
      Close-Session $s
    }
  }

  # "playing now" ends as soon as the game is closed or hasn't been played for 2 minutes (it comes back when you do)
  if ($script:nowSent) {
    $ns = $script:open[$script:nowSent]
    if (-not $ns -or $ns.exited -or ($now - $ns.lastActive).TotalSeconds -ge 120) { Send-Now $null }
  }
  if ($script:queue.Count -gt 0 -and ($now - $script:lastPush).TotalSeconds -ge 60) { Send-Queue }
  if (($now - $script:lastCfg).TotalMinutes -ge 60) { Get-Config }
  if (($now - $script:lastSave).TotalSeconds -ge 60) { $script:lastSave = $now; Save-State }
}

# ---- tray icon
$bmp = New-Object System.Drawing.Bitmap 16, 16
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(184, 87, 47))), 1, 1, 14, 14)
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(249, 237, 220))), 5, 5, 6, 6); $g.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
$bmpOff = New-Object System.Drawing.Bitmap 16, 16
$g = [System.Drawing.Graphics]::FromImage($bmpOff); $g.SmoothingMode = 'AntiAlias'
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(140, 128, 120))), 1, 1, 14, 14); $g.Dispose()
$iconOff = [System.Drawing.Icon]::FromHandle($bmpOff.GetHicon())

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon; $tray.Text = 'Hitbox tracker'; $tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miStatus = $menu.Items.Add('Waiting for a game'); $miStatus.Enabled = $false
[void]$menu.Items.Add('-')
$miPause = $menu.Items.Add('Pause tracking')
$miOpen = $menu.Items.Add('Open Hitbox')
$miAdd = New-Object System.Windows.Forms.ToolStripMenuItem("Add a game it doesn't see")
[void]$menu.Items.Add($miAdd)
[void]$miAdd.DropDownItems.Add('(open the game first)')
$miNotify = New-Object System.Windows.Forms.ToolStripMenuItem('Notifications')
$miNotify.CheckOnClick = $true; $miNotify.Checked = $script:notify
[void]$menu.Items.Add($miNotify)
$miLog = $menu.Items.Add('Open tracker folder')
[void]$menu.Items.Add('-')
$miQuit = $menu.Items.Add('Quit')
$tray.ContextMenuStrip = $menu

$miPause.add_Click({
  $script:paused = -not $script:paused
  $miPause.Text = $(if ($script:paused) { 'Resume tracking' } else { 'Pause tracking' })
  $tray.Icon = $(if ($script:paused) { $iconOff } else { $icon })
  Write-Log $(if ($script:paused) { 'paused' } else { 'resumed' })
})
$miOpen.add_Click({ Start-Process 'https://hitboxlog.github.io' })
$miNotify.add_Click({
  $script:notify = $miNotify.Checked
  try { $c = Get-Content $ConfigPath -Raw | ConvertFrom-Json; $c | Add-Member -NotePropertyName notify -NotePropertyValue $script:notify -Force; ($c | ConvertTo-Json) | Set-Content -Path $ConfigPath -Encoding UTF8 } catch {}
  Write-Log $(if ($script:notify) { 'notifications on' } else { 'notifications off' })
})
# list running programs with a window, so a game the tracker doesn't recognise can be added with one click
$miAdd.add_DropDownOpening({
  $miAdd.DropDownItems.Clear()
  $seen = @{}
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Sort-Object ProcessName | ForEach-Object {
    $p = $null; try { $p = [HbWin]::PathOf([uint32]$_.Id) } catch {}
    if (-not $p) { return }
    $exe = [IO.Path]::GetFileNameWithoutExtension($p).ToLower()
    if ($seen[$exe] -or $p.ToLower().StartsWith(($env:WINDIR + '\').ToLower()) -or $exe -match $script:NotFullscreenGame -or $exe -eq 'powershell') { return }
    $seen[$exe] = $true
    $it = New-Object System.Windows.Forms.ToolStripMenuItem(($_.MainWindowTitle + '  (' + $exe + '.exe)'))
    $it.Tag = $exe
    if ($script:ExtraExes.ContainsKey($exe) -or (Test-Game $p $false)) { $it.Checked = $true; $it.Enabled = $false }
    $it.add_Click({ param($sender, $e)
      $x = [string]$sender.Tag; $script:ExtraExes[$x] = $true
      try { $c = Get-Content $ConfigPath -Raw | ConvertFrom-Json; $list = @($c.extraExes) + $x | Where-Object { $_ } | Select-Object -Unique
        $c | Add-Member -NotePropertyName extraExes -NotePropertyValue @($list) -Force; ($c | ConvertTo-Json) | Set-Content -Path $ConfigPath -Encoding UTF8 } catch { Write-Log ('could not save: ' + $_.Exception.Message) }
      Write-Log ('added by hand: ' + $x); $tray.ShowBalloonTip(3000, 'Hitbox', ($x + '.exe will be tracked as a game.'), 'Info')
    })
    [void]$miAdd.DropDownItems.Add($it)
  }
  if ($miAdd.DropDownItems.Count -eq 0) { [void]$miAdd.DropDownItems.Add('(no other programs open)') }
})
$miLog.add_Click({ Start-Process explorer.exe $Home2 })
$quit = {
  foreach ($s in @($script:open.Values)) { if (($s.active) -ge $script:minSecs) { Close-Session $s } }
  Save-State; Send-Queue
  $tray.Visible = $false; $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}
$miQuit.add_Click($quit)
# Windows signing out or shutting down: keep everything for the next start (open sessions resume or close by the usual rules)
[Microsoft.Win32.SystemEvents]::add_SessionEnding({ Save-State })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 5000
$timer.add_Tick({
  try {
    Tick
    $miStatus.Text = $script:status
    $t = 'Hitbox: ' + $script:status; if ($t.Length -gt 63) { $t = $t.Substring(0, 60) + '...' }
    $tray.Text = $t
  } catch { Write-Log ('tick error: ' + $_.Exception.Message) }
})

try { $script:padWin = New-Object HbPad } catch { Write-Log ('controller listener unavailable: ' + $_.Exception.Message) }
Load-State
Write-Log ('tracker started; watching ' + $script:GameRoots.Count + ' game folders')
Get-Config
$timer.Start()
[System.Windows.Forms.Application]::Run()

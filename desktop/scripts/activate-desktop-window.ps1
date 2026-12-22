# Activates an existing healthy dda desktop window sharing the default WebView2
# profile (including target/installed builds and elevated instances). Emits
# exactly one JSON line on stdout; exits nonzero on any error so the caller can
# refuse to spawn a duplicate.

$ErrorActionPreference = 'Stop'

$dryRun = ([System.Environment]::GetEnvironmentVariable('DDA_LAUNCH_DRY_RUN') -eq '1')

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class W32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool FlashWindow(IntPtr hWnd, bool bInvert);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr hObject);
}
'@

$targetExe = [System.Environment]::GetEnvironmentVariable('DDA_LAUNCH_TARGET_EXE')
$targetExeLower = if ([string]::IsNullOrWhiteSpace($targetExe)) { '' } else { ([System.IO.Path]::GetFullPath($targetExe)).ToLowerInvariant() }

$localAppData = [System.Environment]::GetEnvironmentVariable('LOCALAPPDATA')
$defaultWvDir = if ([string]::IsNullOrWhiteSpace($localAppData)) {
  ''
} else {
  ([System.IO.Path]::GetFullPath((Join-Path $localAppData 'com.hmcodex.desktop\EBWebView'))).TrimEnd('\', '/').ToLowerInvariant()
}

# Identify dda-desktop processes that explicitly own an isolated WebView2 user
# data folder (e.g. UI test fixtures) so we do not hijack them.
$isolatedPids = @{}
if ($defaultWvDir.Length -gt 0) {
  $wvProcs = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue
  foreach ($wv in $wvProcs) {
    $cmd = $wv.CommandLine
    if (-not $cmd) { continue }
    if ($cmd -match '--user-data-dir=(?:"([^"]+)"|([^\s]+))') {
      $rawDir = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
      try {
        $normDir = ([System.IO.Path]::GetFullPath($rawDir)).TrimEnd('\', '/').ToLowerInvariant()
        if ($normDir -ne $defaultWvDir -and $wv.ParentProcessId) {
          $isolatedPids[[int]$wv.ParentProcessId] = $true
        }
      } catch { continue }
    }
  }
}

# Collect dda-desktop processes using the default WebView2 profile, including
# target/installed builds and elevated instances (via PROCESS_QUERY_LIMITED_INFORMATION).
$validPids = @{}
$elevatedPids = @{}
$procs = Get-Process -Name 'dda-desktop' -ErrorAction SilentlyContinue
foreach ($p in $procs) {
  if ($isolatedPids.ContainsKey($p.Id)) { continue }
  $exe = $null
  try { $exe = $p.Path } catch { $exe = $null }
  if ([string]::IsNullOrWhiteSpace($exe)) {
    $hLimited = [W32]::OpenProcess(0x1000, $false, $p.Id)
    if ($hLimited -ne [IntPtr]::Zero) {
      try {
        $sb = New-Object System.Text.StringBuilder 1024
        $sz = $sb.Capacity
        if ([W32]::QueryFullProcessImageName($hLimited, 0, $sb, [ref]$sz) -and $sz -gt 0) {
          $exe = $sb.ToString()
        }
      } finally {
        [void][W32]::CloseHandle($hLimited)
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($exe)) { continue }
  try {
    $validPids[$p.Id] = [System.IO.Path]::GetFullPath($exe)
  } catch { continue }

  $hFull = [W32]::OpenProcess(0x0400, $false, $p.Id)
  if ($hFull -eq [IntPtr]::Zero) {
    $elevatedPids[$p.Id] = $true
  } else {
    [void][W32]::CloseHandle($hFull)
  }
}

if ($validPids.Count -eq 0) { Write-Output '{"existing":false}'; exit 0 }

# Enumerate top-level windows; accept only a VISIBLE 'Tauri Window' class
# owned by a valid pid — #32770 error dialogs and hidden windows are skipped.
$found = @{}
$callback = [W32+EnumWindowsProc]{
  param($hWnd, $lParam)
  $procId = [uint32]0
  [void][W32]::GetWindowThreadProcessId($hWnd, [ref]$procId)
  if ($validPids.ContainsKey([int]$procId) -and [W32]::IsWindowVisible($hWnd)) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][W32]::GetClassName($hWnd, $sb, $sb.Capacity)
    if ($sb.ToString() -eq 'Tauri Window') { $script:found[[int]$procId] = $hWnd }
  }
  return $true
}
[void][W32]::EnumWindows($callback, [IntPtr]::Zero)

if ($found.Count -eq 0) { Write-Output '{"existing":false}'; exit 0 }

$first = $found.GetEnumerator() | Select-Object -First 1
$pid_ = [int]$first.Key
$hWnd = $first.Value

$exePath = $validPids[$pid_]
$buildDir = [System.IO.Path]::GetDirectoryName($exePath)
$isElevated = $elevatedPids.ContainsKey($pid_)
$isStale = ($targetExeLower.Length -gt 0) -and ($exePath.ToLowerInvariant() -ne $targetExeLower)

if ($isStale) {
  if ($isElevated) {
    if (-not $dryRun) {
      [void][W32]::ShowWindow($hWnd, 9)
      $raised = [W32]::SetForegroundWindow($hWnd)
      if (-not $raised) { [void][W32]::FlashWindow($hWnd, $true) }
    }
    $result = @{ existing = $true; stale = $true; elevated = $true; busy = $true; pid = $pid_; executable = $exePath; buildDirectory = $buildDir }
    Write-Output (ConvertTo-Json -InputObject $result -Compress)
    exit 0
  }

  $taskChildren = Get-CimInstance Win32_Process -Filter "ParentProcessId=$pid_ AND Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and ($_.CommandLine -match 'index\.mjs["''\s]+task(\s|$)') }
  if ($null -eq $taskChildren -or @($taskChildren).Count -eq 0) {
    if ($dryRun) {
      Write-Output (ConvertTo-Json -InputObject @{ existing = $false; wouldCloseStalePid = $pid_ } -Compress)
      exit 0
    }
    [void][W32]::PostMessage($hWnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    $deadline = [DateTime]::UtcNow.AddMilliseconds(4000)
    $exited = $false
    while ([DateTime]::UtcNow -lt $deadline) {
      if (-not (Get-Process -Id $pid_ -ErrorAction SilentlyContinue)) { $exited = $true; break }
      Start-Sleep -Milliseconds 120
    }
    if ($exited) {
      $wvDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
      while ([DateTime]::UtcNow -lt $wvDeadline) {
        $wvChildren = Get-CimInstance Win32_Process -Filter "ParentProcessId=$pid_ AND Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue
        $hasDefaultWv = $false
        if ($defaultWvDir.Length -gt 0 -and @(Get-Process -Name 'dda-desktop' -ErrorAction SilentlyContinue).Count -eq 0) {
          $defaultWv = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and ($_.CommandLine.ToLowerInvariant().Contains($defaultWvDir)) }
          if ($null -ne $defaultWv -and @($defaultWv).Count -gt 0) { $hasDefaultWv = $true }
        }
        if (($null -eq $wvChildren -or @($wvChildren).Count -eq 0) -and (-not $hasDefaultWv)) { break }
        Start-Sleep -Milliseconds 100
      }
      Write-Output (ConvertTo-Json -InputObject @{ existing = $false; closedStalePid = $pid_ } -Compress)
      exit 0
    }
  }
  if (-not $dryRun) {
    [void][W32]::ShowWindow($hWnd, 9)
    $raised = [W32]::SetForegroundWindow($hWnd)
    if (-not $raised) { [void][W32]::FlashWindow($hWnd, $true) }
  }
  $result = @{ existing = $true; stale = $true; busy = $true; pid = $pid_; executable = $exePath; buildDirectory = $buildDir }
  Write-Output (ConvertTo-Json -InputObject $result -Compress)
  exit 0
}

# Restore + raise; if Windows denies foreground, still report existing so no
# duplicate process is spawned.
if (-not $dryRun) {
  [void][W32]::ShowWindow($hWnd, 9)
  $raised = [W32]::SetForegroundWindow($hWnd)
  if (-not $raised) { [void][W32]::FlashWindow($hWnd, $true) }
}

$result = @{ existing = $true; stale = $false; pid = $pid_; executable = $exePath; buildDirectory = $buildDir }
if ($isElevated) { $result['elevated'] = $true }
Write-Output (ConvertTo-Json -InputObject $result -Compress)
exit 0

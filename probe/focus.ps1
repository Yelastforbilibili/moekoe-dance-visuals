# 把 MoeKoe 主窗口提到前台并解除 Chromium 的 occlusion 判定。
# 关键：窗口最小化时 GetWindowRect 会返回很小的尺寸，所以必须"先 SW_RESTORE，再判断"。
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File .\probe\focus.ps1
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WApi {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
'@

$procs = @(Get-Process -Name '*MoeKoe*' -ErrorAction SilentlyContinue)
if ($procs.Count -eq 0) { 'no MoeKoe process'; exit 1 }

# 候选：优先用进程自己的 MainWindowHandle；否则枚举该进程所有带标题的窗口
$candidates = @()
foreach ($p in $procs) {
  if ($p.MainWindowHandle -ne 0) { $candidates += [IntPtr]$p.MainWindowHandle }
}

if ($candidates.Count -eq 0) {
  $pids = @($procs | Select-Object -ExpandProperty Id)
  $cb = [WApi+EnumWindowsProc]{
    param($h, $l)
    $procId = 0
    [void][WApi]::GetWindowThreadProcessId($h, [ref]$procId)
    if (($pids -contains [int]$procId) -and ([WApi]::GetWindowTextLength($h) -gt 0)) {
      $candidates += $h
    }
    return $true
  }
  [void][WApi]::EnumWindows($cb, [IntPtr]::Zero)
}

if ($candidates.Count -eq 0) { 'no main window found'; exit 1 }

$best = $null
$bestArea = -1
foreach ($h in $candidates) {
  [void][WApi]::ShowWindow($h, 9)   # SW_RESTORE（最小化窗口必须先还原才量得出真实尺寸）
  Start-Sleep -Milliseconds 120
  $rect = New-Object WApi+RECT
  if ([WApi]::GetWindowRect($h, [ref]$rect)) {
    $area = ($rect.Right - $rect.Left) * ($rect.Bottom - $rect.Top)
    if ($area -gt $bestArea) { $bestArea = $area; $best = $h }
  }
}

if ($null -eq $best) { 'no measurable window'; exit 1 }

# HWND_TOPMOST(-1) | SWP_NOSIZE(1) | SWP_NOMOVE(2) | SWP_SHOWWINDOW(0x40)
# Chromium 判定"被遮挡"时会把 visibilityState 置 hidden，rAF 与计时器停摆；只有 TOPMOST 能解。
$SWP = 0x0001 -bor 0x0002 -bor 0x0040
[void][WApi]::ShowWindow($best, 5)   # SW_SHOW
[void][WApi]::SetWindowPos($best, [IntPtr](-1), 0, 0, 0, 0, $SWP)
[void][WApi]::BringWindowToTop($best)
[void][WApi]::SetForegroundWindow($best)

"focused hwnd=$best area=$bestArea iconic=$([WApi]::IsIconic($best))"

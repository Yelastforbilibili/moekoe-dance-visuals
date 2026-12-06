# Capture the MoeKoe window into a PNG (works even when occluded, via PrintWindow).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\probe\shot.ps1 -Out probe\out\shot.png
param(
  [string]$Out = "probe\out\shot.png",
  [int]$ProcessId = 0,
  [double]$Scale = 1.75
)

Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Get-TargetWindow {
  if ($ProcessId -ne 0) {
    $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne 0) { return $p }
    return $null
  }
  return Get-Process -Name 'MoeKoe*' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
}

$proc = Get-TargetWindow
if (-not $proc) { Write-Output "no-window"; exit 1 }

$hwnd = $proc.MainWindowHandle
[void][Win]::ShowWindow($hwnd, 9)
[void][Win]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 450

$rect = New-Object Win+RECT
[void][Win]::GetWindowRect($hwnd, [ref]$rect)
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
if ($w -le 0 -or $h -le 0) { Write-Output "bad-rect $w x $h"; exit 1 }

# Capture at physical pixels (page dpr = 1.75 on this machine; pass -Scale to override)
$bmp = New-Object System.Drawing.Bitmap ([int]($w * $Scale)), ([int]($h * $Scale))
$gfx = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $gfx.GetHdc()
$ok = [Win]::PrintWindow($hwnd, $hdc, 2)
$gfx.ReleaseHdc($hdc)
$gfx.Dispose()

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$bmp.Save((Resolve-Path -LiteralPath (Split-Path -Parent $Out)).Path + "\" + (Split-Path -Leaf $Out), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

Write-Output ("captured hwnd=$hwnd rect=${w}x${h} scale=$Scale ok=$ok out=$Out")

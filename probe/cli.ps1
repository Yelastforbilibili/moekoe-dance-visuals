<#
  M0 remote-control CLI: enqueue one command to the local sink and wait for the probe's cmd-ack.
  ASCII-only on purpose (Windows PowerShell 5.1 reads BOM-less .ps1 as ANSI).
  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File probe\cli.ps1 -Cmd info
    powershell -NoProfile -ExecutionPolicy Bypass -File probe\cli.ps1 -Cmd click -ArgsJson '{"sel":".album-art"}'
  Note: the host window must be visible/foreground, otherwise the renderer timers get throttled
        and the probe stalls.
#>
param(
  [Parameter(Mandatory = $true)][string]$Cmd,
  [string]$ArgsJson = '{}',
  [string]$ArgsB64 = '',
  [int]$WaitSec = 15,
  [switch]$Raw
)

$ErrorActionPreference = 'Stop'
$sink = 'http://127.0.0.1:8799'
$j = Join-Path $PSScriptRoot 'out\reports.jsonl'

if ($ArgsB64) { $ArgsJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ArgsB64)) }
$before = if (Test-Path $j) { @(Get-Content $j -Encoding UTF8).Count } else { 0 }

function ToHash($o) {
  $h = @{}
  if ($null -eq $o) { return $h }
  foreach ($p in $o.PSObject.Properties) { $h[$p.Name] = $p.Value }
  return $h
}

$argsObj = ToHash ($ArgsJson | ConvertFrom-Json)
$body = (ConvertTo-Json -InputObject @{ cmd = $Cmd; args = $argsObj } -Depth 8 -Compress)
$job = Invoke-RestMethod -Uri "$sink/cmd" -Method Post -ContentType 'application/json' -Body $body
$id = $job.job.id

$deadline = (Get-Date).AddSeconds($WaitSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 300
  if (-not (Test-Path $j)) { continue }
  $lines = @(Get-Content $j -Encoding UTF8)
  for ($i = $before; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -notmatch '"tag":"cmd-ack"') { continue }
    try { $o = $lines[$i] | ConvertFrom-Json } catch { continue }
    if ($o.id -ne $id) { continue }
    if ($Raw) { ConvertTo-Json -InputObject $o -Depth 12 }
    else {
      Write-Output ("#{0} {1} ok={2}" -f $o.id, $o.cmd, $o.result.ok)
      ConvertTo-Json -InputObject $o.result -Depth 12 -Compress
      if ($o.state) { Write-Output ('state: ' + (ConvertTo-Json -InputObject $o.state -Depth 6 -Compress)) }
    }
    exit 0
  }
}
Write-Output "TIMEOUT waiting for cmd-ack #$id (host window not visible/foreground -> timers throttled)"
exit 1

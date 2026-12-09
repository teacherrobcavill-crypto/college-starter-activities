<#
.SYNOPSIS
  Optional zero-click Windows projector watcher for College Starter Activities.
  Detects when a second monitor (projector/SMART board) is plugged in and launches
  Microsoft Edge in full-screen app mode on Display 2.
#>
param(
  [string]$BoardUrl = "https://teacherrobcavill-crypto.github.io/college-starter-activities/?mode=board"
)

Add-Type -AssemblyName System.Windows.Forms
Write-Host "Watching for classroom projector connection... (Press Ctrl+C to stop)" -ForegroundColor Cyan

$launched = $false
while ($true) {
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $external = $screens | Where-Object { -not $_.Primary } | Select-Object -First 1

  if ($external -and -not $launched) {
    $x = $external.WorkingArea.Left
    $y = $external.WorkingArea.Top
    Write-Host "Projector detected at ($x, $y) — launching Board full-screen..." -ForegroundColor Green
    Start-Process "msedge.exe" -ArgumentList "--app=`"$BoardUrl`" --window-position=$x,$y --start-fullscreen"
    $launched = $true
  } elseif (-not $external) {
    $launched = $false
  }
  Start-Sleep -Seconds 2
}

param(
  [ValidateSet('check', 'stop', 'restart-boot')]
  [string]$Action = 'check',
  [string]$FlagFile = ''
)

$ErrorActionPreference = 'SilentlyContinue'
$ProcessName = 'Minecraft Server Manager'
$BootTaskName = 'MinecraftServerManager-BootDaemon'

function Get-DaemonConnection {
  $candidates = @()
  if ($env:ProgramData) { $candidates += (Join-Path $env:ProgramData 'MinecraftServerManager') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'MinecraftServerManager') }
  if ($env:USERPROFILE) { $candidates += (Join-Path $env:USERPROFILE '.minecraft-server-manager') }

  $port = 47821
  $token = ''
  foreach ($dir in $candidates) {
    $tokenPath = Join-Path $dir 'daemon.token'
    if (Test-Path $tokenPath) {
      $token = (Get-Content -Path $tokenPath -Raw -ErrorAction SilentlyContinue).Trim()
      $settingsPath = Join-Path $dir 'settings.json'
      if (Test-Path $settingsPath) {
        try {
          $cfg = Get-Content -Path $settingsPath -Raw | ConvertFrom-Json
          if ($cfg.daemonPort -and [int]$cfg.daemonPort -gt 0) {
            $port = [int]$cfg.daemonPort
          }
        } catch {}
      }
      break
    }
  }
  return @{ Port = $port; Token = $token }
}

function Test-IsAdmin {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

function Get-MsmProcesses {
  return @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
}

function Test-BootTaskRunning {
  try {
    $t = Get-ScheduledTask -TaskName $BootTaskName -ErrorAction SilentlyContinue
    return ($null -ne $t -and $t.State.ToString() -eq 'Running')
  } catch {
    return $false
  }
}

function Get-RunningMinecraftServerCount {
  $conn = Get-DaemonConnection
  if (-not $conn.Token) { return 0 }
  try {
    $resp = Invoke-RestMethod `
      -Uri "http://127.0.0.1:$($conn.Port)/api/servers" `
      -Headers @{ 'x-msm-token' = $conn.Token } `
      -TimeoutSec 2 `
      -ErrorAction Stop
    if ($resp -and $resp.states) {
      $active = @($resp.states | Where-Object {
        $_.status -eq 'running' -or $_.status -eq 'starting' -or $_.status -eq 'stopping'
      })
      return $active.Count
    }
  } catch {}
  return 0
}

function Request-GracefulDaemonShutdown {
  $conn = Get-DaemonConnection
  if (-not $conn.Token) { return $false }
  try {
    Invoke-RestMethod `
      -Method Post `
      -Uri "http://127.0.0.1:$($conn.Port)/api/daemon/shutdown" `
      -Headers @{ 'x-msm-token' = $conn.Token } `
      -TimeoutSec 3 `
      -ErrorAction Stop | Out-Null
    return $true
  } catch {
    return $false
  }
}

if ($Action -eq 'check') {
  $appRunning = (Get-MsmProcesses).Count -gt 0
  $bootRunning = Test-BootTaskRunning
  if (-not $appRunning -and -not $bootRunning) {
    exit 0
  }

  $code = 0
  if ($appRunning) { $code = $code -bor 1 }
  if ($bootRunning) { $code = $code -bor 2 }

  $activeMc = Get-RunningMinecraftServerCount
  if ($activeMc -gt 0) { $code = $code -bor 4 }

  if (-not (Test-IsAdmin)) { $code = $code -bor 8 }
  exit $code
}

if ($Action -eq 'stop') {
  $bootRunning = Test-BootTaskRunning
  if ($bootRunning -and $FlagFile) {
    try {
      Set-Content -Path $FlagFile -Value '1' -Encoding ASCII -Force
    } catch {}
  }

  # 1. Ask local daemon to gracefully flush/stop any active Minecraft servers and exit cleanly
  $sentShutdown = Request-GracefulDaemonShutdown
  if ($sentShutdown) {
    for ($i = 0; $i -lt 50; $i++) {
      Start-Sleep -Milliseconds 500
      $alive = Get-MsmProcesses
      $stillBoot = Test-BootTaskRunning
      if ($alive.Count -eq 0 -and -not $stillBoot) {
        exit 0
      }
      # Check if daemon HTTP port already closed so we don't wait the full 25s when only UI window remains
      $conn = Get-DaemonConnection
      $daemonAlive = $false
      try {
        Invoke-RestMethod -Uri "http://127.0.0.1:$($conn.Port)/api/health" -TimeoutSec 1 -ErrorAction Stop | Out-Null
        $daemonAlive = $true
      } catch {}
      if (-not $daemonAlive) {
        break
      }
    }
  }

  # 2. Stop Pre-Login WoL Boot Service if it is still running (requires Admin if running as SYSTEM)
  if (Test-BootTaskRunning) {
    try {
      Stop-ScheduledTask -TaskName $BootTaskName -ErrorAction Stop
      for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Milliseconds 400
        if (-not (Test-BootTaskRunning)) { break }
      }
    } catch {}
  }

  # 3. Gently ask any remaining Minecraft Server Manager UI windows to close first
  $remaining = Get-MsmProcesses
  foreach ($p in $remaining) {
    try { [void]$p.CloseMainWindow() } catch {}
  }
  if ($remaining.Count -gt 0) {
    for ($i = 0; $i -lt 6; $i++) {
      Start-Sleep -Milliseconds 400
      if ((Get-MsmProcesses).Count -eq 0) { break }
    }
  }

  # 4. Force-close ONLY remaining Minecraft Server Manager.exe processes (never touches other apps or games)
  $remaining = Get-MsmProcesses
  foreach ($p in $remaining) {
    try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($remaining.Count -gt 0) {
    for ($i = 0; $i -lt 6; $i++) {
      Start-Sleep -Milliseconds 300
      if ((Get-MsmProcesses).Count -eq 0) { break }
    }
  }

  # 5. Final verification: return 0 only if all MSM processes & boot service are cleanly stopped
  $stillRunning = (Get-MsmProcesses).Count -gt 0
  $stillBootRunning = Test-BootTaskRunning
  if ($stillRunning -or $stillBootRunning) {
    exit 1
  }
  exit 0
}

if ($Action -eq 'restart-boot') {
  if ($FlagFile -and (Test-Path $FlagFile)) {
    try { Remove-Item -Path $FlagFile -Force -ErrorAction SilentlyContinue } catch {}
    try {
      Start-ScheduledTask -TaskName $BootTaskName -ErrorAction SilentlyContinue
    } catch {}
  }
  exit 0
}

exit 0

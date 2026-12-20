# Installs Minecraft Server Manager as a Windows AtStartup (pre-login / WoL) background daemon.
# Runs as NT AUTHORITY\SYSTEM before Windows login so Wake-on-LAN starts servers automatically.
$ErrorActionPreference = 'Stop'

$TaskName = 'MinecraftServerManager-BootDaemon'
$BundledDaemon = Join-Path (Split-Path $PSScriptRoot -Parent) 'daemon.cjs'
$AppRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$PackagedExe = Join-Path $AppRoot 'Minecraft Server Manager.exe'

if (Test-Path $BundledDaemon) {
    # Installed application mode (works with zero external Node.js installation!)
    if (Test-Path $PackagedExe) {
        $WrapperCmd = Join-Path $PSScriptRoot 'run-boot-daemon.cmd'
        $CmdContent = "@echo off`r`nset ELECTRON_RUN_AS_NODE=1`r`n`"$PackagedExe`" `"$BundledDaemon`" --service`r`n"
        Set-Content -Path $WrapperCmd -Value $CmdContent -Encoding ASCII
        $Action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$WrapperCmd`"" -WorkingDirectory $AppRoot
    } else {
        $NodeExe = (Get-Command node.exe -ErrorAction Stop).Source
        $Action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$BundledDaemon`" --service" -WorkingDirectory (Split-Path $BundledDaemon -Parent)
    }
} else {
    # Development workspace mode
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $DaemonEntry = Join-Path $RepoRoot 'packages\daemon\dist\index.js'
    $NodeExe = (Get-Command node.exe -ErrorAction Stop).Source
    if (-not (Test-Path $DaemonEntry)) {
        throw "Built daemon entry not found at $DaemonEntry. Run 'pnpm build' first."
    }
    $Action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$DaemonEntry`" --service" -WorkingDirectory $RepoRoot
}

$Trigger = New-ScheduledTaskTrigger -AtStartup

$Principal = New-ScheduledTaskPrincipal `
    -UserId 'NT AUTHORITY\SYSTEM' `
    -LogonType ServiceAccount `
    -RunLevel Highest

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

# Ensure %ProgramData%\MinecraftServerManager exists with hardened ACLs:
# Full Control for SYSTEM, Administrators, and the installing user; no read inheritance for unprivileged other local accounts.
$DataDir = Join-Path ($env:ProgramData) 'MinecraftServerManager'
if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}
$CurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $DataDir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "${CurrentUser}:(OI)(CI)F" | Out-Null

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Principal $Principal `
    -Settings $Settings `
    -Description 'Minecraft Server Manager headless background daemon. Starts before Windows login for Wake-on-LAN auto-start and scheduled backups.' `
    -Force | Out-Null

Write-Host "Installed pre-login WoL boot daemon task: $TaskName"

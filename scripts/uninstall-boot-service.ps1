$ErrorActionPreference = 'Stop'
$TaskName = 'MinecraftServerManager-BootDaemon'

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed pre-login boot daemon task: $TaskName"
} else {
    Write-Host "Task $TaskName was not installed."
}

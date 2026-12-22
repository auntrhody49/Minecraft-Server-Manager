; Custom NSIS pre-install / pre-uninstall process checker for Minecraft Server Manager.
; Safely inspects and closes only Minecraft Server Manager processes and its optional
; Pre-Login Boot Service (never touches unrelated apps or games), warns the user when
; active Minecraft servers are online or when elevated privileges are required, and
; restarts the Pre-Login Boot Service after installation if it was running beforehand.

!macro customHeader
  !ifndef MSM_PREINSTALL_VARS
    !define MSM_PREINSTALL_VARS
    Var /GLOBAL msmCheckCode
    Var /GLOBAL msmBitTmp
    Var /GLOBAL msmBootFlagFile
    Var /GLOBAL msmPreCheckDone
  !endif
!macroend

!macro MSM_RUN_PREINSTALL_CHECK
  !define MSM_UID ${__LINE__}
  ${If} $msmPreCheckDone != "1"
    InitPluginsDir
    StrCpy $msmBootFlagFile "$PLUGINSDIR\msm-restart-boot.flag"
    File /oname=$PLUGINSDIR\msm-preinstall.ps1 "${BUILD_RESOURCES_DIR}\preinstall-check.ps1"

    ; Verify PowerShell is available and usable
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "exit 0"`
    Pop $R9

    ${If} $R9 == 0
      msm_ps_check_loop_${MSM_UID}:
        nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\msm-preinstall.ps1" -Action check -FlagFile "$msmBootFlagFile"`
        Pop $msmCheckCode

        ; 0 = nothing running, safe to proceed immediately
        ${If} $msmCheckCode == 0
          Goto msm_check_done_${MSM_UID}
        ${EndIf}

        ; Check bit 2 (BootDaemon running) AND bit 8 (not running as Administrator)
        IntOp $msmBitTmp $msmCheckCode & 10
        ${If} $msmBitTmp == 10
          ${If} ${Silent}
            ; Give in-flight auto-updater shutdown a brief grace period before alerting
            Sleep 2500
            nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\msm-preinstall.ps1" -Action check -FlagFile "$msmBootFlagFile"`
            Pop $msmCheckCode
            ${If} $msmCheckCode == 0
              Goto msm_check_done_${MSM_UID}
            ${EndIf}
          ${EndIf}

          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
            "The Pre-Login Boot Service (MinecraftServerManager-BootDaemon) is currently running in the background as SYSTEM and cannot be stopped without Administrator privileges.$\r$\n$\r$\nPlease either:$\r$\n  1. Open Minecraft Server Manager -> Settings -> System & WoL Boot and uninstall/stop the Boot Service, OR$\r$\n  2. Cancel this setup and right-click msm-installer.exe -> Run as administrator.$\r$\n$\r$\nClick Retry once stopped, or Cancel to exit." \
            /SD IDCANCEL IDRETRY msm_ps_check_loop_${MSM_UID}
          Quit
        ${EndIf}

        ; If running silently (auto-updater /S), allow a brief pause for graceful shutdown first
        ${If} ${Silent}
          Sleep 1200
          nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\msm-preinstall.ps1" -Action check -FlagFile "$msmBootFlagFile"`
          Pop $msmCheckCode
          ${If} $msmCheckCode == 0
            Goto msm_check_done_${MSM_UID}
          ${EndIf}
          Goto msm_do_stop_${MSM_UID}
        ${EndIf}

        ; Interactive mode: check bit 4 (active Minecraft server(s) currently online)
        IntOp $msmBitTmp $msmCheckCode & 4
        ${If} $msmBitTmp == 4
          MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION \
            "Minecraft Server Manager is currently running with one or more Minecraft servers online.$\r$\n$\r$\nClick OK to gracefully save and stop your active Minecraft server(s) and close Minecraft Server Manager before continuing (this may take a few seconds).$\r$\n$\r$\nClick Cancel if you prefer to stop your servers manually first." \
            /SD IDCANCEL IDOK msm_do_stop_${MSM_UID}
          Quit
        ${Else}
          MessageBox MB_OKCANCEL|MB_ICONINFORMATION \
            "Minecraft Server Manager (or its background service) is currently running and must be closed before continuing.$\r$\n$\r$\nClick OK to close it automatically and continue, or Cancel to exit." \
            /SD IDOK IDOK msm_do_stop_${MSM_UID}
          Quit
        ${EndIf}

      msm_do_stop_${MSM_UID}:
        DetailPrint "Stopping Minecraft Server Manager safely..."
        nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\msm-preinstall.ps1" -Action stop -FlagFile "$msmBootFlagFile"`
        Pop $R8

        ${If} $R8 != 0
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
            "Could not automatically close all running Minecraft Server Manager processes (they may be running with elevated privileges or under another user session).$\r$\n$\r$\nPlease quit Minecraft Server Manager from the system tray (or end 'Minecraft Server Manager.exe' in Task Manager), then click Retry — or Cancel to exit." \
            /SD IDCANCEL IDRETRY msm_ps_check_loop_${MSM_UID}
          Quit
        ${EndIf}

      msm_check_done_${MSM_UID}:
        StrCpy $msmPreCheckDone "1"
    ${Else}
      ; Fallback if PowerShell is restricted by Group Policy: check strictly by exact executable name
      msm_fallback_loop_${MSM_UID}:
        nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
        Pop $R8
        ${If} $R8 == 0
          ${IfNot} ${Silent}
            MessageBox MB_OKCANCEL|MB_ICONINFORMATION \
              "Minecraft Server Manager is currently running and must be closed before continuing.$\r$\n$\r$\nClick OK to close it automatically, or Cancel to exit." \
              /SD IDOK IDOK msm_fallback_kill_${MSM_UID}
            Quit
          ${EndIf}
        msm_fallback_kill_${MSM_UID}:
          nsExec::Exec `"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"`
          Sleep 2000
          nsExec::Exec `"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"`
          Sleep 1000
          nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
          Pop $R8
          ${If} $R8 == 0
            MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
              "Unable to automatically close ${APP_EXECUTABLE_FILENAME}.$\r$\n$\r$\nPlease quit Minecraft Server Manager from the system tray or Task Manager, then click Retry — or Cancel to exit." \
              /SD IDCANCEL IDRETRY msm_fallback_loop_${MSM_UID}
            Quit
          ${EndIf}
        ${EndIf}
        StrCpy $msmPreCheckDone "1"
    ${EndIf}
  ${EndIf}
  !undef MSM_UID
!macroend

!macro customInit
  StrCpy $msmPreCheckDone "0"
  ; When the user selects "Install for all users", NSIS elevates into an inner UAC instance
  ; where electron-builder skips CHECK_APP_RUNNING — run our checker here with full Admin rights!
  !ifndef BUILD_UNINSTALLER
    ${If} ${UAC_IsInnerInstance}
      !insertmacro MSM_RUN_PREINSTALL_CHECK
    ${EndIf}
  !endif
!macroend

!macro customCheckAppRunning
  !insertmacro MSM_RUN_PREINSTALL_CHECK
!macroend

!macro customInstall
  ; If the Pre-Login Boot Service was stopped before installing, start it back up with the updated files
  ${If} $msmBootFlagFile != ""
  ${AndIf} ${FileExists} "$msmBootFlagFile"
    DetailPrint "Restarting Pre-Login Boot Service..."
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\msm-preinstall.ps1" -Action restart-boot -FlagFile "$msmBootFlagFile"`
    Pop $0
  ${EndIf}
!macroend

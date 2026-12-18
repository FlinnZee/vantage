; NSIS installer hooks, wired up through bundle > windows > nsis > installerHooks.

; Vantage 1.x left its backend running after the window closed, so a stray
; vantage-backend.exe can still be running from the install folder. Windows
; will not overwrite or delete a running executable, and the upgrade would stop
; with "Error opening file for writing". Stop any such copy before files are
; touched. Since 2.0 the backend dies with the app, so normally nothing is found.
;
; The hook runs just before the installer's own "Vantage is running" prompt, so
; if the app is open its backend stops a moment before the user is asked to
; close the app itself.
!macro VANTAGE_STOP_BACKEND
  ExecShellWait "" "$SYSDIR\taskkill.exe" "/F /IM vantage-backend.exe" SW_HIDE
!macroend

; The engine's own tor (engine\tor\tor.exe) stops with the engine, but one
; left behind by a crash would keep tor.exe locked in the same way. Only the
; copy in this install folder is stopped, matched by its full path: Tor
; Browser, and any other tor.exe, is left running. taskkill cannot match a
; path, so PowerShell asks Windows for each tor.exe's path. The path travels
; in an environment variable so no quoting in it can break the command.
!macro VANTAGE_STOP_TOR
  System::Call 'kernel32::SetEnvironmentVariable(t "VANTAGE_TOR_EXE", t "$INSTDIR\engine\tor\tor.exe") i'
  ExecShellWait "" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" "-NoProfile -NonInteractive -WindowStyle Hidden -Command $\"Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'tor.exe' -and $$_.ExecutablePath -eq $$env:VANTAGE_TOR_EXE } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $$_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }$\"" SW_HIDE
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro VANTAGE_STOP_BACKEND
  !insertmacro VANTAGE_STOP_TOR
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro VANTAGE_STOP_BACKEND
  !insertmacro VANTAGE_STOP_TOR
!macroend

; Until 2.0 the engine was a single file next to vantage.exe. It now lives,
; unpacked, in the engine folder, so the old copy left by an upgrade is unused.
!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\vantage-backend.exe"
!macroend

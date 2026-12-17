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

!macro NSIS_HOOK_PREINSTALL
  !insertmacro VANTAGE_STOP_BACKEND
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro VANTAGE_STOP_BACKEND
!macroend

; Until 2.0 the engine was a single file next to vantage.exe. It now lives,
; unpacked, in the engine folder, so the old copy left by an upgrade is unused.
!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\vantage-backend.exe"
!macroend

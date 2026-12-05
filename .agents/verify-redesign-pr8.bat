@echo off
REM verify-redesign-pr8.bat
REM Runs the typecheck suite AND the PR 8 wiring check to confirm the
REM Cmd/Ctrl+Shift+D density shortcut + localStorage hook landed.
REM Intended to be run from the repo root (G:\TrustCal) or from .agents\.
REM
REM PR 8 finalizes Phase 8 by adding a keyboard shortcut for density.
REM Density now lives in localStorage (not UserPreferences) so the
REM shortcut can flip it instantly without a server round-trip.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] PR 8 wiring (powershell check-pr8-wiring.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 8 — verifying Cmd/Ctrl+Shift+D shortcut ===
echo.

echo [1/3] client typecheck (npx tsc --noEmit)
call npx tsc --noEmit
if errorlevel 1 (
  echo.
  echo CLIENT TYPECHECK FAILED
  exit /b 1
)

echo.
echo [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
call npx tsc --noEmit -p tsconfig.server.json
if errorlevel 1 (
  echo.
  echo SERVER TYPECHECK FAILED
  exit /b 1
)

echo.
echo [3/3] PR 8 wiring check (powershell check-pr8-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr8-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 8 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 8 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\lib\useSidebarDensity.ts (NEW — localStorage hook)
echo   - client\src\components\sidebar\Sidebar.tsx (reads from hook)
echo   - client\src\components\layout\AppShell.tsx (Cmd/Ctrl+Shift+D)
echo.
echo Try it: press Cmd+Shift+D on macOS or Ctrl+Shift+D on Win/Linux.
echo The sidebar density will toggle AND a toast will announce it.
echo.
echo See .agents\REDESIGN-PR8.md for the full diff and review checklist.
endlocal
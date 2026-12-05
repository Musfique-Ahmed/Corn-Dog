@echo off
REM verify-redesign-pr5.bat
REM Runs the typecheck suite AND the PR 5 wiring check to confirm the
REM persisted sidebar_density work landed. Intended to be run from the
REM repo root (G:\TrustCal) or from .agents\.
REM
REM PR 5 closes the loop on PR 4's deferred density persistence: SQL
REM migration, shared type, server repo + route, SettingsPage UI,
REM Sidebar propagation. No third-party packages added.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] PR 5 wiring (powershell check-pr5-wiring.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 5 — verifying persisted sidebar density ===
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
echo [3/3] PR 5 wiring check (powershell check-pr5-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr5-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 5 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 5 verification PASSED ===
echo.
echo What this PR changed:
echo   - db\migrations\015_sidebar_density.sql (new)
echo   - shared\types.ts (SidebarDensity + UserPreferences field)
echo   - server\users\repository.ts (DEFAULT + map + validation)
echo   - server\routes\user.ts (400 mapping for invalid density)
echo   - client\src\pages\SettingsPage.tsx (Appearance row)
echo   - client\src\components\sidebar\Sidebar.tsx (propagates density)
echo.
echo See .agents\REDESIGN-PR5.md for the full diff and review checklist.
endlocal
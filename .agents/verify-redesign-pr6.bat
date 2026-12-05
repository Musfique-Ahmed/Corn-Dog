@echo off
REM verify-redesign-pr6.bat
REM Runs the typecheck suite AND the PR 6 wiring check to confirm the
REM density-aware chat list work landed. Intended to be run from the
REM repo root (G:\TrustCal) or from .agents\.
REM
REM PR 6 extends the persisted sidebar_density preference (PR 5) to the
REM recent-chats list inside the sidebar. No backend changes — density
REM is already persisted and read.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] PR 6 wiring (powershell check-pr6-wiring.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 6 — verifying density-aware chat list ===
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
echo [3/3] PR 6 wiring check (powershell check-pr6-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr6-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 6 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 6 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\components\layout\ChatListItem.tsx (density prop + class)
echo   - client\src\components\sidebar\Sidebar.tsx (passes density through)
echo   - client\src\styles\global.css (additive: .chat-list-item--compact)
echo.
echo See .agents\REDESIGN-PR6.md for the full diff and review checklist.
endlocal
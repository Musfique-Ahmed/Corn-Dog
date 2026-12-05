@echo off
REM verify-redesign-pr15.bat
REM PR 15 — bundle audit + lazy-load route-scoped chunks.
REM Runs typecheck + the lazy-load wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 15 — verifying lazy-load boundaries ===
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
echo [3/3] PR 15 wiring check (powershell check-pr15-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr15-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 15 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 15 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\App.tsx (AdminPage via React.lazy + Suspense)
echo   - client\src\pages\teacher\TeacherDashboard.tsx (LeaderboardTile via React.lazy)
echo.
echo See .agents\REDESIGN-PR15.md for the full diff and review checklist.
endlocal
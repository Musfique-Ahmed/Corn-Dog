@echo off
REM verify-redesign-pr10.bat
REM PR 10 — student home "Continue where you left off" panel.
REM Runs typecheck + wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 10 — verifying student home IA ===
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
echo [3/3] PR 10 wiring check (powershell check-pr10-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr10-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 10 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 10 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\pages\student\StudentHomePage.tsx (new Continue panel)
echo   - client\src\styles\global.css (.student-home-continue tile pair)
echo.
echo See .agents\REDESIGN-PR10.md for the full diff and review checklist.
endlocal
@echo off
REM verify-redesign-pr14.bat
REM PR 14 — --text-tertiary color contrast bump.
REM Runs typecheck + the CSS wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 14 — verifying --text-tertiary contrast ===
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
echo [3/3] PR 14 wiring check (powershell check-pr14-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr14-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 14 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 14 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\styles\global.css (--text-tertiary: #7C6754)
echo.
echo See .agents\REDESIGN-PR14.md for the full diff and review checklist.
endlocal
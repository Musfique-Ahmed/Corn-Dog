@echo off
REM verify-redesign-pr13.bat
REM PR 13 — prefers-reduced-motion global guard.
REM Runs typecheck + the CSS wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 13 — verifying prefers-reduced-motion guard ===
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
echo [3/3] PR 13 wiring check (powershell check-pr13-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr13-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 13 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 13 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\styles\global.css (prefers-reduced-motion block at EOF)
echo.
echo See .agents\REDESIGN-PR13.md for the full diff and review checklist.
endlocal
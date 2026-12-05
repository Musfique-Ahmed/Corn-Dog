@echo off
REM verify-redesign-pr11.bat
REM PR 11 — teacher page sub-nav (horizontal tab strip in the app shell).
REM Runs typecheck + wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 11 — verifying teacher sub-nav ===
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
echo [3/3] PR 11 wiring check (powershell check-pr11-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr11-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 11 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 11 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\components\layout\TeacherSubnav.tsx (new)
echo   - client\src\components\layout\AppShell.tsx (mounts the strip)
echo   - client\src\styles\global.css (.teacher-subnav* rules)
echo.
echo See .agents\REDESIGN-PR11.md for the full diff and review checklist.
endlocal
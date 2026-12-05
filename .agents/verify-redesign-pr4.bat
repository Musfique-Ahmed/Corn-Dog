@echo off
REM verify-redesign-pr4.bat
REM Runs the typecheck suite AND the PR 4 wiring check to confirm the
REM RouteTransition primitive + NavRow density prop landed in the right
REM places. Intended to be run from the repo root (G:\TrustCal) or from
REM .agents\.
REM
REM PR 4 adds the RouteTransition primitive, wires it into App.tsx, and
REM adds a density prop to NavRow. No backend contract changes — the
REM typecheck is a safety net.
REM
REM The four checks below must all pass:
REM   [1/4] client typecheck (npx tsc --noEmit)
REM   [2/4] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/4] PR 4 wiring (powershell check-pr4-wiring.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 4 — verifying RouteTransition + NavRow density ===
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
echo [3/3] PR 4 wiring check (powershell check-pr4-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr4-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 4 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 4 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\components\ui\RouteTransition.tsx (new primitive)
echo   - client\src\App.tsx (wraps renderRoute with RouteTransition)
echo   - client\src\components\ui\NavRow.tsx (density prop)
echo   - client\src\components\ui\index.ts (re-exports)
echo   - client\src\styles\global.css (additive: route-enter + .row--compact)
echo.
echo See .agents\REDESIGN-PR4.md for the full diff and review checklist.
endlocal
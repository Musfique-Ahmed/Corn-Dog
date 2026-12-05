@echo off
REM verify-redesign-pr7.bat
REM Runs the typecheck suite AND the PR 7 wiring check to confirm the
REM density-aware search input work landed. Intended to be run from
REM the repo root (G:\TrustCal) or from .agents\.
REM
REM PR 7 completes the sidebar's compact treatment by also shrinking
REM the search input + wrapper + margin. No backend changes — density
REM is already persisted by PR 5.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] PR 7 wiring (powershell check-pr7-wiring.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 7 — verifying density-aware sidebar search ===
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
echo [3/3] PR 7 wiring check (powershell check-pr7-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr7-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 7 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 7 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\components\sidebar\Sidebar.tsx (compact className on search)
echo   - client\src\styles\global.css (additive: .sidebar-search--compact)
echo.
echo See .agents\REDESIGN-PR7.md for the full diff and review checklist.
endlocal
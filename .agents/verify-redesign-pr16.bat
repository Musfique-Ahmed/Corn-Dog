@echo off
REM verify-redesign-pr16.bat
REM PR 16 — keyboard order audit for composer + intelligence panel.
REM Runs typecheck + the a11y wiring check.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 16 — verifying keyboard order + a11y ===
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
echo [3/3] PR 16 wiring check (powershell check-pr16-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr16-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 16 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 16 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\components\chat\Composer.tsx (textarea + send/stop aria-labels, disabled attach -> inert span)
echo   - client\src\components\intelligence\IntelligencePanel.tsx (aside aria-label, tabIndex=-1, chip remove labels)
echo.
echo See .agents\REDESIGN-PR16.md for the full diff and review checklist.
endlocal
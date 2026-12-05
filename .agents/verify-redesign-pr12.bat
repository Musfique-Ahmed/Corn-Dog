@echo off
REM verify-redesign-pr12.bat
REM PR 12 — destructive ConfirmDialogs must use tone="danger".
REM Runs typecheck + the destructive-keyword audit.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 12 — verifying ConfirmDialog tone audit ===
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
echo [3/3] PR 12 destructive-keyword audit (powershell check-pr12-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr12-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 12 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 12 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\pages\teacher\NotesPage.tsx (tone=danger)
echo   - client\src\pages\admin\AdminPage.tsx (tone=danger)
echo   - client\src\pages\teacher\AssignmentsPage.tsx (tone=danger)
echo   - client\src\pages\teacher\AnnouncementsPage.tsx (tone=danger)
echo   - .agents\check-pr12-wiring.ps1 (audit script)
echo.
echo See .agents\REDESIGN-PR12.md for the full diff and review checklist.
endlocal
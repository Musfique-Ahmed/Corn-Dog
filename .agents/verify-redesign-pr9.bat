@echo off
REM verify-redesign-pr9.bat
REM Runs the typecheck suite AND the PR 9 wiring check to confirm that
REM the four teacher list pages + admin page now have icon + (where
REM applicable) CTA in their EmptyState.
REM
REM PR 9 only adds chrome to existing empty states; no server changes.

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 9 — verifying list-page empty states ===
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
echo [3/3] PR 9 wiring check (powershell check-pr9-wiring.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr9-wiring.ps1"
if errorlevel 1 (
  echo.
  echo PR 9 WIRING CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 9 verification PASSED ===
echo.
echo What this PR changed:
echo   - client\src\pages\teacher\StudentsPage.tsx (icon)
echo   - client\src\pages\teacher\NotesPage.tsx (icon + CTA)
echo   - client\src\pages\teacher\AssignmentsPage.tsx (icon + CTA)
echo   - client\src\pages\teacher\AnnouncementsPage.tsx (icon + CTA)
echo   - client\src\pages\admin\AdminPage.tsx (icons on 2 empties)
echo.
echo See .agents\REDESIGN-PR9.md for the full diff and review checklist.
endlocal
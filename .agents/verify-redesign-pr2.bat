@echo off
REM verify-redesign-pr2.bat
REM Runs the typecheck suite AND the CSS-class presence check to confirm
REM PR 2's page migrations are sound. Intended to be run from the repo
REM root (G:\TrustCal) or from .agents\.
REM
REM PR 2 sweeps every remaining top-level page (SignIn / Settings / Profile /
REM StudentHome / TeacherDashboard / App loading + error screens) to use the
REM existing primitive library and tokenized CSS classes — no new third-party
REM packages and no backend contract changes.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] CSS classes (powershell check-css-classes.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 2 — verifying typechecks and CSS classes ===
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
echo [3/3] CSS class presence check (powershell check-css-classes.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-css-classes.ps1"
if errorlevel 1 (
  echo.
  echo CSS CLASS CHECK FAILED
  exit /b 1
)

echo.
echo === Redsign PR 2 verification PASSED ===
echo.
echo Files touched in this PR:
echo   client/src/App.tsx
echo   client/src/pages/SignInPage.tsx
echo   client/src/pages/SettingsPage.tsx
echo   client/src/pages/ProfilePage.tsx
echo   client/src/pages/student/StudentHomePage.tsx
echo   client/src/pages/teacher/TeacherDashboard.tsx
echo   client/src/styles/global.css  (additive only)
echo.
echo See .agents\REDESIGN-PR2.md for the full diff and review checklist.
endlocal

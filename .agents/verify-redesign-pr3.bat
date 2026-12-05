@echo off
REM verify-redesign-pr3.bat
REM Runs the typecheck suite AND the PR 3 CSS literal sweep to confirm
REM the focus / motion / responsive-width work landed. Intended to be run
REM from the repo root (G:\TrustCal) or from .agents\.
REM
REM PR 3 is additive-only on client/src/styles/global.css — no TS / TSX
REM changes — so the typecheck acts as a safety net to make sure the
REM CSS edits didn't cascade into anything.
REM
REM The three checks below must all pass:
REM   [1/3] client typecheck (npx tsc --noEmit)
REM   [2/3] server typecheck (npx tsc --noEmit -p tsconfig.server.json)
REM   [3/3] CSS checks (powershell check-pr3-css.ps1)

setlocal
cd /d "%~dp0\.."

echo.
echo === Redsign PR 3 — verifying focus, motion, responsive width ===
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
echo [3/3] PR 3 CSS checks (powershell check-pr3-css.ps1)
call powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-pr3-css.ps1"
if errorlevel 1 (
  echo.
  echo PR 3 CSS CHECKS FAILED
  exit /b 1
)

echo.
echo === Redsign PR 3 verification PASSED ===
echo.
echo What this PR changed (all in client\src\styles\global.css, additive only):
echo   - :focus-visible ring (line ~265) for every interactive surface.
echo   - :root --intelligence-width: clamp(280px, 22vw, 360px).
echo   - All transition / animation literals swept to motion tokens.
echo.
echo See .agents\REDESIGN-PR3.md for the full diff and review checklist.
endlocal
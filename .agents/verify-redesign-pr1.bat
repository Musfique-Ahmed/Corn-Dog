@echo off
REM TrustCal — verify the Phase 2.0 PR (primitives migration).
REM Runs client + server typecheck. Both must pass with zero errors.
setlocal
cd /d G:\TrustCal

echo === Client typecheck (tsconfig.json) ===
call npx tsc --noEmit
if errorlevel 1 goto :err

echo.
echo === Server typecheck (tsconfig.server.json) ===
call npx tsc --noEmit -p tsconfig.server.json
if errorlevel 1 goto :err

echo.
echo === Files touched by this PR ===
echo   NEW    client\src\components\ui\NavRow.tsx
echo   EDIT   client\src\components\ui\index.ts
echo   EDIT   client\src\components\sidebar\Sidebar.tsx
echo   EDIT   client\src\App.tsx
echo   EDIT   client\src\styles\global.css
echo.
echo If both typechecks pass, the PR is ready to review.
echo Run .qa\run.js or /qa-rerun for the visual regression net.
exit /b 0

:err
echo.
echo Typecheck failed. Open the lines reported and fix before committing.
exit /b 1

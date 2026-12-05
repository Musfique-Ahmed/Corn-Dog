@echo off
REM TrustCal — install the three skills recommended for a frontend redesign.
REM Run this from the repo root (G:\TrustCal) or anywhere — `-g -y` makes it global & non-interactive.
setlocal
echo Installing frontend-design (anthropics/skills)...
call npx skills add anthropics/skills@frontend-design -g -y
if errorlevel 1 goto :err

echo Installing redesign-existing-projects (leonxlnx/taste-skill)...
call npx skills add leonxlnx/taste-skill@redesign-existing-projects -g -y
if errorlevel 1 goto :err

echo Installing web-design-guidelines (vercel-labs/agent-skills)...
call npx skills add vercel-labs/agent-skills@web-design-guidelines -g -y
if errorlevel 1 goto :err

echo.
echo All three skills installed. You can now invoke them with /frontend-design,
echo /redesign-existing-projects, and /web-design-guidelines, or just talk normally
echo and the agent will pick the relevant one up.
goto :eof

:err
echo.
echo One of the installs failed. Re-run the line above to retry that one.
exit /b 1

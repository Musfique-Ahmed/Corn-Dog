# check-pr11-wiring.ps1
# Verifies PR 11's teacher sub-nav wiring: a TeacherSubnav component
# exists, AppShell renders it for teacher routes, and the CSS rules
# are in place.

$ErrorActionPreference = "Stop"
$fail = $false

$componentsRoot = Join-Path $PSScriptRoot "..\client\src\components\layout"
$appShell = Join-Path $componentsRoot "AppShell.tsx"
$css = Join-Path $PSScriptRoot "..\client\src\styles\global.css"

$componentFile = Join-Path $componentsRoot "TeacherSubnav.tsx"
$appShellContent = Get-Content $appShell -Raw
$cssContent = Get-Content $css -Raw

Write-Host "  [1/5] TeacherSubnav component exists with the section list" -ForegroundColor Cyan
if (Test-Path $componentFile) {
  Write-Host "    OK    TeacherSubnav.tsx present" -ForegroundColor Green
  $compContent = Get-Content $componentFile -Raw
  $componentChecks = @(
    @{ Name = "exports TeacherSubnav"; Pattern = "export function TeacherSubnav" },
    @{ Name = "declares aria-label";   Pattern = 'aria-label="Teacher sections"' },
    @{ Name = "lists dashboard tab";   Pattern = "Cohort Dashboard" },
    @{ Name = "lists students tab";    Pattern = '"Students"' },
    @{ Name = "lists assignments tab"; Pattern = '"Assignments"' },
    @{ Name = "lists announcements tab"; Pattern = '"Announcements"' },
    @{ Name = "lists notes tab";       Pattern = '"Notes"' },
    @{ Name = "uses aria-current";     Pattern = 'aria-current' }
  )
  foreach ($c in $componentChecks) {
    if ($compContent -match $c.Pattern) {
      Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
    } else {
      Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
      $fail = $true
    }
  }
} else {
  Write-Host "    MISS  TeacherSubnav.tsx missing" -ForegroundColor Red
  $fail = $true
}

Write-Host ""
Write-Host "  [2/5] AppShell imports + renders TeacherSubnav" -ForegroundColor Cyan
$appShellChecks = @(
  @{ Name = "imports TeacherSubnav";     Pattern = "import\s+\{[^}]*TeacherSubnav[^}]*\}\s+from" },
  @{ Name = "renders <TeacherSubnav";    Pattern = "<TeacherSubnav" }
)
foreach ($c in $appShellChecks) {
  if ($appShellContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [3/5] global.css has the .teacher-subnav rules" -ForegroundColor Cyan
$cssChecks = @(
  @{ Name = "strip container";       Pattern = "\.teacher-subnav\s*\{" },
  @{ Name = "list flex";             Pattern = "\.teacher-subnav__list" },
  @{ Name = "item base";             Pattern = "\.teacher-subnav__item" },
  @{ Name = "item active modifier";  Pattern = "\.teacher-subnav__item--active" },
  @{ Name = "mobile hide";           Pattern = "@media\s*\(\s*max-width:\s*759px\s*\)\s*\{[\s\S]{0,200}\.teacher-subnav" }
)
foreach ($c in $cssChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 11 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 11 wiring checks passed." -ForegroundColor Green
exit 0
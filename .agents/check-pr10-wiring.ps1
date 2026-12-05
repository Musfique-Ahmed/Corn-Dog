# check-pr10-wiring.ps1
# Verifies PR 10's "Continue where you left off" panel wiring.

$ErrorActionPreference = "Stop"
$fail = $false

$student = Join-Path $PSScriptRoot "..\client\src\pages\student\StudentHomePage.tsx"
$css = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$studentContent = Get-Content $student -Raw
$cssContent = Get-Content $css -Raw

Write-Host "  [1/4] StudentHomePage loads chats + practice stats" -ForegroundColor Cyan
$apiChecks = @(
  @{ Name = "loads chats";        Pattern = "api\.listChats\(\)" },
  @{ Name = "loads practiceStats"; Pattern = "api\.practiceStats\(\)" }
)
foreach ($c in $apiChecks) {
  if ($studentContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [2/4] Continue panel renders + computes lastChat/lastAttempt" -ForegroundColor Cyan
$panelChecks = @(
  @{ Name = "showContinue flag";       Pattern = "showContinue" },
  @{ Name = "computes lastChat";       Pattern = "lastChat" },
  @{ Name = "computes lastAttempt";    Pattern = "lastAttempt" },
  @{ Name = "section title";           Pattern = "Continue where you left off" }
)
foreach ($c in $panelChecks) {
  if ($studentContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [3/4] Continue tile cards are real buttons with navigation" -ForegroundColor Cyan
$navChecks = @(
  @{ Name = "chat tile navigates";   Pattern = "window\.location\.hash\s*=\s*[`']#/chat/" },
  @{ Name = "practice tile navigates"; Pattern = "window\.location\.hash\s*=\s*[`']#/practice[`']" }
)
foreach ($c in $navChecks) {
  if ($studentContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [4/4] global.css has the .student-home-continue rules" -ForegroundColor Cyan
$cssChecks = @(
  @{ Name = "grid container";    Pattern = "\.student-home-continue\s*\{" },
  @{ Name = "card button";       Pattern = "\.student-home-continue__card" },
  @{ Name = "kind eyebrow";      Pattern = "\.student-home-continue__kind" }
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
  Write-Host "PR 10 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 10 wiring checks passed." -ForegroundColor Green
exit 0
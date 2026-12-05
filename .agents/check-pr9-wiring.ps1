# check-pr9-wiring.ps1
# Verifies PR 9's empty-state upgrades. Each teacher/admin list page
# must now include an icon in its EmptyState, and the pages that have
# a create flow must include a primary CTA.

$ErrorActionPreference = "Stop"
$fail = $false

$root = Join-Path $PSScriptRoot "..\client\src\pages"

$pageChecks = @(
  @{
    File = "teacher\StudentsPage.tsx"
    NeedsIcon = $true
    NeedsCta  = $false
    TitleNeedles = @('No students yet')
  }
  @{
    File = "teacher\NotesPage.tsx"
    NeedsIcon = $true
    NeedsCta  = $true
    TitleNeedles = @('No notes yet')
    CtaLabel  = 'New note'
  }
  @{
    File = "teacher\AssignmentsPage.tsx"
    NeedsIcon = $true
    NeedsCta  = $true
    TitleNeedles = @('No assignments yet')
    CtaLabel  = 'New assignment'
  }
  @{
    File = "teacher\AnnouncementsPage.tsx"
    NeedsIcon = $true
    NeedsCta  = $true
    TitleNeedles = @('No announcements yet')
    CtaLabel  = 'New announcement'
  }
  @{
    File = "admin\AdminPage.tsx"
    NeedsIcon = $true
    NeedsCta  = $false
    TitleNeedles = @('No users yet', 'No cohorts yet')
  }
)

foreach ($p in $pageChecks) {
  $path = Join-Path $root $p.File
  $content = Get-Content $path -Raw
  $rel = $p.File

  # Verify each title needle is still in the file.
  foreach ($t in $p.TitleNeedles) {
    if ($content -match $t) {
      Write-Host ("    OK    {0} has '{1}'" -f $rel, $t) -ForegroundColor Green
    } else {
      Write-Host ("    MISS  {0} missing title '{1}'" -f $rel, $t) -ForegroundColor Red
      $fail = $true
    }
  }

  if ($p.NeedsIcon -and -not ($content -match 'EmptyState[\s\S]{0,200}icon=')) {
    Write-Host ("    MISS  {0} EmptyState has no icon prop" -f $rel) -ForegroundColor Red
    $fail = $true
  } elseif ($p.NeedsIcon) {
    Write-Host ("    OK    {0} EmptyState has icon" -f $rel) -ForegroundColor Green
  }

  if ($p.NeedsCta) {
    if ($content -match ([regex]::Escape($p.CtaLabel))) {
      Write-Host ("    OK    {0} has CTA '{1}'" -f $rel, $p.CtaLabel) -ForegroundColor Green
    } else {
      Write-Host ("    MISS  {0} missing CTA '{1}'" -f $rel, $p.CtaLabel) -ForegroundColor Red
      $fail = $true
    }
  }
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 9 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 9 wiring checks passed." -ForegroundColor Green
exit 0
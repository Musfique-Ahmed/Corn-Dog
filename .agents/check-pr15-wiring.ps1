# check-pr15-wiring.ps1
# Verifies PR 15's lazy-load boundaries for AdminPage and LeaderboardTile.

$ErrorActionPreference = "Stop"
$fail = $false

$app = Join-Path $PSScriptRoot "..\client\src\App.tsx"
$dashboard = Join-Path $PSScriptRoot "..\client\src\pages\teacher\TeacherDashboard.tsx"

$appContent = Get-Content $app -Raw
$dashContent = Get-Content $dashboard -Raw

Write-Host "  [1/4] App.tsx imports React.lazy + Suspense" -ForegroundColor Cyan
$importChecks = @(
  @{ Name = "imports lazy";   Pattern = "import\s+[^;]*\blazy\b[^;]*from\s+['\"]react['\"]" },
  @{ Name = "imports Suspense"; Pattern = "import\s+[^;]*Suspense[^;]*from\s+['\"]react['\"]" }
)
foreach ($c in $importChecks) {
  if ($appContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [2/4] AdminPage is lazy-loaded" -ForegroundColor Cyan
# Two acceptable patterns:
#   const AdminPage = lazy(() => import('...'))
#   const AdminPage = React.lazy(() => import('...'))
$adminLazy = "(\bconst\s+AdminPage\s*=\s*(\bReact\.)?lazy\(|= lazy\("
if ($appContent -match "const\s+AdminPage\s*=\s*lazy\(") {
  Write-Host "    OK    AdminPage is lazy" -ForegroundColor Green
} elseif ($appContent -match "const\s+AdminPage\s*=\s*React\.lazy\(") {
  Write-Host "    OK    AdminPage is lazy via React.lazy" -ForegroundColor Green
} else {
  Write-Host "    MISS  AdminPage is not wrapped in lazy()" -ForegroundColor Red
  $fail = $true
}

Write-Host ""
Write-Host "  [3/4] Suspense wraps the lazy route(s)" -ForegroundColor Cyan
if ($appContent -match "<Suspense[\s\S]*?</Suspense>") {
  Write-Host "    OK    Suspense boundary present in App.tsx" -ForegroundColor Green
} else {
  Write-Host "    MISS  no <Suspense> boundary in App.tsx" -ForegroundColor Red
  $fail = $true
}

Write-Host ""
Write-Host "  [4/4] LeaderboardTile lazy-loaded on the dashboard" -ForegroundColor Cyan
if ($dashContent -match "(\bReact\.)?lazy\(") {
  Write-Host "    OK    dashboard uses lazy()" -ForegroundColor Green
} else {
  Write-Host "    MISS  dashboard does not use lazy()" -ForegroundColor Red
  $fail = $true
}
if ($dashContent -match "LeaderboardTile") {
  Write-Host "    OK    LeaderboardTile is referenced" -ForegroundColor Green
} else {
  Write-Host "    MISS  LeaderboardTile is missing entirely" -ForegroundColor Red
  $fail = $true
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 15 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 15 wiring checks passed." -ForegroundColor Green
exit 0
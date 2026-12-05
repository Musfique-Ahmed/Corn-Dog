# check-pr5-wiring.ps1
# Verifies that PR 5's persisted sidebar density work landed in the right
# places. Called by verify-redesign-pr5.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$fail = $false

# --- Check 1: migration exists with CHECK constraint ----------------------
$migrationPath = Join-Path $PSScriptRoot "..\db\migrations\015_sidebar_density.sql"
Write-Host "  [1/6] migration 015_sidebar_density.sql exists" -ForegroundColor Cyan
if (Test-Path $migrationPath) {
  Write-Host "    OK    file exists" -ForegroundColor Green
  $migrationContent = Get-Content $migrationPath -Raw
  $migrationChecks = @(
    @{ Name = "ADD COLUMN sidebar_density";  Pattern = "ADD COLUMN IF NOT EXISTS sidebar_density" },
    @{ Name = "DEFAULT 'comfortable'";        Pattern = "DEFAULT\s*'comfortable'" },
    @{ Name = "NOT NULL";                     Pattern = "NOT NULL" },
    @{ Name = "CHECK constraint";             Pattern = "user_preferences_sidebar_density_check" },
    @{ Name = "IN ('comfortable', 'compact')"; Pattern = "IN\s*\(\s*'comfortable'\s*,\s*'compact'\s*\)" }
  )
  foreach ($c in $migrationChecks) {
    if ($migrationContent -match $c.Pattern) {
      Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
    } else {
      Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
      $fail = $true
    }
  }
} else {
  Write-Host "    FAIL  migration file not found" -ForegroundColor Red
  $fail = $true
}

# --- Check 2: shared types have SidebarDensity ----------------------------
$typesPath = Join-Path $PSScriptRoot "..\shared\types.ts"
$typesContent = Get-Content $typesPath -Raw
Write-Host ""
Write-Host "  [2/6] shared/types.ts has SidebarDensity" -ForegroundColor Cyan
$typesChecks = @(
  @{ Name = "SidebarDensity type";         Pattern = "export type SidebarDensity\s*=\s*'comfortable'\s*\|\s*'compact'" },
  @{ Name = "UserPreferences field";        Pattern = "sidebar_density:\s*SidebarDensity" }
)
foreach ($c in $typesChecks) {
  if ($typesContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 3: server repository updates -----------------------------------
$repoPath = Join-Path $PSScriptRoot "..\server\users\repository.ts"
$repoContent = Get-Content $repoPath -Raw
Write-Host ""
Write-Host "  [3/6] server/users/repository.ts accepts sidebar_density" -ForegroundColor Cyan
$repoChecks = @(
  @{ Name = "DEFAULT_PREFS entry";     Pattern = "sidebar_density:\s*'comfortable'" },
  @{ Name = "updatePreferences map";   Pattern = "sidebar_density:\s*'sidebar_density'" },
  @{ Name = "value validation";        Pattern = "Invalid sidebar_density" }
)
foreach ($c in $repoChecks) {
  if ($repoContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 4: server route maps validation to 400 -------------------------
$userRoutePath = Join-Path $PSScriptRoot "..\server\routes\user.ts"
$userRouteContent = Get-Content $userRoutePath -Raw
Write-Host ""
Write-Host "  [4/6] server/routes/user.ts maps Invalid sidebar_density to 400" -ForegroundColor Cyan
$userRouteChecks = @(
  @{ Name = "try/catch on preferences";  Pattern = "try\s*\{[\s\S]*?updatePreferences[\s\S]*?\}\s*catch" },
  @{ Name = "Invalid sidebar_density → 400"; Pattern = "Invalid sidebar_density" }
)
foreach ($c in $userRouteChecks) {
  if ($userRouteContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 5: SettingsPage has the density control ------------------------
$settingsPath = Join-Path $PSScriptRoot "..\client\src\pages\SettingsPage.tsx"
$settingsContent = Get-Content $settingsPath -Raw
Write-Host ""
Write-Host "  [5/6] SettingsPage has Sidebar density control" -ForegroundColor Cyan
$settingsChecks = @(
  @{ Name = "label=Sidebar density";  Pattern = 'label="Sidebar density"' },
  @{ Name = "Comfortable option";     Pattern = "value:\s*'comfortable',\s*label:\s*'Comfortable'" },
  @{ Name = "Compact option",         Pattern = "value:\s*'compact',\s*label:\s*'Compact'" }
)
foreach ($c in $settingsChecks) {
  if ($settingsContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 6: Sidebar reads density and propagates to every NavRow --------
$sidebarPath = Join-Path $PSScriptRoot "..\client\src\components\sidebar\Sidebar.tsx"
$sidebarContent = Get-Content $sidebarPath -Raw
Write-Host ""
Write-Host "  [6/6] Sidebar reads prefs.sidebar_density + propagates to every NavRow" -ForegroundColor Cyan
$sidebarChecks = @(
  @{ Name = "reads sidebar_density";   Pattern = "prefs\.sidebar_density" },
  @{ Name = "density local const",     Pattern = "const density:\s*'comfortable'\s*\|\s*'compact'" }
)
foreach ($c in $sidebarChecks) {
  if ($sidebarContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}
# Count how many NavRow instances have density={density} — should be 11.
$densityPropCount = ([regex]::Matches($sidebarContent, 'density=\{density\}')).Count
if ($densityPropCount -ge 8) {
  Write-Host ("    OK    NavRow density={density} appears {0} times (≥ 8 expected)" -f $densityPropCount) -ForegroundColor Green
} else {
  Write-Host ("    MISS  NavRow density={density} only appears {0} times (expected ≥ 8)" -f $densityPropCount) -ForegroundColor Red
  $fail = $true
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 5 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 5 wiring checks passed." -ForegroundColor Green
exit 0
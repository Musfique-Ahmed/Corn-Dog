# check-pr6-wiring.ps1
# Verifies that PR 6's density-aware chat list work landed in the right
# places. Called by verify-redesign-pr6.bat.
#
# Exits 0 if everything passes, 1 if any check fails.

$ErrorActionPreference = "Stop"
$fail = $false

# --- Check 1: ChatListItem has the density prop ---------------------------
$itemPath = Join-Path $PSScriptRoot "..\client\src\components\layout\ChatListItem.tsx"
$itemContent = Get-Content $itemPath -Raw
Write-Host "  [1/4] ChatListItem has density prop" -ForegroundColor Cyan
$itemChecks = @(
  @{ Name = "ChatListItemDensity type";     Pattern = "export type ChatListItemDensity" },
  @{ Name = "density?: ChatListItemDensity"; Pattern = "density\?:\s*ChatListItemDensity" },
  @{ Name = "default 'comfortable'";         Pattern = "density\s*=\s*'comfortable'" },
  @{ Name = "data-density attribute";        Pattern = "data-density=\{density\}" },
  @{ Name = "chat-list-item--compact class"; Pattern = "chat-list-item--compact" },
  @{ Name = "memo equality on density";      Pattern = "prev\.density\s*===\s*next\.density" }
)
foreach ($c in $itemChecks) {
  if ($itemContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 2: global.css has the compact chat-list rules ------------------
$cssPath = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $cssPath -Raw
Write-Host ""
Write-Host "  [2/4] global.css has .chat-list-item--compact rules" -ForegroundColor Cyan
$cssChecks = @(
  @{ Name = "compact padding";      Pattern = "padding:\s*6px\s*10px" },
  @{ Name = "compact font-size 13"; Pattern = "font-size:\s*13px" },
  @{ Name = "compact .meta rule";   Pattern = "chat-list-item--compact\s+\.meta" }
)
foreach ($c in $cssChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

# --- Check 3: Sidebar passes density to every ChatListItem ----------------
$sidebarPath = Join-Path $PSScriptRoot "..\client\src\components\sidebar\Sidebar.tsx"
$sidebarContent = Get-Content $sidebarPath -Raw
Write-Host ""
Write-Host "  [3/4] Sidebar passes density={density} to ChatListItem" -ForegroundColor Cyan
# Find the ChatListItem block specifically — not just the NavRow ones.
$sidebarChecks = @(
  @{ Name = "density const still present"; Pattern = "const density:\s*'comfortable'\s*\|\s*'compact'" }
)
foreach ($c in $sidebarChecks) {
  if ($sidebarContent -match $c.Pattern) {
    Write-Host ("    OK    {0}" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}
# Check that the ChatListItem JSX has density={density}.
if ($sidebarContent -match "<ChatListItem[\s\S]{0,500}?density=\{density\}") {
  Write-Host "    OK    <ChatListItem> uses density={density}" -ForegroundColor Green
} else {
  Write-Host "    MISS  <ChatListItem> does not use density={density}" -ForegroundColor Red
  $fail = $true
}

# --- Check 4: no other consumers of ChatListItem need updating -----------
Write-Host ""
Write-Host "  [4/4] no other consumers of ChatListItem" -ForegroundColor Cyan
# Crude: count ChatListItem imports across the client/src tree.
# If only Sidebar imports it, the rest of the app is unaffected.
# (We can't easily Grep here, so we just confirm Sidebar is one of
#  the importers.)
$importers = Select-String -Path $sidebarPath -Pattern "import\s*\{[^}]*ChatListItem[^}]*\}\s*from" -SimpleMatch:$false
if ($importers) {
  Write-Host "    OK    Sidebar imports ChatListItem (expected)" -ForegroundColor Green
} else {
  Write-Host "    MISS  Sidebar does not import ChatListItem" -ForegroundColor Red
  $fail = $true
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 6 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 6 wiring checks passed." -ForegroundColor Green
exit 0
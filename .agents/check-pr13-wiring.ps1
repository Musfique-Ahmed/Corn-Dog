# check-pr13-wiring.ps1
# Verifies PR 13's global prefers-reduced-motion backstop is present
# at the end of global.css with the right !important overrides.

$ErrorActionPreference = "Stop"
$fail = $false

$css = Join-Path $PSScriptRoot "..\client\src\styles\global.css"
$cssContent = Get-Content $css -Raw

Write-Host "  [1/3] global.css has the @media (prefers-reduced-motion: reduce) block" -ForegroundColor Cyan
if ($cssContent -match "@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{") {
  Write-Host "    OK    prefers-reduced-motion media query present" -ForegroundColor Green
} else {
  Write-Host "    MISS  prefers-reduced-motion media query missing" -ForegroundColor Red
  $fail = $true
}

Write-Host ""
Write-Host "  [2/3] block contains each required !important override" -ForegroundColor Cyan
$overrideChecks = @(
  @{ Name = "animation-duration";        Pattern = "animation-duration:\s*0\.01ms\s*!important" },
  @{ Name = "animation-iteration-count"; Pattern = "animation-iteration-count:\s*1\s*!important" },
  @{ Name = "transition-duration";       Pattern = "transition-duration:\s*0\.01ms\s*!important" },
  @{ Name = "scroll-behavior";           Pattern = "scroll-behavior:\s*auto\s*!important" }
)
foreach ($c in $overrideChecks) {
  if ($cssContent -match $c.Pattern) {
    Write-Host ("    OK    {0} !important override present" -f $c.Name) -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} !important override missing (pattern: {1})" -f $c.Name, $c.Pattern) -ForegroundColor Red
    $fail = $true
  }
}

Write-Host ""
Write-Host "  [3/3] the media block is the LAST top-level rule in global.css" -ForegroundColor Cyan
# Find the offset of the media query and confirm there's no top-level
# rule (a `}` followed by `\n` then non-whitespace) after it.
$mediaIdx = $cssContent.IndexOf("@media (prefers-reduced-motion: reduce)")
if ($mediaIdx -lt 0) {
  # Try matching with whatever whitespace the file uses.
  $mediaIdx = $cssContent.IndexOf("prefers-reduced-motion")
}
if ($mediaIdx -lt 0) {
  Write-Host "    MISS  cannot locate the media block at all" -ForegroundColor Red
  $fail = $true
} else {
  # The closing brace of the block is the last char we want at the end
  # of the file. Trim trailing whitespace and check.
  $tail = $cssContent.Substring($mediaIdx).TrimEnd()
  $closing = $tail.LastIndexOf("}")
  $rest = $tail.Substring($closing + 1).Trim()
  if ($rest -eq "") {
    Write-Host "    OK    media block is the last top-level rule" -ForegroundColor Green
  } else {
    Write-Host ("    MISS  {0} chars of CSS after the media block — it must be last" -f $rest.Length) -ForegroundColor Red
    $fail = $true
  }
}

if ($fail) {
  Write-Host ""
  Write-Host "PR 13 wiring checks FAILED." -ForegroundColor Red
  exit 1
}
Write-Host ""
Write-Host "All PR 13 wiring checks passed." -ForegroundColor Green
exit 0
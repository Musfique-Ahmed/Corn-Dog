# Redsign — Skills install (user-side)

> Phase 0 of the redesign plan. The plan recommends installing
> three skills (`frontend-design`, `redesign-existing-projects`,
> `web-design-guidelines`) so the redesign work is grounded in
> battle-tested design guidance rather than re-inventing it.

## Status

The install is a **user-side** step. The agent sandbox in this
project does not allow network egress, so the agent cannot run
`npx skills add` on the user's behalf. The user needs to run the
install themselves, from a normal terminal.

## How to install

From the repo root (or anywhere on Windows / macOS / Linux):

```bat
:: Windows
.agents\install-redesign-skills.bat
```

```bash
# macOS / Linux equivalent (the .bat above just calls these three)
npx skills add anthropics/skills@frontend-design -g -y
npx skills add leonxlnx/taste-skill@redesign-existing-projects -g -y
npx skills add vercel-labs/agent-skills@web-design-guidelines -g -y
```

The `-g -y` flags install globally (user-level) and skip the
confirmation prompt.

## What gets installed

| Skill | Source | Why |
|---|---|---|
| `frontend-design` | `anthropics/skills` | The frontend-design / design-language canon. Used as the primary guide for visual polish, hierarchy, and tone. |
| `redesign-existing-projects` | `leonxlnx/taste-skill` | The "augment, don't replace" methodology. Used to audit TrustCal's existing token system and decide which existing patterns to keep vs extend. |
| `web-design-guidelines` | `vercel-labs/agent-skills` | A broad set of web-design rules (motion, contrast, hierarchy, accessibility). Used as a cross-check during the Phase 5 a11y / contrast / keyboard pass. |

## What to do if any install fails

1. Check `command -v npx` (or `where npx` on Windows) returns a
   path.
2. Check `node --version` is ≥ 18 (the Skills CLI needs Node 18+).
3. Re-run just the failing line, e.g.:
   ```bash
   npx skills add anthropics/skills@frontend-design -g -y
   ```
4. If a skill name has been renamed upstream, search
   <https://skills.sh/> for the new name and update the install
   line accordingly.

## Sanity check

After the install, the agent should be able to invoke these
skills on demand:

```text
/frontend-design           # frontend polish canon
/redesign-existing-projects # augment-don't-replace methodology
/web-design-guidelines     # web design rules cross-check
```

And the redesign plan in `.agents/REDESIGN-PLAN.md` (line 7)
references this file — once the user-side install is done, the
plan is fully grounded.
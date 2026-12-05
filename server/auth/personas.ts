import { query } from '../db/pool';
import type { Persona } from '../../shared/types';

/**
 * Phase 6 — persona switcher.
 *
 * Lists every user in the DB so the dev-only SignInPage can render an
 * email picker. In a real auth world this endpoint would be admin-only
 * or replaced with an OIDC flow — see `Risks` in the plan.
 */
export async function listPersonas(): Promise<Persona[]> {
  const rows = await query<Persona>(
    `SELECT id, email, name, role FROM users ORDER BY role, name`
  );
  return rows;
}

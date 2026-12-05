/**
 * Sets a password on existing seeded personas.
 *
 * The seed creates persona accounts with no password (password_hash IS
 * NULL), which is the legacy shape the `users_password_consistent`
 * constraint allows. Those accounts can only be signed into through the
 * dev-persona routes, which are gated on TRUSTCAL_ENABLE_DEV_AUTH.
 *
 * This script gives a named account a real scrypt password so it can use
 * the ordinary login route. It uses the application's own `hashPassword`,
 * so the stored format is identical to what `POST /api/auth/sign-up`
 * writes — no second implementation of the wire format to drift.
 *
 * Usage:
 *   npx tsx scripts/set-persona-password.ts <email> <password>
 * or, after `npm run build`:
 *   node dist/server/scripts/set-persona-password.js <email> <password>
 */
import { hashPassword } from '../server/auth/password';
import { pool, pingDatabase } from '../server/db/pool';
import { log } from '../server/logger';

async function main(): Promise<void> {
  const [email, password] = process.argv.slice(2);

  if (!email || !password) {
    console.error('usage: set-persona-password <email> <password>');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('password must be at least 8 characters');
    process.exit(1);
  }

  if (!(await pingDatabase())) {
    console.error('database is unreachable');
    process.exit(1);
  }

  const { algo, salt, hash } = await hashPassword(password);

  // Only the three password columns are written. The role, the cohort
  // memberships and every other column are left exactly as they are —
  // this script grants a password, it does not grant a role.
  const updated = await pool.query(
    `UPDATE users
        SET password_hash = $1, password_salt = $2, password_algo = $3
      WHERE email = $4
      RETURNING id, email, role`,
    [hash, salt, algo, email.trim().toLowerCase()]
  );

  if (updated.rows.length === 0) {
    console.error(`no user with email ${email}`);
    process.exit(1);
  }

  const row = updated.rows[0] as { id: string; email: string; role: string };
  log.info('persona password set', { user_id: row.id, email: row.email, role: row.role });
  console.log(`password set for ${row.email} (role=${row.role})`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  })
  .finally(() => {
    void pool.end();
  });

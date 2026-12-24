import { query, withTransaction } from '../db/pool';
import { config } from '../config';
import type { User, UserPreferences, Theme, ResponseStyle, StudyLevel, Language, MedicalTerminology, GuidelineRegion } from '../../shared/types';
import { isGuidelineRegion } from '../../shared/types';
import { hashPassword, verifyPassword } from '../auth/password';

const DEFAULT_PREFS: Omit<UserPreferences, 'user_id'> = {
  theme: 'light',
  response_style: 'balanced',
  study_level: 'pre_clinical',
  language: 'english',
  medical_terminology: 'standard',
  show_sources: true,
  show_confidence: true,
  show_insights: true,
  strict_source_mode: false,
  audiobook_enabled: false,
  show_visualizations: false,
};

/**
 * Ensures a default user exists. For local-first single-user use, we always
 * upsert the same user identified by TRUSTCAL_DEFAULT_USER_EMAIL.
 */
export async function ensureDefaultUser(): Promise<User> {
  const email = config.trustcal.defaultUserEmail;
  const name = config.trustcal.defaultUserName;

  return withTransaction(async (client) => {
    const existing = await client.query<User>(
      `SELECT * FROM users WHERE email = $1`,
      [email]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    const inserted = await client.query<User>(
      `INSERT INTO users (email, name)
       VALUES ($1, $2)
       RETURNING *`,
      [email, name]
    );
    const user = inserted.rows[0];

    await client.query(
      `INSERT INTO user_preferences (user_id, theme, response_style, study_level, language, medical_terminology)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        user.id,
        DEFAULT_PREFS.theme,
        DEFAULT_PREFS.response_style,
        DEFAULT_PREFS.study_level,
        DEFAULT_PREFS.language,
        DEFAULT_PREFS.medical_terminology,
        // Note: audiobook_enabled + show_visualizations default to FALSE via
        // the schema DEFAULT (db/migrations/005_audiobook_preferences.sql);
        // we deliberately omit them from the INSERT so older migration
        // snapshots that pre-date column add still work.
      ]
    );

    return user;
  });
}

/**
 * Phase 6 — looks up a user by primary key. Returns null when the user
 * has been deleted out from under an active session cookie.
 */
export async function getUserById(id: string): Promise<User | null> {
  const rows = await query<User>(`SELECT * FROM users WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

/**
 * Phase 6 — looks up a user by email. The sign-in route uses this to
 * resolve `{email}` → `{user}` before signing the session cookie.
 */
export async function getUserByEmail(email: string): Promise<User | null> {
  const rows = await query<User>(`SELECT * FROM users WHERE email = $1`, [email]);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Phase 9 — real auth (email + password)
// ---------------------------------------------------------------------------

export interface PasswordRow {
  id: string;
  password_hash: string | null;
  password_salt: string | null;
  password_algo: string | null;
}

/**
 * Internal row lookup that includes the password columns. Routes that need
 * to verify credentials call this directly so we never leak the hash on
 * the public `getUserByEmail` path.
 */
export async function getPasswordRowByEmail(email: string): Promise<PasswordRow | null> {
  const rows = await query<PasswordRow>(
    `SELECT id, password_hash, password_salt, password_algo
       FROM users WHERE email = $1`,
    [email]
  );
  return rows[0] ?? null;
}

/**
 * Custom duplicate-key error so the route can map it to HTTP 409 cleanly
 * without parsing PG's "duplicate key" string.
 */
export class DuplicateEmailError extends Error {
  readonly email: string;
  constructor(email: string) {
    super(`email already registered: ${email}`);
    this.email = email;
    this.name = 'DuplicateEmailError';
  }
}

/**
 * Email format + length checks. Not a full RFC 5322 implementation — we
 * reject obvious junk and let the DB unique-constraint catch the rest.
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email);
}

export interface CreateUserWithPasswordInput {
  role?: 'student' | 'teacher' | 'admin';
  email: string;
  name: string;
  password: string;
}

/**
 * Phase 9 — creates a real password-backed user: a student, unless the
 * caller has established that they may be something else.
 * Returns the public `User` row (no password columns).
 *
 * Throws `DuplicateEmailError` on collision so the route layer can map
 * to HTTP 409 without leaking PG error shape.
 */
export async function createUserWithPassword(
  input: CreateUserWithPasswordInput
): Promise<User> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const name = String(input.name ?? '').trim();
  const password = String(input.password ?? '');
  if (!isValidEmail(email)) {
    throw new Error('invalid email format');
  }
  if (name.length === 0 || name.length > 120) {
    throw new Error('name must be 1-120 characters');
  }
  if (password.length < 8) {
    throw new Error('password must be at least 8 characters');
  }
  const { algo, salt, hash } = await hashPassword(password);

  return withTransaction(async (client) => {
    // Pre-check the email so we can throw a typed error (the DB unique
    // constraint is the source of truth, but a clear error is better DX).
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`,
      [email]
    );
    if (existing.rows.length > 0) {
      throw new DuplicateEmailError(email);
    }
    try {
      const inserted = await client.query<User>(
        `INSERT INTO users (email, name, password_hash, password_salt, password_algo, role)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [email, name, hash, salt, algo, input.role ?? 'student']
      );
      const user = inserted.rows[0];
      // Seed default preferences so the UI doesn't read from a missing row.
      // The other preference columns have DB DEFAULTs (see 001_init.sql +
      // 005_audiobook_preferences.sql) — we only set the ones without
       // defaults or that we want to pin.
      await client.query(
        `INSERT INTO user_preferences (user_id, theme, response_style, study_level, language, medical_terminology)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id) DO NOTHING`,
        [
          user.id,
          DEFAULT_PREFS.theme,
          DEFAULT_PREFS.response_style,
          DEFAULT_PREFS.study_level,
          DEFAULT_PREFS.language,
          DEFAULT_PREFS.medical_terminology,
        ]
      );
      return user;
    } catch (err) {
      // Race-condition fallback: if a concurrent request inserted the same
      // email between our pre-check and INSERT, surface the typed error.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('users_email_key') || msg.toLowerCase().includes('duplicate key')) {
        throw new DuplicateEmailError(email);
      }
      throw err;
    }
  });
}

/**
 * Phase 9 — verifies a (email, password) pair against the stored hash.
 * Returns the public `User` row on success, or `null` on any failure
 * (unknown email, wrong password, legacy passwordless persona).
 *
 * The route layer treats `null` as "invalid credentials" with HTTP 401.
 */
export async function verifyPasswordForUser(
  email: string,
  password: string
): Promise<User | null> {
  const row = await getPasswordRowByEmail(email);
  if (!row) return null;
  if (!row.password_hash || !row.password_salt) return null;
  if (!(await verifyPassword(password, row.password_hash, row.password_salt))) return null;
  const user = await getUserById(row.id);
  return user ?? null;
}

export async function getCurrentUser(): Promise<User> {
  return ensureDefaultUser();
}

/**
 * Resolves the user's permanent `practicing_area`, falling back to the
 * `TRUSTCAL_DEFAULT_USER_REGION` env (default 'bangladesh'). Server-side
 * callers (chat service) use this when the request didn't supply a
 * per-session override.
 */
export async function getPracticingArea(userId: string): Promise<GuidelineRegion | null> {
  const rows = await query<{ practicing_area: string | null }>(
    `SELECT practicing_area FROM users WHERE id = $1`,
    [userId]
  );
  const stored = rows[0]?.practicing_area ?? null;
  if (stored && isGuidelineRegion(stored)) return stored;
  // Default to Bangladesh so single-user installs still surface regional
  // guidance unless the user explicitly opts out (sets to global_who).
  const envDefault = (config.trustcal.defaultPracticingArea ?? 'bangladesh') as string;
  return isGuidelineRegion(envDefault) ? envDefault : 'bangladesh';
}

export async function getPreferences(userId: string): Promise<UserPreferences> {
  const rows = await query<UserPreferences>(
    `SELECT * FROM user_preferences WHERE user_id = $1`,
    [userId]
  );
  if (rows.length > 0) return rows[0];
  return { user_id: userId, ...DEFAULT_PREFS };
}

export async function updatePreferences(
  userId: string,
  patch: Partial<Omit<UserPreferences, 'user_id' | 'created_at' | 'updated_at'>>
): Promise<UserPreferences> {
  const fields: string[] = [];
  const values: unknown[] = [];

  const map: Record<string, string> = {
    theme: 'theme',
    response_style: 'response_style',
    study_level: 'study_level',
    language: 'language',
    medical_terminology: 'medical_terminology',
    show_sources: 'show_sources',
    show_confidence: 'show_confidence',
    show_insights: 'show_insights',
    strict_source_mode: 'strict_source_mode',
    audiobook_enabled: 'audiobook_enabled',
    show_visualizations: 'show_visualizations',
  };

  for (const [k, col] of Object.entries(map)) {
    const v = (patch as Record<string, unknown>)[k];
    if (v !== undefined) {
      fields.push(`${col} = $${fields.length + 1}`);
      values.push(v);
    }
  }
  if (fields.length === 0) return getPreferences(userId);

  values.push(userId);
  const rows = await query<UserPreferences>(
    `UPDATE user_preferences SET ${fields.join(', ')} WHERE user_id = $${values.length} RETURNING *`,
    values
  );
  return rows[0];
}

/**
 * The columns a profile update may write.
 *
 * This map is the whole point of the function: the write list is built
 * from the map's keys, never from the keys of the submitted object. A
 * caller who sends `role`, `email`, `id`, `password_hash`, `password_salt`,
 * or `password_algo` gets those keys ignored, because no entry names them.
 *
 * The account role is changed through the administrative console
 * (`PATCH /api/admin/users/:id/role`) and the email through the
 * authentication routes; neither is user-editable here.
 */
const PROFILE_FIELD_MAP: Record<string, string> = {
  name: 'name',
  avatar: 'avatar',
  university: 'university',
  academic_year: 'academic_year',
  study_level: 'study_level',
  subjects: 'subjects',
  learning_style: 'learning_style',
  practicing_area: 'practicing_area',
};

export async function updateProfile(
  userId: string,
  patch: Partial<Pick<User, 'name' | 'avatar' | 'university' | 'academic_year' | 'study_level' | 'subjects' | 'learning_style' | 'practicing_area'>>
): Promise<User> {
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [k, col] of Object.entries(PROFILE_FIELD_MAP)) {
    const v = (patch as Record<string, unknown>)[k];
    if (v === undefined) continue;
    // Validate practicing_area against the enum so arbitrary strings can never
    // land in the DB (the CHECK constraint would also reject them, but this
    // surfaces the error as a clean 400 instead of a 500).
    if (k === 'practicing_area' && v !== null && !isGuidelineRegion(v)) {
      throw new Error(`Invalid practicing_area: ${String(v)}`);
    }
    fields.push(`${col} = $${fields.length + 1}`);
    values.push(v);
  }
  if (fields.length === 0) {
    const r = await query<User>(`SELECT * FROM users WHERE id = $1`, [userId]);
    return r[0];
  }
  values.push(userId);
  const rows = await query<User>(
    `UPDATE users SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values
  );
  return rows[0];
}

export type { Theme, ResponseStyle, StudyLevel, Language, MedicalTerminology, GuidelineRegion };

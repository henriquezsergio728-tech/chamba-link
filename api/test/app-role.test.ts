import { config } from "dotenv";
import pg from "pg";
import { afterAll, expect, test } from "vitest";
import { APP_ROLE } from "./app-role.js";

config({ path: "../.env" });

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await pool.end();
});

// Runs fn as APP_ROLE inside a transaction that is always rolled back, so no check leaves rows or objects behind.
async function asApp<T>(fn: (db: pg.PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`SET LOCAL ROLE ${APP_ROLE}`);
    return await fn(db);
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
}

const rejects = (sql: string, message: RegExp) => expect(asApp((db) => db.query(sql))).rejects.toThrow(message);

test("the role can insert and read accounts", async () => {
  await asApp(async (db) => {
    const { rows } = await db.query("INSERT INTO accounts (role, display_name) VALUES ('client', 'role check') RETURNING id");
    const read = await db.query("SELECT display_name FROM accounts WHERE id = $1", [rows[0].id]);
    expect(read.rows).toEqual([{ display_name: "role check" }]);
  });
});

test("the role can append to audit_log", async () => {
  await asApp(async (db) => {
    const { rowCount } = await db.query("INSERT INTO audit_log (event) VALUES ('role.check')");
    expect(rowCount).toBe(1);
  });
});

test("the role cannot change or remove audit rows", async () => {
  await rejects("UPDATE audit_log SET event = 'tampered'", /permission denied for table audit_log/);
  await rejects("DELETE FROM audit_log", /permission denied for table audit_log/);
});

test("the role cannot disable the audit trigger or drop the table", async () => {
  await rejects("ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only", /must be owner of table audit_log/);
  await rejects("DROP TABLE audit_log", /must be owner of table audit_log/);
});

// A provider account with a profile, created as the role inside the rolled-back transaction.
async function providerProfile(db: pg.PoolClient) {
  const { rows } = await db.query("INSERT INTO accounts (role, display_name) VALUES ('provider', 'role check') RETURNING id");
  const id: string = rows[0].id;
  await db.query("INSERT INTO provider_profiles (account_id, headline, bio, department, municipality) VALUES ($1, 'h', '', 'la-paz', 'm')", [id]);
  return id;
}

// Runs one statement as the role after setup and returns its error message, or null if it succeeded.
async function attempt(setup: (db: pg.PoolClient) => Promise<string>, statement: (id: string) => [string, unknown[]]) {
  return asApp(async (db) => {
    const id = await setup(db);
    await db.query("SAVEPOINT s");
    try {
      await db.query(...statement(id));
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  });
}

test("the role can create a provider profile and update only the columns the API writes", async () => {
  expect(await attempt(providerProfile, (id) => ["UPDATE provider_profiles SET headline = 'x', whatsapp_e164 = '+50370001234', updated_at = now() WHERE account_id = $1", [id]])).toBeNull();
  for (const column of ["account_id = gen_random_uuid()", "role = 'client'", "created_at = now()"]) {
    expect(await attempt(providerProfile, (id) => [`UPDATE provider_profiles SET ${column} WHERE account_id = $1`, [id]])).toMatch(/permission denied for table provider_profiles/);
  }
  expect(await attempt(providerProfile, (id) => ["DELETE FROM provider_profiles WHERE account_id = $1", [id]])).toMatch(/permission denied for table provider_profiles/);
});

const withService = async (db: pg.PoolClient) => {
  const provider = await providerProfile(db);
  const { rows } = await db.query("INSERT INTO services (provider_id, title, description, category, duration_minutes) VALUES ($1, 't', '', 'other', 60) RETURNING id", [provider]);
  return rows[0].id as string;
};

test("the role can create services and update only their editable columns, and cannot delete them", async () => {
  expect(
    await attempt(withService, (id) => ["UPDATE services SET title = 'x', description = 'y', category = 'beauty', price_from_cents = 0, duration_minutes = 30, active = false WHERE id = $1", [id]]),
  ).toBeNull();
  for (const column of ["provider_id = gen_random_uuid()", "created_at = now()", "id = gen_random_uuid()"]) {
    expect(await attempt(withService, (id) => [`UPDATE services SET ${column} WHERE id = $1`, [id]])).toMatch(/permission denied for table services/);
  }
  expect(await attempt(withService, (id) => ["DELETE FROM services WHERE id = $1", [id]])).toMatch(/permission denied for table services/);
});

const withRule = async (db: pg.PoolClient) => {
  const provider = await providerProfile(db);
  await db.query("INSERT INTO availability_rules (provider_id, weekday, start_time, end_time) VALUES ($1, 1, '09:00', '12:00')", [provider]);
  return provider;
};

test("the role can insert, read and delete availability rules, and cannot update them", async () => {
  expect(await attempt(withRule, (id) => ["SELECT * FROM availability_rules WHERE provider_id = $1", [id]])).toBeNull();
  expect(await attempt(withRule, (id) => ["DELETE FROM availability_rules WHERE provider_id = $1", [id]])).toBeNull();
  expect(await attempt(withRule, (id) => ["UPDATE availability_rules SET end_time = '13:00' WHERE provider_id = $1", [id]])).toMatch(
    /permission denied for table availability_rules/,
  );
});

const withTimeOff = async (db: pg.PoolClient) => {
  const provider = await providerProfile(db);
  const { rows } = await db.query("INSERT INTO time_off (provider_id, during) VALUES ($1, '[2030-01-01 00:00+00,2030-01-02 00:00+00)') RETURNING id", [provider]);
  return rows[0].id as string;
};

test("the role can insert, read and delete time off, and cannot update it", async () => {
  expect(await attempt(withTimeOff, (id) => ["SELECT * FROM time_off WHERE id = $1", [id]])).toBeNull();
  expect(await attempt(withTimeOff, (id) => ["DELETE FROM time_off WHERE id = $1", [id]])).toBeNull();
  expect(await attempt(withTimeOff, (id) => ["UPDATE time_off SET during = '[2030-01-01 00:00+00,2030-01-03 00:00+00)' WHERE id = $1", [id]])).toMatch(
    /permission denied for table time_off/,
  );
});

const withBooking = async (db: pg.PoolClient) => {
  const service = await withService(db);
  const { rows } = await db.query(
    `INSERT INTO accounts (role, display_name) VALUES ('client', 'role check') RETURNING id`,
  );
  const booked = await db.query(
    `INSERT INTO bookings (provider_id, client_id, service_id, during, expires_at)
     SELECT provider_id, $2, id, '[2030-01-01 09:00+00,2030-01-01 10:00+00)', now() + interval '1 day' FROM services WHERE id = $1 RETURNING id`,
    [service, rows[0].id],
  );
  return booked.rows[0].id as string;
};

test("the role can insert and read bookings, and update only their status and updated_at", async () => {
  expect(await attempt(withBooking, (id) => ["SELECT * FROM bookings WHERE id = $1", [id]])).toBeNull();
  expect(await attempt(withBooking, (id) => ["UPDATE bookings SET status = 'confirmed', updated_at = now() WHERE id = $1", [id]])).toBeNull();
  expect(await attempt(withBooking, (id) => ["SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [id]])).toBeNull();
  for (const column of ["during = '[2030-01-02 09:00+00,2030-01-02 10:00+00)'", "expires_at = now()", "client_note = 'x'", "client_id = provider_id", "service_id = gen_random_uuid()"]) {
    expect(await attempt(withBooking, (id) => [`UPDATE bookings SET ${column} WHERE id = $1`, [id]])).toMatch(/permission denied for table bookings/);
  }
  expect(await attempt(withBooking, (id) => ["DELETE FROM bookings WHERE id = $1", [id]])).toMatch(/permission denied for table bookings/);
  await rejects("TRUNCATE bookings", /permission denied for table bookings/);
});

test.each(["provider_profiles", "services", "availability_rules", "time_off"])("the role cannot truncate or drop %s", async (table) => {
  await rejects(`TRUNCATE ${table}`, new RegExp(`permission denied for table ${table}`));
  await rejects(`DROP TABLE ${table}`, new RegExp(`must be owner of table ${table}`));
});

test("a table created later gives the role no privileges", async () => {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Created as the connecting user, before the role switch, inside the transaction that is rolled back.
    await db.query("CREATE TABLE public.role_check_future (id int)");
    await db.query(`SET LOCAL ROLE ${APP_ROLE}`);
    await expect(db.query("SELECT * FROM public.role_check_future")).rejects.toThrow(/permission denied for table role_check_future/);
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
});

test("the role cannot create tables, truncate, read migration history or create extensions", async () => {
  await rejects("CREATE TABLE public.role_check (id int)", /permission denied for schema public/);
  await rejects("TRUNCATE sessions", /permission denied for table sessions/);
  await rejects("SELECT * FROM drizzle.__drizzle_migrations", /permission denied for schema drizzle/);
  await rejects("CREATE EXTENSION pgcrypto", /permission denied to create extension "pgcrypto"/);
});

// The MFA tables, from migration 20261202214614_mfa-totp. Table-level and column-level grants are read from the
// catalogs, so a grant added or dropped later fails here.
async function grants(table: string) {
  const { rows: tableRows } = await pool.query(
    `SELECT a.privilege_type FROM pg_class c, aclexplode(c.relacl) a
     WHERE c.oid = $1::regclass AND a.grantee = $2::regrole ORDER BY 1`,
    [`public.${table}`, APP_ROLE],
  );
  const { rows: columnRows } = await pool.query(
    `SELECT att.attname || ':' || a.privilege_type AS grant FROM pg_attribute att, aclexplode(att.attacl) a
     WHERE att.attrelid = $1::regclass AND a.grantee = $2::regrole ORDER BY 1`,
    [`public.${table}`, APP_ROLE],
  );
  return { table: tableRows.map((r) => r.privilege_type as string), columns: columnRows.map((r) => r.grant as string) };
}

test.each([
  ["account_mfa", ["activated_at:UPDATE", "last_used_step:UPDATE", "status:UPDATE"]],
  ["account_recovery_codes", ["used_at:UPDATE"]],
  ["mfa_challenges", ["attempts:UPDATE"]],
])("the role has exactly SELECT, INSERT and DELETE on %s, and UPDATE only on the columns the API writes", async (table, columns) => {
  expect(await grants(table)).toEqual({ table: ["DELETE", "INSERT", "SELECT"], columns });
});

const withAccount = async (db: pg.PoolClient) => {
  const { rows } = await db.query("INSERT INTO accounts (role, display_name) VALUES ('client', 'role check') RETURNING id");
  return rows[0].id as string;
};

const withFactor = async (db: pg.PoolClient) => {
  const id = await withAccount(db);
  await db.query("INSERT INTO account_mfa (account_id, secret) VALUES ($1, 'JBSWY3DPEHPK3PXP')", [id]);
  return id;
};

test("the role can insert, read and delete account_mfa, and update only status, activated_at and last_used_step", async () => {
  expect(await attempt(withFactor, (id) => ["SELECT secret FROM account_mfa WHERE account_id = $1", [id]])).toBeNull();
  expect(
    await attempt(withFactor, (id) => [
      "UPDATE account_mfa SET status = 'active', activated_at = now(), last_used_step = 1 WHERE account_id = $1 AND (last_used_step IS NULL OR last_used_step < 1) RETURNING account_id",
      [id],
    ]),
  ).toBeNull();
  expect(await attempt(withFactor, (id) => ["DELETE FROM account_mfa WHERE account_id = $1", [id]])).toBeNull();
  for (const column of ["secret = 'AAAA'", "account_id = gen_random_uuid()", "created_at = now()"]) {
    expect(await attempt(withFactor, (id) => [`UPDATE account_mfa SET ${column} WHERE account_id = $1`, [id]])).toMatch(/permission denied for table account_mfa/);
  }
});

const withRecoveryCode = async (db: pg.PoolClient) => {
  const id = await withAccount(db);
  const { rows } = await db.query("INSERT INTO account_recovery_codes (account_id, code_hash) VALUES ($1, 'h') RETURNING id", [id]);
  return rows[0].id as string;
};

test("the role can insert, read and delete recovery codes, and update only used_at", async () => {
  expect(await attempt(withRecoveryCode, (id) => ["UPDATE account_recovery_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [id]])).toBeNull();
  expect(await attempt(withRecoveryCode, (id) => ["DELETE FROM account_recovery_codes WHERE id = $1", [id]])).toBeNull();
  for (const column of ["code_hash = 'x'", "account_id = gen_random_uuid()", "created_at = now()", "id = gen_random_uuid()"]) {
    expect(await attempt(withRecoveryCode, (id) => [`UPDATE account_recovery_codes SET ${column} WHERE id = $1`, [id]])).toMatch(
      /permission denied for table account_recovery_codes/,
    );
  }
});

const withChallenge = async (db: pg.PoolClient) => {
  const id = await withAccount(db);
  const { rows } = await db.query("INSERT INTO mfa_challenges (account_id, token_hash, expires_at) VALUES ($1, 't', now() + interval '5 minutes') RETURNING id", [id]);
  return rows[0].id as string;
};

test("the role can insert, read and delete MFA challenges, and update only attempts", async () => {
  expect(await attempt(withChallenge, (id) => ["UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = $1 AND attempts < 5 RETURNING account_id, attempts", [id]])).toBeNull();
  expect(await attempt(withChallenge, (id) => ["DELETE FROM mfa_challenges WHERE id = $1 RETURNING id", [id]])).toBeNull();
  for (const column of ["token_hash = 'x'", "expires_at = now() + interval '1 day'", "account_id = gen_random_uuid()", "created_at = now()", "id = gen_random_uuid()"]) {
    expect(await attempt(withChallenge, (id) => [`UPDATE mfa_challenges SET ${column} WHERE id = $1`, [id]])).toMatch(/permission denied for table mfa_challenges/);
  }
});

test.each(["account_mfa", "account_recovery_codes", "mfa_challenges"])("the role cannot truncate or drop %s", async (table) => {
  await rejects(`TRUNCATE ${table}`, new RegExp(`permission denied for table ${table}`));
  await rejects(`DROP TABLE ${table}`, new RegExp(`must be owner of table ${table}`));
});

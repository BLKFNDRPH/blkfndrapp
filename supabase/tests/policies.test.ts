// Abuse-case tests for the database layer: each one tries, as a browser
// session, a write or read that a migration was written to refuse, and checks
// that it is refused while the legitimate version of the same action still
// works. Threat IDs refer to threat-register-blkfndr.md (Gate 4, 4.1-abuse).
//
// Run with `npm run test:db`. Nothing here touches a real database.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { as, migrationFiles, replay, type Claims, type Outcome } from "./replay.ts";

const OWNER = "00000000-0000-4000-8000-000000000001";
const PLATFORM_ADMIN = "00000000-0000-4000-8000-000000000002";
const ALICE = "00000000-0000-4000-8000-000000000003";
const BOB = "00000000-0000-4000-8000-000000000004";
const INVITEE = "00000000-0000-4000-8000-000000000005";

const owner: Claims = { sub: OWNER, email: "owner@example.test" };
const platformAdmin: Claims = { sub: PLATFORM_ADMIN, email: "padmin@example.test" };
const alice: Claims = { sub: ALICE, email: "alice@example.test" };
const bob: Claims = { sub: BOB, email: "bob@example.test" };
const invitee: Claims = { sub: INVITEE, email: "invitee@example.test" };

const OPEN_REQUEST = "10000000-0000-4000-8000-000000000001";
const PLANNED_REQUEST = "10000000-0000-4000-8000-000000000002";

let db: PGlite;

/** Seeded as the migration owner, the way the service role would write them. */
const SEED = `
insert into public.platform_admins (email, role, note) values
  ('owner@example.test', 'owner', 'test owner'),
  ('padmin@example.test', 'platform_admin', 'test platform admin'),
  ('invitee@example.test', 'owner', 'invite, not yet confirmed');

insert into auth.users (id, email, email_confirmed_at) values
  ('${OWNER}', 'owner@example.test', now()),
  ('${PLATFORM_ADMIN}', 'padmin@example.test', now()),
  ('${ALICE}', 'alice@example.test', now()),
  ('${BOB}', 'bob@example.test', now()),
  ('${INVITEE}', 'invitee@example.test', null);

insert into public.kyc_requests
  (user_id, stellar_address, full_name, email, details_hash, document_path, document_type, consent_given)
values
  ('${BOB}', 'GBOBTESTADDRESS', 'Bob Example', 'bob@example.test', 'hash', '${BOB}/document-1.png', 'passport', true);

insert into public.feature_requests (id, title, submitted_by, status) values
  ('${OPEN_REQUEST}', 'An open request', '${ALICE}', 'open'),
  ('${PLANNED_REQUEST}', 'A planned request', '${ALICE}', 'planned');
`;

function assertRefused(o: Outcome, what: string) {
  assert.equal(o.ok, false, `${what} should be refused, but it ran`);
}

function assertNoRowChanged(o: Outcome, what: string) {
  if (o.ok) assert.equal(o.affected, 0, `${what} should change no row, but changed ${o.affected}`);
}

function assertRan(o: Outcome, what: string): Record<string, unknown>[] {
  assert.ok(o.ok, `${what} should succeed: ${o.ok ? "" : o.message}`);
  return o.rows;
}

before(async () => {
  db = await replay();
  await db.exec(SEED);
});

after(async () => {
  await db?.close();
});

describe("BF-M-09: a clean replay", () => {
  test("every migration applies, in version order, to an empty database", () => {
    // replay() in before() threw on the first failing file otherwise.
    assert.ok(db);
  });

  test("migration versions are unique", () => {
    const versions = migrationFiles().map((f) => f.slice(0, 14));
    assert.deepEqual(versions, [...new Set(versions)]);
  });
});

describe("BF-H-05: a user cannot link a wallet to their own profile", () => {
  test("self-update of stellar_public_key is refused", async () => {
    const o = await as(db, "authenticated", alice,
      `update public.profiles set stellar_public_key = 'GFORGEDADDRESS' where id = $1`, [ALICE]);
    assertRefused(o, "setting your own stellar_public_key");
  });

  test("self-update of wallet_status is refused", async () => {
    const o = await as(db, "authenticated", alice,
      `update public.profiles set wallet_status = 'connected' where id = $1`, [ALICE]);
    assertRefused(o, "setting your own wallet_status");
  });

  test("an admin cannot set another user's wallet either", async () => {
    const o = await as(db, "authenticated", owner,
      `update public.profiles set stellar_public_key = 'GFORGEDADDRESS' where id = $1`, [ALICE]);
    assertRefused(o, "an owner setting a user's stellar_public_key");
  });

  test("display fields stay editable", async () => {
    const o = await as(db, "authenticated", alice,
      `update public.profiles set display_name = 'Alice' where id = $1`, [ALICE]);
    assertRan(o, "renaming yourself");
    assert.equal(o.ok && o.affected, 1);
  });
});

describe("G4-R6: no browser table writes for anon", () => {
  test("anon holds no INSERT, UPDATE, DELETE or TRUNCATE on any public table", async () => {
    const { rows } = await db.query<{ table_name: string; privilege_type: string }>(`
      select table_name, privilege_type
        from information_schema.role_table_grants
       where grantee = 'anon' and table_schema = 'public'
         and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
      union
      select table_name, privilege_type
        from information_schema.column_privileges
       where grantee = 'anon' and table_schema = 'public'
         and privilege_type in ('INSERT', 'UPDATE')
       order by 1, 2`);
    assert.deepEqual(rows, []);
  });

  test("authenticated holds no TRUNCATE on any public table", async () => {
    const { rows } = await db.query(`
      select table_name from information_schema.role_table_grants
       where grantee = 'authenticated' and table_schema = 'public' and privilege_type = 'TRUNCATE'`);
    assert.deepEqual(rows, []);
  });

  test("anon cannot file a feature request", async () => {
    const o = await as(db, "anon", null,
      `insert into public.feature_requests (title, submitted_by) values ('spam', $1)`, [ALICE]);
    assertRefused(o, "an anonymous insert");
  });

  test("anon cannot delete projects", async () => {
    const o = await as(db, "anon", null, `delete from public.projects`);
    assertRefused(o, "an anonymous delete");
  });
});

describe("G4-M1: only an owner bans someone on the roster", () => {
  test("a platform_admin cannot ban an owner", async () => {
    const o = await as(db, "authenticated", platformAdmin,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [OWNER]);
    assertRefused(o, "a platform_admin banning an owner");
  });

  test("a platform_admin cannot ban themselves", async () => {
    const o = await as(db, "authenticated", platformAdmin,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [PLATFORM_ADMIN]);
    assertRefused(o, "a self-ban");
  });

  test("an owner cannot ban themselves", async () => {
    const o = await as(db, "authenticated", owner,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [OWNER]);
    assertRefused(o, "an owner's self-ban");
  });

  test("a ban cannot be re-pointed at an owner after it is written", async () => {
    await db.exec(`insert into public.platform_bans (user_id, reason) values ('${BOB}', 'seeded')`);
    try {
      const o = await as(db, "authenticated", platformAdmin,
        `update public.platform_bans set user_id = $1 where user_id = $2`, [OWNER, BOB]);
      assert.ok(!o.ok || o.affected === 0, "re-pointing a ban at an owner should be refused");
    } finally {
      await db.exec(`delete from public.platform_bans where user_id = '${BOB}'`);
    }
  });

  test("a platform_admin can ban an ordinary user, recorded as the banner", async () => {
    const o = await as(db, "authenticated", platformAdmin,
      `insert into public.platform_bans (user_id, banned_by, reason) values ($1, $2, 'spam')
       returning banned_by`, [ALICE, OWNER]);
    const rows = assertRan(o, "banning an ordinary user");
    assert.equal(rows[0].banned_by, PLATFORM_ADMIN, "banned_by is the caller, not what the client sent");
  });

  test("an owner can ban a platform_admin", async () => {
    const o = await as(db, "authenticated", owner,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [PLATFORM_ADMIN]);
    assertRan(o, "an owner banning a platform_admin");
  });

  test("anyone off the roster cannot ban at all", async () => {
    const o = await as(db, "authenticated", alice,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [BOB]);
    assertRefused(o, "an ordinary user banning someone");
  });
});

describe("G4-F1: an admin invite binds only to a confirmed email", () => {
  test("signing up with an invited address does not bind the invite", async () => {
    const { rows } = await db.query<{ user_id: string | null }>(
      `select user_id from public.platform_admins where email = 'invitee@example.test'`);
    assert.equal(rows[0].user_id, null);
  });

  test("the unconfirmed account holds no role", async () => {
    const o = await as(db, "authenticated", invitee,
      `select public.is_admin() as admin, public.is_owner() as owner, public.my_role() as role,
              public.has_admin_role('owner') as has_owner`);
    const [r] = assertRan(o, "reading your own role");
    assert.deepEqual(r, { admin: false, owner: false, role: null, has_owner: false });
  });

  test("the unconfirmed account cannot use an owner's power", async () => {
    const o = await as(db, "authenticated", invitee,
      `insert into public.platform_bans (user_id, reason) values ($1, 'x')`, [ALICE]);
    assertRefused(o, "an unconfirmed invitee banning a user");
  });

  test("confirming the email binds the invite and grants the role", async () => {
    await db.transaction(async (tx) => {
      await tx.exec(`update auth.users set email_confirmed_at = now() where id = '${INVITEE}'`);
      const bound = await tx.query<{ user_id: string | null }>(
        `select user_id from public.platform_admins where email = 'invitee@example.test'`);
      assert.equal(bound.rows[0].user_id, INVITEE);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(invitee)]);
      await tx.exec("set local role authenticated");
      const role = await tx.query<{ owner: boolean }>(`select public.is_owner() as owner`);
      assert.equal(role.rows[0].owner, true);
      await tx.rollback();
    });
  });
});

describe("G4-L2: only the owners' vote plans or declines a feature request", () => {
  for (const [who, claims] of [["a platform_admin", platformAdmin], ["the submitter", alice]] as const) {
    test(`${who} cannot set status`, async () => {
      const o = await as(db, "authenticated", claims,
        `update public.feature_requests set status = 'planned' where id = $1`, [OPEN_REQUEST]);
      assertNoRowChanged(o, `${who} planning a request`);
    });
  }

  test("an owner cannot set status directly either", async () => {
    const o = await as(db, "authenticated", owner,
      `update public.feature_requests set status = 'declined' where id = $1`, [OPEN_REQUEST]);
    assertRefused(o, "an owner declining a request without the vote");
  });

  test("an owner can write the response note", async () => {
    const o = await as(db, "authenticated", owner,
      `update public.feature_requests set response = 'thanks' where id = $1`, [OPEN_REQUEST]);
    assertRan(o, "an owner responding");
    assert.equal(o.ok && o.affected, 1);
  });

  test("an owner can mark a planned request shipped", async () => {
    const o = await as(db, "authenticated", owner,
      `update public.feature_requests set status = 'shipped' where id = $1`, [PLANNED_REQUEST]);
    assertRan(o, "shipping a planned request");
    assert.equal(o.ok && o.affected, 1);
  });
});

describe("BF-H-04: no browser read of other applicants' KYC checks", () => {
  test("an owner's session reads no KYC request", async () => {
    const o = await as(db, "authenticated", owner, `select id, status from public.kyc_requests`);
    if (o.ok) assert.deepEqual(o.rows, []);
  });

  test("an owner's session cannot approve a check", async () => {
    const o = await as(db, "authenticated", owner,
      `update public.kyc_requests set status = 'approved' where user_id = $1`, [BOB]);
    assertNoRowChanged(o, "an owner approving a check from the browser");
  });

  test("anon reads no KYC request", async () => {
    const o = await as(db, "anon", null, `select id from public.kyc_requests`);
    if (o.ok) assert.deepEqual(o.rows, []);
  });

  test("the applicant still sees their own check", async () => {
    const o = await as(db, "authenticated", bob, `select status from public.kyc_requests`);
    assert.deepEqual(assertRan(o, "reading your own check"), [{ status: "pending" }]);
  });
});

describe("2.2: the KYC pre-check's selfie and results stay server-side", () => {
  test("the applicant can file a selfie path on their own pending check", async () => {
    // The resubmit policy wants the check's wallet to be the linked one, so
    // link it first, all inside one transaction that is rolled back.
    await db.transaction(async (tx) => {
      await tx.query(`update public.profiles set stellar_public_key = 'GBOBTESTADDRESS' where id = $1`, [BOB]);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", ...bob })]);
      await tx.exec("set local role authenticated");
      const res = await tx.query(`update public.kyc_requests set selfie_path = $2 where user_id = $1`, [BOB, `${BOB}/selfie-1.jpg`]);
      assert.equal(res.affectedRows, 1);
      await tx.rollback();
    });
  });

  test("a first check is filed with its selfie, as submitOwnKyc inserts it", async () => {
    // The insert grant is per column (20261015141432). Without selfie_path in
    // it, every first submission was refused once the form sent a selfie.
    await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", ...alice })]);
      await tx.exec("set local role authenticated");
      const res = await tx.query(
        `insert into public.kyc_requests
           (user_id, stellar_address, full_name, email, document_type, document_path, selfie_path,
            id_number, date_of_birth, document_expires_on, residential_address, details_hash, consent_given, status)
         values ($1, null, 'Alice Example', 'alice@example.test', 'passport', $2, $3,
            'P1234567', '1990-01-01', '2031-01-01', '1 Example St', 'hash-a', true, 'pending')`,
        [ALICE, `${ALICE}/document-1.png`, `${ALICE}/selfie-1.jpg`]);
      assert.equal(res.affectedRows, 1);
      await tx.rollback();
    });
  });

  test("no browser role reads the selfie path, not even the applicant's own", async () => {
    assertRefused(await as(db, "authenticated", bob, `select selfie_path from public.kyc_requests`), "reading a selfie path");
  });

  test("no browser role reads or writes pre-check results", async () => {
    assertRefused(await as(db, "authenticated", bob, `select * from public.kyc_prechecks`), "an applicant reading pre-checks");
    assertRefused(await as(db, "anon", null, `select * from public.kyc_prechecks`), "anon reading pre-checks");
    assertRefused(
      await as(db, "authenticated", bob,
        `insert into public.kyc_prechecks (kyc_request_id, user_id, rules_version, recommendation, result)
         select id, user_id, 1, 'looks-fine', '{}'::jsonb from public.kyc_requests where user_id = $1`, [BOB]),
      "an applicant writing their own pre-check",
    );
  });

  test("a decision clears the selfie path, and only a selfie still pointed at is kept", async () => {
    await db.transaction(async (tx) => {
      await tx.exec(`
        insert into storage.buckets (id, name) values ('kyc-documents', 'kyc-documents') on conflict do nothing;
        insert into storage.objects (bucket_id, name) values
          ('kyc-documents', '${BOB}/document-1.png'),
          ('kyc-documents', '${BOB}/selfie-1.jpg'),
          ('kyc-documents', '${BOB}/selfie-0.jpg');
        update public.kyc_requests
          set document_path = '${BOB}/document-1.png', selfie_path = '${BOB}/selfie-1.jpg'
          where user_id = '${BOB}';
      `);
      const pending = await tx.query<{ paths: string[] }>(`select public.kyc_documents_to_delete($1) as paths`, [BOB]);
      assert.deepEqual(pending.rows[0].paths, [`${BOB}/selfie-0.jpg`]);

      await tx.exec(`update public.kyc_requests set status = 'rejected' where user_id = '${BOB}'`);
      const row = await tx.query<{ selfie_path: string | null; document_path: string | null }>(
        `select selfie_path, document_path from public.kyc_requests where user_id = $1`, [BOB]);
      assert.deepEqual(row.rows[0], { selfie_path: null, document_path: null });
      const decided = await tx.query<{ paths: string[] }>(`select public.kyc_documents_to_delete($1) as paths`, [BOB]);
      assert.equal(decided.rows[0].paths.length, 3);
      await tx.rollback();
    });
  });
});

describe("3.1: the KYC review log is server-only, append-only and outlives the check", () => {
  test("no browser role reads or writes the review log", async () => {
    assertRefused(await as(db, "authenticated", bob, `select * from public.kyc_review_log`), "an applicant reading the review log");
    assertRefused(await as(db, "anon", null, `select * from public.kyc_review_log`), "anon reading the review log");
    assertRefused(
      await as(db, "authenticated", bob,
        `insert into public.kyc_review_log (applicant_id, action, ai_agrees, note) values ($1, 'approved', true, '')`, [BOB]),
      "an applicant writing a review log entry",
    );
  });

  test("an entry that overrules the AI needs a note", async () => {
    await db.transaction(async (tx) => {
      const ok = await tx.query(
        `insert into public.kyc_review_log (applicant_id, action, ai_recommendation, ai_agrees, note)
         values ($1, 'approved', 'needs-attention', false, 'Checked the original; the glare hid the date.')`, [BOB]);
      assert.equal(ok.affectedRows, 1);
      await assert.rejects(
        tx.query(
          `insert into public.kyc_review_log (applicant_id, action, ai_recommendation, ai_agrees, note)
           values ($1, 'rejected', 'looks-fine', false, '   ')`, [BOB]),
        /kyc_review_log_note_when_overruled/,
      );
      await tx.rollback();
    });
  });

  test("deleting the check keeps the entry and unlinks it", async () => {
    await db.transaction(async (tx) => {
      await tx.query(
        `insert into public.kyc_review_log (kyc_request_id, applicant_id, action, ai_agrees)
         select id, user_id, 'rejected', null from public.kyc_requests where user_id = $1`, [BOB]);
      await tx.query(`delete from public.kyc_requests where user_id = $1`, [BOB]);
      const rows = await tx.query<{ kyc_request_id: string | null; action: string }>(
        `select kyc_request_id, action from public.kyc_review_log where applicant_id = $1`, [BOB]);
      assert.deepEqual(rows.rows, [{ kyc_request_id: null, action: "rejected" }]);
      await tx.rollback();
    });
  });
});

describe("Week 2 audit K-5: a check points only at the applicant's own uploads", () => {
  // As the applicant, straight through the API: the server action's own check
  // is not in the way here, so the table has to refuse these itself.
  const setPath = (column: "document_path" | "selfie_path", path: string) =>
    db.transaction(async (tx) => {
      await tx.query(`update public.profiles set stellar_public_key = 'GBOBTESTADDRESS' where id = $1`, [BOB]);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", ...bob })]);
      await tx.exec("set local role authenticated");
      try {
        const res = await tx.query(`update public.kyc_requests set ${column} = $2 where user_id = $1`, [BOB, path]);
        return { ok: true as const, affected: res.affectedRows };
      } catch (e) {
        return { ok: false as const, message: String(e) };
      } finally {
        await tx.rollback();
      }
    });

  test("their own upload names are accepted", async () => {
    assert.deepEqual(await setPath("document_path", `${BOB}/document-1766400000000.pdf`), { ok: true, affected: 1 });
    assert.deepEqual(await setPath("selfie_path", `${BOB}/selfie-1766400000000.webp`), { ok: true, affected: 1 });
  });

  for (const [what, column, path] of [
    ["another account's document", "document_path", `${ALICE}/document-1.png`],
    ["another account's selfie", "selfie_path", `${ALICE}/selfie-1.jpg`],
    ["a path that climbs out of their folder", "document_path", `${BOB}/../${ALICE}/document-1.png`],
    ["a selfie path that climbs out", "selfie_path", `${BOB}/selfie-/../../${ALICE}/selfie-1.jpg`],
    ["a document passed off as the selfie", "selfie_path", `${BOB}/document-1.png`],
    ["a PDF as the selfie", "selfie_path", `${BOB}/selfie-1.pdf`],
    ["a name the upload route never gives", "document_path", `${BOB}/id.png`],
  ] as const) {
    test(`${what} is refused`, async () => {
      const o = await setPath(column, path);
      assert.equal(o.ok, false, `${path} should be refused`);
      assert.match((o as { message: string }).message, /kyc_requests_(document|selfie)_path_own/);
    });
  }
});

describe("Week 2 audit K-9: no browser writes to the identity bucket", () => {
  test("an applicant cannot upload under their own folder past the upload route", async () => {
    const outcome = await db.transaction(async (tx) => {
      await tx.exec(`insert into storage.buckets (id, name) values ('kyc-documents', 'kyc-documents') on conflict do nothing`);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", ...bob })]);
      await tx.exec("set local role authenticated");
      try {
        await tx.query(`insert into storage.objects (bucket_id, name) values ('kyc-documents', $1)`, [`${BOB}/document-1.png`]);
        return "inserted";
      } catch (e) {
        return String(e);
      } finally {
        await tx.rollback();
      }
    });
    assert.match(outcome, /row-level security/);
  });
});

describe("Week 2 hardening: a decision and its log entry are one step, and the log is append-only", () => {
  const decide = (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }, over: Record<string, unknown> = {}) => {
    const a = {
      reviewer: ALICE, status: "rejected", from: ["pending"], seen: null as string | null,
      action: "rejected", recommendation: "needs-attention", agrees: true, note: "", ...over,
    };
    return tx.query(
      `select * from public.kyc_decide_logged(
         (select id from public.kyc_requests where user_id = $1), $2, 'Reviewer@Example.Test', $3, 'Blurry', $4, $5,
         $6, null, $7, '{document-unreadable}', $8, $9)`,
      [BOB, a.reviewer, a.status, a.from, a.seen, a.action, a.recommendation, a.agrees, a.note],
    );
  };
  const logCount = async (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) =>
    Number(((await tx.query(`select count(*)::int as n from public.kyc_review_log where applicant_id = $1`, [BOB])).rows[0] as { n: number }).n);

  test("a decision writes the status and the log entry together", async () => {
    await db.transaction(async (tx) => {
      const res = await decide(tx);
      assert.equal(res.rows.length, 1);
      assert.equal((res.rows[0] as { applicant: string }).applicant, BOB);
      const row = (await tx.query(`select status from public.kyc_requests where user_id = $1`, [BOB])).rows[0] as { status: string };
      assert.equal(row.status, "rejected");
      const log = (await tx.query(`select action, reviewer_email, ai_agrees, rejection_reason from public.kyc_review_log where applicant_id = $1`, [BOB])).rows;
      assert.deepEqual(log, [{ action: "rejected", reviewer_email: "reviewer@example.test", ai_agrees: true, rejection_reason: "Blurry" }]);
      await tx.rollback();
    });
  });

  test("a log entry that cannot be written undoes the decision", async () => {
    await db.transaction(async (tx) => {
      await tx.exec("savepoint before_decision");
      // Against the advice with no note: the log's own constraint refuses the entry.
      await assert.rejects(decide(tx, { status: "approved", action: "approved", agrees: false, note: " " }), /kyc_review_log_note_when_overruled/);
      await tx.exec("rollback to savepoint before_decision");
      const row = (await tx.query(`select status from public.kyc_requests where user_id = $1`, [BOB])).rows[0] as { status: string };
      assert.equal(row.status, "pending", "the check is still under review");
      assert.equal(await logCount(tx), 0);
      await tx.rollback();
    });
  });

  test("nothing is decided or logged for the reviewer's own check, a decided check, or a changed one", async () => {
    await db.transaction(async (tx) => {
      assert.equal((await decide(tx, { reviewer: BOB })).rows.length, 0, "own check");
      assert.equal((await decide(tx, { from: ["approved"] })).rows.length, 0, "not in a status this action acts on");
      assert.equal((await decide(tx, { seen: "2001-01-01T00:00:00Z" })).rows.length, 0, "changed since the reviewer read it");
      assert.equal(await logCount(tx), 0);
      const seen = ((await tx.query(`select updated_at::text as t from public.kyc_requests where user_id = $1`, [BOB])).rows[0] as { t: string }).t;
      assert.equal((await decide(tx, { seen })).rows.length, 1, "the version the reviewer read");
      await tx.rollback();
    });
  });

  test("no browser role can call it", async () => {
    const call = `select * from public.kyc_decide_logged(gen_random_uuid(), gen_random_uuid(), '', 'approved', '', '{pending}', null, 'approved', null, null, '{}', null, '')`;
    assertRefused(await as(db, "authenticated", bob, call), "an applicant deciding a check");
    assertRefused(await as(db, "anon", null, call), "anon deciding a check");
  });

  test("a log entry cannot be edited or deleted, only unlinked", async () => {
    await db.transaction(async (tx) => {
      await decide(tx);
      await tx.exec("savepoint s");
      await assert.rejects(tx.query(`update public.kyc_review_log set note = 'rewritten' where applicant_id = $1`, [BOB]), /append-only/);
      await tx.exec("rollback to savepoint s");
      await assert.rejects(tx.query(`update public.kyc_review_log set ai_agrees = null where applicant_id = $1`, [BOB]), /append-only/);
      await tx.exec("rollback to savepoint s");
      await assert.rejects(tx.query(`delete from public.kyc_review_log where applicant_id = $1`, [BOB]), /append-only/);
      await tx.exec("rollback to savepoint s");
      // Deleting the check unlinks the entry and keeps it.
      await tx.query(`delete from public.kyc_requests where user_id = $1`, [BOB]);
      const kept = (await tx.query(`select kyc_request_id, action from public.kyc_review_log where applicant_id = $1`, [BOB])).rows;
      assert.deepEqual(kept, [{ kyc_request_id: null, action: "rejected" }]);
      await tx.rollback();
    });
  });
});

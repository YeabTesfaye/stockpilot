/** Password hashing and the session lifecycle, as the restricted `app` role. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { adminPool } from './fixtures';
import { hashPassword, verifyPassword } from '../../server/auth/hash';
import { createSession, getSessionUser, revokeAllSessions, revokeSession } from '../../server/auth/session';

const admin = adminPool();
const tag = `iso-session-${randomBytes(4).toString('hex')}`;

before(async () => {
  await admin.query('INSERT INTO public.tenants (id, name) VALUES ($1, $1)', [tag]);
  for (const id of [`${tag}-1`, `${tag}-2`]) {
    await admin.query(
      `INSERT INTO public.users (id, name, email, password_hash, created_at, updated_at) VALUES ($1, $1, $1 || '@isolation.test', 'x', now(), now())`, [id]);
  }
  await admin.query(`INSERT INTO public.memberships (id, tenant_id, user_id, role, created_at) VALUES ($1, $1, $2, 'OWNER', now())`, [tag, `${tag}-1`]);
});
after(async () => {
  await admin.query('DELETE FROM public.tenants WHERE id = $1', [tag]);
  await admin.query('DELETE FROM public.users WHERE id = ANY($1)', [[`${tag}-1`, `${tag}-2`]]);
  await admin.end();
});

test('password hashes verify only the right password', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.match(hash, /^\$argon2id\$/);
  assert.equal(await verifyPassword(hash, 'correct horse battery staple'), true);
  assert.equal(await verifyPassword(hash, 'wrong password'), false);
  assert.equal(await verifyPassword('not-a-hash', 'x'), false);
});

test('a session resolves to its user and membership until it is revoked', async () => {
  const token = await createSession(`${tag}-1`);
  assert.ok(token.length >= 40);
  const session = await getSessionUser(token);
  assert.equal(session?.user.id, `${tag}-1`);
  assert.deepEqual(session?.roleBindings.map((b) => [b.tenantId, b.role]), [[tag, 'OWNER']]);
  assert.equal(await getSessionUser('bogus-token'), null);
  await revokeSession(token);
  assert.equal(await getSessionUser(token), null);
});

test('revoke-all ends every session of that user and nobody else\'s', async () => {
  const [one, two, other] = [await createSession(`${tag}-1`), await createSession(`${tag}-1`), await createSession(`${tag}-2`)];
  await revokeAllSessions(`${tag}-1`);
  assert.equal(await getSessionUser(one), null);
  assert.equal(await getSessionUser(two), null);
  assert.equal((await getSessionUser(other))?.user.id, `${tag}-2`);
});

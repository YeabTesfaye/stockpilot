import { createHash, randomBytes } from 'node:crypto';
import { db } from '../db';
import type { RoleBinding } from '../rabc/can';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/** Sessions are DB-backed (not a bare JWT) so revocation is instant. The DB
 * stores only the SHA-256 hash of the token. */
export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.orm.public.Session.create({
    tokenHash: sha256(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  });
  return token;
}

/**
 * The user's tenants and roles, oldest membership first. No tenant is set yet
 * at this point, so this goes through get_user_role_bindings(), the only
 * database function that may look across tenants.
 */
export async function loadMemberships(userId: string) {
  const plan = db.raw
    .sql`SELECT tenant_id, tenant_name, role FROM public.get_user_role_bindings(${userId})`
    .returnsRow({ tenant_id: 'pg/text@1', tenant_name: 'pg/text@1', role: 'pg/text@1' })
    .build();
  return db.query<{ tenant_id: string; tenant_name: string; role: string }>(plan);
}

/**
 * Wire-safe shape returned by getSessionUser (no hashes, no session id).
 *
 * `memberships[0]` is the active tenant. `roleBindings` holds the role in that
 * tenant only: a user who owns one company and is a viewer in another must not
 * carry the owner role across.
 */
export type SessionUser = {
  user: { id: string; name: string; email: string };
  memberships: Array<{
    id: string;
    role: string;
    tenant: { id: string; name: string };
  }>;
  roleBindings: readonly RoleBinding[];
};

export async function getSessionUser(token: string): Promise<SessionUser | null> {
  const session = await db.orm.public.Session.where((s) =>
    s.tokenHash.eq(sha256(token)),
  ).first();
  if (!session) return null;

  const now = Date.now();
  if (session.revokedAt !== null || new Date(session.expiresAt).getTime() <= now) {
    return null;
  }

  const user = await db.orm.public.User.first({ id: session.userId });
  if (!user) return null;

  // Read on every request, so a changed or removed role applies immediately.
  const memberships = (await loadMemberships(user.id)).map((m) => ({
    id: m.tenant_id,
    role: m.role,
    tenant: { id: m.tenant_id, name: m.tenant_name },
  }));
  const active = memberships[0];
  const roleBindings: RoleBinding[] = active
    ? [{ role: active.role as RoleBinding['role'], tenantId: active.id }]
    : [];

  return {
    user: { id: user.id, name: user.name, email: user.email },
    memberships,
    roleBindings,
  };
}

export async function revokeSession(token: string): Promise<void> {
  await db.orm.public.Session.where((s) => s.tokenHash.eq(sha256(token))).update(
    { revokedAt: new Date().toISOString() },
  );
}

export async function revokeAllSessions(userId: string): Promise<void> {
  await db.orm.public.Session.where((s) => s.userId.eq(userId))
    .where((s) => s.revokedAt.isNull())
    .updateAll({ revokedAt: new Date().toISOString() });
}

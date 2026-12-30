import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSessionUser } from '@/server/auth/session';
import { SESSION_COOKIE } from '@/server/auth/cookie';
import { can } from '@/server/rabc/can';
import { Action } from '@/server/rabc/permissions';
import { withTenant } from '@/server/tenancy/withTenant';
import { db } from '@/server/db';

/** Owner-only: list the members of the current tenant. Every other
 * role gets 403. */
export async function GET() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const session = await getSessionUser(token);
  if (!session) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  // RBAC gate: only OWNER may manage users.
  if (!can(session.roleBindings, Action.MANAGE_USERS)) {
    return NextResponse.json(
      { error: 'Forbidden: you do not have permission to manage users' },
      { status: 403 },
    );
  }

  // Row-level security limits memberships to the current tenant. Users are a
  // global table, so they are only looked up through those memberships.
  const users = await withTenant(session.roleBindings[0].tenantId, async () => {
    const memberships = await db.orm.public.Membership.select('userId', 'role').all();
    const members = [];
    for (const m of memberships) {
      const user = await db.orm.public.User.select('id', 'name', 'email').where((u) => u.id.eq(m.userId)).first();
      if (user) members.push({ ...user, role: m.role });
    }
    return members.sort((a, b) => a.name.localeCompare(b.name));
  });

  return NextResponse.json({ users });
}

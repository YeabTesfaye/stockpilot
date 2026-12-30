import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSessionUser } from '@/server/auth/session';
import { SESSION_COOKIE } from '@/server/auth/cookie';
import { can } from '@/server/rabc/can';
import { Action } from '@/server/rabc/permissions';
import { withTenant } from '@/server/tenancy/withTenant';
import { recordMovement } from '@/server/inventory/recordMovement';
import { adjustReservation } from '@/server/inventory/reserve';
import * as materials from '@/server/model/materials';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const session = await getSessionUser(token);
  if (!session) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  if (!can(session.roleBindings, Action.VIEW_MATERIALS)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { id } = await params;
  const tenantId = session.memberships[0]?.id;
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 });

  return withTenant(tenantId, async () => {
    const item = await materials.getMaterial(id);
    if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json(item);
  });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const session = await getSessionUser(token);
  if (!session) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  if (!can(session.roleBindings, Action.UPDATE_MATERIAL)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { id } = await params;
  const tenantId = session.memberships[0]?.id;
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  return withTenant(tenantId, async () => {
    try {
      // Stock counters never change by a plain update. A new on-hand value
      // becomes an ADJUSTMENT in the ledger, so the history stays complete.
      const current = await materials.getMaterial(id);
      if (!current) return NextResponse.json({ error: 'Material not found' }, { status: 404 });
      const { id: actorId, name: actorName } = session.user;
      if (body.currentStock !== undefined) {
        const quantity = Number(body.currentStock) - current.currentStock;
        if (!Number.isInteger(quantity)) throw new Error('currentStock must be a whole number');
        if (quantity !== 0) {
          await recordMovement({
            materialId: id, type: 'ADJUSTMENT', quantity, tenantId,
            reference: 'Edited on the material page', actorUserId: actorId, actorName,
          });
        }
      }
      if (body.reservedQty !== undefined && Number(body.reservedQty) !== current.reservedQty) {
        if (!Number.isInteger(Number(body.reservedQty))) throw new Error('reservedQty must be a whole number');
        await adjustReservation(id, Number(body.reservedQty), tenantId, actorId, actorName);
      }

      const updated = await materials.updateMaterial(id, {
        name: typeof body.name === 'string' ? body.name : undefined,
        sku: typeof body.sku === 'string' ? body.sku : undefined,
        description:
          body.description === undefined
            ? undefined
            : typeof body.description === 'string'
              ? body.description
              : null,
        unit: typeof body.unit === 'string' ? body.unit : undefined,
        minStock:
          body.minStock !== undefined
            ? Number(body.minStock)
            : undefined,
      });
      return NextResponse.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return NextResponse.json({ error: message }, { status: 400 });
    }
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const session = await getSessionUser(token);
  if (!session) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  if (!can(session.roleBindings, Action.DELETE_MATERIAL)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { id } = await params;
  const tenantId = session.memberships[0]?.id;
  if (!tenantId) return NextResponse.json({ error: 'No tenant' }, { status: 400 });

  return withTenant(tenantId, async () => {
    try {
      await materials.deleteMaterial(id);
      return new NextResponse(null, { status: 204 });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return NextResponse.json({ error: message }, { status: 404 });
    }
  });
}

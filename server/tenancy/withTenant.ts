import { client } from '../db';
import { tenantContext } from './context';

/** Carries an error response out of the transaction so that it rolls back. */
class RollbackWith {
  constructor(readonly value: unknown) {}
}

/**
 * Runs `fn` in one transaction that belongs to one tenant.
 *
 * The tenant id is set with `set_config(..., true)`, which lasts only until the
 * transaction ends. That makes it safe on pooled connections, including Neon's
 * transaction pooler: the next user of the connection never inherits it. While
 * `fn` runs, `db.orm` and `db.query` use this same transaction, so row-level
 * security sees the tenant for every query.
 *
 * The transaction rolls back when `fn` throws, and also when it returns an
 * error `Response` (status 400 or above), so a refused request never leaves
 * half of its writes behind.
 */
export async function withTenant<T>(tenantId: string, fn: () => Promise<T> | T): Promise<T> {
  if (!tenantId) throw new Error('withTenant needs a tenant id');

  const active = tenantContext.getStore();
  if (active) {
    if (active.tenantId !== tenantId) {
      throw new Error('withTenant cannot switch to another tenant inside a transaction');
    }
    return fn();
  }

  try {
    return await client.transaction(async (tx) => {
      const plan = client.raw
        .sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true) AS tenant`
        .returnsRow({ tenant: 'pg/text@1' })
        .build();
      const [row] = await tx.query(plan);
      if (row?.tenant !== tenantId) throw new Error('could not set the tenant for this transaction');

      const result = await tenantContext.run({ tenantId, tx }, async () => fn());
      if (result instanceof Response && result.status >= 400) throw new RollbackWith(result);
      return result;
    });
  } catch (err) {
    if (err instanceof RollbackWith) return err.value as T;
    throw err;
  }
}

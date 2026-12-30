import 'dotenv/config';
import postgres from '@prisma/orm-postgres/runtime';
import type { Contract } from '../prisma/schema.d';
import contractJson from '../prisma/schema.json' with { type: 'json' };
import { tenantContext } from './tenancy/context';

/**
 * The one connection pool of the app. It connects as the restricted `app` role.
 * Migrations check the schema, so the runtime does not need to read Prisma's
 * marker table (and `app` has no access to it).
 */
export const client = postgres<Contract>({
  contractJson,
  // `next build` runs without a database, so an empty value counts as not set.
  url: process.env['DATABASE_URL'] || undefined,
  verifyMarker: false,
});

type Client = typeof client;
type RowPlan<Row> = ReturnType<ReturnType<Client['raw']['sql']>['returnsRow']>['build'] extends () => infer P
  ? P & { readonly _row?: Row }
  : never;

/**
 * What the rest of the code queries through. Inside `withTenant` every query
 * goes to that tenant's transaction. Outside it, queries go to the pool with no
 * tenant set, and row-level security returns no tenant rows.
 */
export const db = {
  get orm(): Client['orm'] {
    return tenantContext.getStore()?.tx.orm ?? client.orm;
  },
  raw: client.raw,
  /** Runs a raw plan built with `db.raw.sql`...`.returnsRow({...}).build()`. */
  async query<Row>(plan: RowPlan<Row>): Promise<Row[]> {
    const tx = tenantContext.getStore()?.tx;
    const rows = tx ? await tx.query(plan) : await client.runtime().query(plan);
    return rows as Row[];
  },
};

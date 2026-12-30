import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

/** Ready means the database answers a query as the `app` role. */
export async function GET() {
  try {
    await db.query(db.raw.sql`SELECT 1 AS ok`.returnsRow({ ok: 'pg/int4@1' }).build());
    return NextResponse.json({ status: 'ready', timestamp: new Date().toISOString() });
  } catch (err) {
    logger.error('readiness check failed', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ status: 'not ready' }, { status: 503 });
  }
}

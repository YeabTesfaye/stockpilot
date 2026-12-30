import { tenantContext } from './context';

/** Returns the tenant id established by the nearest `withTenant`, or null. */
export function getCurrentTenant(): string | null {
  return tenantContext.getStore()?.tenantId ?? null;
}

/** Same, for code that must not run without a tenant transaction (row locks). */
export function requireTenant(): string {
  const tenantId = getCurrentTenant();
  if (!tenantId) throw new Error('This operation must run inside withTenant()');
  return tenantId;
}

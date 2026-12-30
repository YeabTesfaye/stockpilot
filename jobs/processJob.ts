import { withTenant } from '../server/tenancy/withTenant';
import { loadMemberships } from '../server/auth/session';
import { processForecastRefresh } from './processors/forecastRefresh';
import { processNotify } from './processors/notify';
import { processPurchaseRecommendation } from './processors/purchaseRecommendation';
import { processReorderPointRefresh } from './processors/reorderPointRefresh';
import type { JobPayloads } from './queues';

/**
 * Runs one job inside its tenant's transaction. The worker connects as the same
 * restricted `app` role as the web app, so row-level security applies here too.
 */
export async function processJob(type: string, payload: unknown): Promise<unknown> {
  switch (type) {
    case 'rules_evaluation': {
      const { tenantId, userId, userName } = payload as JobPayloads['rules_evaluation'];
      // The user may have been removed since the job was queued.
      const tenants = await loadMemberships(userId);
      if (!tenants.some((t) => t.tenant_id === tenantId)) throw new Error('user does not belong to this tenant');
      return withTenant(tenantId, () => processNotify(tenantId, userId, userName));
    }
    case 'purchase_recommendation': {
      const { tenantId } = payload as JobPayloads['purchase_recommendation'];
      return withTenant(tenantId, () => processPurchaseRecommendation(tenantId));
    }
    case 'reorder_point_refresh': {
      const { tenantId } = payload as JobPayloads['reorder_point_refresh'];
      return withTenant(tenantId, () => processReorderPointRefresh(tenantId));
    }
    case 'forecast_refresh': {
      const { tenantId, materialIds } = payload as JobPayloads['forecast_refresh'];
      return withTenant(tenantId, () => processForecastRefresh(materialIds));
    }
    default:
      throw new Error(`unknown job type: ${type}`);
  }
}

import { notFound, redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { PageHeader } from '@/components/ui/page-header';
import { getSessionUser } from '@/server/auth/session';
import { SESSION_COOKIE } from '@/server/auth/cookie';
import { can } from '@/server/rabc/can';
import { Action } from '@/server/rabc/permissions';
import { withTenant } from '@/server/tenancy/withTenant';
import { getProduct } from '@/server/model/products';
import { computeMaxBuildable } from '@/server/model/max-buildable';
import { MaxBuildableTable } from './max-buildable-table';
import Link from 'next/link';

export default async function MaxBuildablePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) redirect('/login');
  const user = await getSessionUser(token);
  if (!user || !can(user.roleBindings, Action.VIEW_PRODUCTS)) {
    notFound();
  }

  const tenantId = user.memberships[0]?.id;
  if (!tenantId) notFound();

  const data = await withTenant(tenantId, async () => {
    const product = await getProduct(id);
    return product && computeMaxBuildable(id, product.name);
  });
  if (!data) {
    notFound();
  }

  const { productName, maxBuildable, rows } = data;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader
        title="Max buildable units"
        description={`How many ${productName} we can build right now given current stock`}
        actions={
          <Link
            href="/products"
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground"
          >
            ← Back to products
          </Link>
        }
      />

      {!Number.isFinite(maxBuildable) ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-muted bg-muted/30 py-12">
          <p className="text-lg text-muted-foreground">No bill of materials set.</p>
          <p className="text-sm text-muted-foreground">
            Add BOM lines to see a max-buildable number.
          </p>
          <a
            href={`/products/${id}/bom`}
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            Edit BOM
          </a>
        </div>
      ) : (
        <>
          <div className="flex flex-col items-start gap-2 rounded-lg border border-muted bg-muted/40 px-6 py-5">
            <p className="text-sm text-muted-foreground">
              Max units of <strong>{productName}</strong> we can manufacture now
            </p>
            <p className="text-5xl font-bold tracking-tight tabular-nums">
              {maxBuildable.toLocaleString('en-US')}
            </p>
            <p className="text-sm text-muted-foreground">
              Limited by {rows.filter((r) => r.isConstraint).map((r) => r.materialName).join(', ')}
            </p>
          </div>

          <MaxBuildableTable rows={rows} />
        </>
      )}
    </div>
  );
}

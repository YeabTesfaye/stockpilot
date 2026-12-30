'use client';

import { DataTable, type Column } from '@/components/ui/data-table';
import { StatusBadge } from '@/components/ui/status-badge';
import type { MaxBuildableRow } from '@/server/mrp/maxBuildable';

const columns: Column<MaxBuildableRow>[] = [
  {
    accessor: 'materialName',
    header: 'Material',
    className: 'font-medium',
    cell: (row: MaxBuildableRow) => (
      <span className="font-medium">{row.materialName}</span>
    ),
  },
  {
    accessor: 'materialSku',
    header: 'SKU',
    className: 'font-mono text-muted-foreground',
    cell: (row: MaxBuildableRow) => (
      <span className="font-mono text-muted-foreground">{row.materialSku}</span>
    ),
  },
  {
    accessor: 'quantityPerUnit',
    header: 'Qty / unit',
    className: 'text-right',
    cell: (row: MaxBuildableRow) => (
      <span className="tabular-nums">
        {row.quantityPerUnit}
        <span className="text-muted-foreground ml-1">{row.unit}</span>
      </span>
    ),
  },
  {
    accessor: 'availableStock',
    header: 'Available stock',
    className: 'text-right tabular-nums',
    cell: (row: MaxBuildableRow) => (
      <span className="text-right tabular-nums">{row.availableStock}</span>
    ),
  },
  {
    accessor: 'buildableFromMaterial',
    header: 'Buildable',
    className: 'text-right tabular-nums font-medium',
    cell: (row: MaxBuildableRow) => {
      const isConstraint = row.isConstraint;
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-sm font-semibold ${isConstraint ? 'bg-amber-500/10 text-amber-foreground' : 'text-foreground'}`}
        >
          {isConstraint && (
            <span className="inline-flex h-1.5 w-1.5 rounded-full bg-amber-500" />
          )}
          {row.buildableFromMaterial.toLocaleString('en-US')}
        </span>
      );
    },
  },
];

/** Client component, because the table takes render functions as props. */
export function MaxBuildableTable({ rows }: { rows: MaxBuildableRow[] }) {
  return (
    <DataTable
      data={rows}
      columns={columns}
      keyField="materialId"
      renderRowActions={(row) =>
        row.isConstraint ? <StatusBadge variant="warning" className="ml-3 whitespace-nowrap">Binding constraint</StatusBadge> : null
      }
    />
  );
}

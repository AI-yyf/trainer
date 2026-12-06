import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import { useMemo } from "react";

type StructuredTableProps = {
  columns: string[];
  rows: string[][];
  rowCount?: number;
  columnCount?: number;
  truncated?: boolean;
  emptyLabel?: string;
  rowLabel?: string;
  columnLabel?: string;
  truncatedLabel?: string;
  /** Names a column the model left blank, as "Column 1" would in English. */
  columnFallbackLabel?: string;
  /** The accessible name of the table itself: without one it reads as "table". */
  tableLabel?: string;
};

function buildColumnDefinitions(
  columns: string[],
  columnFallbackLabel: string,
): ColumnDef<string[]>[] {
  const effectiveColumns = columns.length > 0 ? columns : [columnFallbackLabel];
  return effectiveColumns.map((column, index) => ({
    id: `column-${index}`,
    header: column || `${columnFallbackLabel} ${index + 1}`,
    accessorFn: (row) => row[index] ?? "",
    cell: (info) => info.getValue<string>() || " ",
  }));
}

export function StructuredTable({
  columns,
  rows,
  rowCount,
  columnCount,
  truncated,
  emptyLabel = "No rows available.",
  rowLabel = "rows",
  columnLabel = "columns",
  truncatedLabel = "Quick preview only",
  columnFallbackLabel = "Column",
  tableLabel,
}: StructuredTableProps) {
  const columnDefs = useMemo(
    () => buildColumnDefinitions(columns, columnFallbackLabel),
    [columns, columnFallbackLabel],
  );
  const table = useReactTable({
    data: rows,
    columns: columnDefs,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="structured-table">
      <div className="structured-preview__meta">
        {typeof rowCount === "number" ? <span>{`${rowCount} ${rowLabel}`}</span> : null}
        {typeof columnCount === "number" ? <span>{`${columnCount} ${columnLabel}`}</span> : null}
        {truncated ? <span>{truncatedLabel}</span> : null}
      </div>
      <div className="message-table-wrap">
        <table aria-label={tableLabel}>
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id}>
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length > 0 ? (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={Math.max(1, columns.length)}>{emptyLabel}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

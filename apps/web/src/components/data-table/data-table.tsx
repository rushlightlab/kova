import { Fragment, type ReactNode } from "react";
import { useTable, type RowData } from "@tanstack/react-table";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataTableFacetedFilter } from "./data-table-faceted-filter";
import { DataTablePagination } from "./data-table-pagination";
import {
  DATA_TABLE_FEATURES,
  type DataTableColumnDef,
  type DataTableFeatures,
  type FacetedFilterConfig,
} from "./types";
import type { ServerTableState } from "./use-server-table";

export function DataTable<TData extends RowData>({
  columns,
  data,
  totalRows,
  pageCount,
  serverState,
  loading = false,
  fetching = false,
  searchPlaceholder = "Search...",
  facetedFilters = [],
  toolbarExtra,
  emptyState,
  getRowId,
  expandedRowId,
  renderExpandedRow,
}: {
  columns: DataTableColumnDef<TData>[];
  data: TData[];
  totalRows: number;
  pageCount: number;
  serverState: ServerTableState;
  loading?: boolean;
  fetching?: boolean;
  searchPlaceholder?: string;
  facetedFilters?: FacetedFilterConfig[];
  toolbarExtra?: ReactNode;
  emptyState?: ReactNode;
  getRowId?: (row: TData, index: number) => string;
  expandedRowId?: string | null;
  renderExpandedRow?: (row: TData) => ReactNode;
}) {
  const table = useTable<DataTableFeatures, TData>({
    features: DATA_TABLE_FEATURES,
    data,
    columns,
    rowCount: totalRows,
    pageCount: Math.max(1, pageCount),
    manualPagination: true,
    manualSorting: true,
    getRowId,
    state: {
      pagination: serverState.pagination,
      sorting: serverState.sorting,
      columnVisibility: serverState.columnVisibility,
    },
    onPaginationChange: serverState.onPaginationChange,
    onSortingChange: serverState.onSortingChange,
    onColumnVisibilityChange: serverState.onColumnVisibilityChange,
  });

  const hideableColumns = table.getAllColumns().filter((col) => col.getCanHide());
  const visibleColumnCount = Math.max(1, table.getVisibleLeafColumns().length);

  return (
    <div className="space-y-3">
      {/* Dice UI-style Toolbar: Search + Faceted Filters + Reset + View Options */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56 md:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              mono
              value={serverState.searchInput}
              onChange={(e) => serverState.setSearchInput(e.target.value)}
              placeholder={searchPlaceholder}
              className="h-8 pl-8 text-xs"
            />
          </div>

          {facetedFilters.map((filter) => (
            <DataTableFacetedFilter
              key={filter.id}
              title={filter.title}
              options={filter.options}
              selectedValues={serverState.filters[filter.id] ?? []}
              onChange={(vals) => serverState.setFilterValues(filter.id, vals)}
            />
          ))}

          {toolbarExtra}

          {serverState.hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-8 px-2 font-mono text-[11px]"
              onClick={serverState.resetFilters}
            >
              <span>Reset</span>
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          {fetching && !loading && (
            <span className="font-mono text-[10.5px] text-muted-foreground">Updating...</span>
          )}
          {hideableColumns.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="xs" className="h-8 px-2.5 font-mono text-[11px]">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>View</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuLabel className="font-mono text-[10px] uppercase">
                  Toggle columns
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {hideableColumns.map((column) => (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    className="text-xs capitalize"
                    checked={column.getIsVisible()}
                    onCheckedChange={(checked) => column.toggleVisibility(Boolean(checked))}
                  >
                    {column.id}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Table Surface + Pagination Footer */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="hover:bg-transparent">
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {loading ? (
              Array.from({ length: Math.min(serverState.pagination.pageSize, 6) }).map(
                (_, rIdx) => (
                  <TableRow key={`skeleton-${rIdx}`} className="hover:bg-transparent">
                    {Array.from({ length: visibleColumnCount }).map((__, cIdx) => (
                      <TableCell key={cIdx}>
                        <Skeleton className="h-4 w-full max-w-[160px]" />
                      </TableCell>
                    ))}
                  </TableRow>
                ),
              )
            ) : table.getRowModel().rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={visibleColumnCount} className="py-10 text-center">
                  {emptyState ?? (
                    <div className="font-mono text-xs text-muted-foreground">No results found.</div>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => {
                const isExpanded = expandedRowId !== undefined && expandedRowId === row.id;

                return (
                  <Fragment key={row.id}>
                    <TableRow>
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id}>
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                    </TableRow>
                    {isExpanded && renderExpandedRow && (
                      <TableRow className="bg-muted/25 hover:bg-muted/25">
                        <TableCell colSpan={visibleColumnCount} className="whitespace-normal p-3">
                          <div className="sticky left-3 w-[calc(100cqw-1.5rem)] max-w-full">
                            {renderExpandedRow(row.original)}
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })
            )}
          </TableBody>
        </Table>

        <DataTablePagination
          pageIndex={serverState.pagination.pageIndex}
          pageSize={serverState.pagination.pageSize}
          pageCount={pageCount}
          totalRows={totalRows}
          onPageChange={(nextIndex) =>
            serverState.onPaginationChange((prev) => ({ ...prev, pageIndex: nextIndex }))
          }
          onPageSizeChange={(nextSize) =>
            serverState.onPaginationChange({ pageIndex: 0, pageSize: nextSize })
          }
        />
      </div>
    </div>
  );
}

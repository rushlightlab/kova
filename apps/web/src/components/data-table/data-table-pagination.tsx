import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50];

export function DataTablePagination({
  pageIndex,
  pageSize,
  pageCount,
  totalRows,
  onPageChange,
  onPageSizeChange,
}: {
  pageIndex: number;
  pageSize: number;
  pageCount: number;
  totalRows: number;
  onPageChange: (pageIndex: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const safePageCount = Math.max(1, pageCount);
  const start = totalRows === 0 ? 0 : pageIndex * pageSize + 1;
  const end = Math.min((pageIndex + 1) * pageSize, totalRows);

  return (
    <div className="flex flex-col gap-2.5 border-t border-border bg-muted/20 px-3.5 py-2.5 font-mono text-[11px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
      <div>
        {totalRows === 0
          ? "0 results"
          : `Showing ${start}–${end} of ${totalRows} ${totalRows === 1 ? "row" : "rows"}`}
      </div>

      <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:gap-4">
        <div className="flex items-center gap-2">
          <span className="hidden sm:inline">Rows per page</span>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => {
              const nextSize = Number(value);

              if (Number.isFinite(nextSize) && nextSize > 0) {
                onPageSizeChange(nextSize);
              }
            }}
          >
            <SelectTrigger className="h-7 w-[68px] font-mono text-[11px]">
              <SelectValue placeholder={String(pageSize)} />
            </SelectTrigger>
            <SelectContent side="top">
              {PAGE_SIZE_OPTIONS.map((size) => (
                <SelectItem key={size} value={String(size)} className="font-mono text-xs">
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5">
          <span className="min-w-[70px] text-center sm:min-w-[82px]">
            Page {pageIndex + 1} of {safePageCount}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="h-7 w-7"
            disabled={pageIndex <= 0}
            onClick={() => onPageChange(0)}
            aria-label="First page"
          >
            <ChevronsLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="h-7 w-7"
            disabled={pageIndex <= 0}
            onClick={() => onPageChange(pageIndex - 1)}
            aria-label="Previous page"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="h-7 w-7"
            disabled={pageIndex + 1 >= safePageCount}
            onClick={() => onPageChange(pageIndex + 1)}
            aria-label="Next page"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="h-7 w-7"
            disabled={pageIndex + 1 >= safePageCount}
            onClick={() => onPageChange(safePageCount - 1)}
            aria-label="Last page"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

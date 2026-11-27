import { useEffect, useState } from "react";
import type {
  ColumnVisibilityState,
  PaginationState,
  SortingState,
  Updater,
} from "@tanstack/react-table";

export interface ServerTableState {
  pagination: PaginationState;
  sorting: SortingState;
  searchInput: string;
  debouncedSearch: string;
  filters: Record<string, string[]>;
  columnVisibility: ColumnVisibilityState;
  setSearchInput: (value: string) => void;
  setFilterValues: (filterId: string, values: string[]) => void;
  resetFilters: () => void;
  hasActiveFilters: boolean;
  onPaginationChange: (updater: Updater<PaginationState>) => void;
  onSortingChange: (updater: Updater<SortingState>) => void;
  onColumnVisibilityChange: (updater: Updater<ColumnVisibilityState>) => void;
  queryParams: {
    page: number;
    pageSize: number;
    q: string | undefined;
    sortBy: string | undefined;
    sortDir: "asc" | "desc" | undefined;
  };
  getFilterCsv: (filterId: string) => string | undefined;
}

export function useServerTable(options?: {
  defaultPageSize?: number;
  defaultSortBy?: string;
  defaultSortDesc?: boolean;
}): ServerTableState {
  const defaultPageSize = options?.defaultPageSize ?? 10;

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: defaultPageSize,
  });

  const [sorting, setSorting] = useState<SortingState>(() =>
    options?.defaultSortBy
      ? [{ id: options.defaultSortBy, desc: options.defaultSortDesc ?? true }]
      : [],
  );

  const [searchInput, setSearchInputState] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);

    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const setSearchInput = (value: string) => {
    setSearchInputState(value);
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  };

  const setFilterValues = (filterId: string, values: string[]) => {
    setFilters((prev) => ({ ...prev, [filterId]: values }));
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  };

  const resetFilters = () => {
    setSearchInputState("");
    setDebouncedSearch("");
    setFilters({});
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  };

  const onPaginationChange = (updater: Updater<PaginationState>) => {
    setPagination((prev) => (updater instanceof Function ? updater(prev) : updater));
  };

  const onSortingChange = (updater: Updater<SortingState>) => {
    setSorting((prev) => (updater instanceof Function ? updater(prev) : updater));
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  };

  const onColumnVisibilityChange = (updater: Updater<ColumnVisibilityState>) => {
    setColumnVisibility((prev) => (updater instanceof Function ? updater(prev) : updater));
  };

  const hasActiveFilters =
    searchInput.trim().length > 0 || Object.values(filters).some((vals) => vals.length > 0);

  const primarySort = sorting[0];

  const queryParams = {
    page: pagination.pageIndex + 1,
    pageSize: pagination.pageSize,
    q: debouncedSearch || undefined,
    sortBy: primarySort?.id,
    sortDir: primarySort ? (primarySort.desc ? ("desc" as const) : ("asc" as const)) : undefined,
  };

  const getFilterCsv = (filterId: string) => {
    const vals = filters[filterId];

    return vals && vals.length > 0 ? vals.join(",") : undefined;
  };

  return {
    pagination,
    sorting,
    searchInput,
    debouncedSearch,
    filters,
    columnVisibility,
    setSearchInput,
    setFilterValues,
    resetFilters,
    hasActiveFilters,
    onPaginationChange,
    onSortingChange,
    onColumnVisibilityChange,
    queryParams,
    getFilterCsv,
  };
}

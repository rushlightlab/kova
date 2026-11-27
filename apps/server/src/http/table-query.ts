export interface TablePaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
}

export interface ParsedTableQuery {
  hasPaginationParams: boolean;
  page: number;
  pageSize: number;
  q: string;
  sortBy: string;
  sortDir: "asc" | "desc";
}

export function parseTableQuery(
  query: (name: string) => string | undefined,
  defaultPageSize = 50,
): ParsedTableQuery {
  const pageParam = query("page");
  const pageSizeParam = query("pageSize");
  const hasPaginationParams = pageParam !== undefined || pageSizeParam !== undefined;

  const rawPage = Number.parseInt(pageParam ?? "1", 10);
  const rawPageSize = Number.parseInt(pageSizeParam ?? String(defaultPageSize), 10);

  const page = Number.isNaN(rawPage) ? 1 : Math.max(1, rawPage);

  const pageSize = Number.isNaN(rawPageSize)
    ? defaultPageSize
    : Math.min(Math.max(rawPageSize, 1), 100);

  const q = (query("q") ?? "").trim().toLowerCase();
  const sortBy = (query("sortBy") ?? "").trim();
  const sortDir = query("sortDir") === "asc" ? "asc" : "desc";

  return {
    hasPaginationParams,
    page,
    pageSize,
    q,
    sortBy,
    sortDir,
  };
}

export function parseCsvFilter(raw: string | undefined): Set<string> {
  const set = new Set<string>();

  if (!raw) return set;

  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase();

    if (trimmed) set.add(trimmed);
  }

  return set;
}

export interface PaginatedResult<T> {
  items: T[];
  pagination: TablePaginationMeta;
}

export function paginateRows<T>(rows: T[], page: number, pageSize: number): PaginatedResult<T> {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pageCount);
  const start = (safePage - 1) * pageSize;

  return {
    items: rows.slice(start, start + pageSize),
    pagination: {
      page: safePage,
      pageSize,
      total,
      pageCount,
    },
  };
}

export function compareNullableStrings(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return (a ?? "").localeCompare(b ?? "");
}

export function compareNullableNumbers(
  a: number | null | undefined,
  b: number | null | undefined,
): number {
  return (a ?? 0) - (b ?? 0);
}

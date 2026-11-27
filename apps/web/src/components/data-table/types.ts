import {
  columnVisibilityFeature,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  type Column,
  type ColumnDef,
  type RowData,
} from "@tanstack/react-table";

export const DATA_TABLE_FEATURES = tableFeatures({
  rowPaginationFeature,
  rowSortingFeature,
  columnVisibilityFeature,
});

export type DataTableFeatures = typeof DATA_TABLE_FEATURES;

export type DataTableColumnDef<TData extends RowData> = ColumnDef<DataTableFeatures, TData>;

export type DataTableColumn<TData extends RowData> = Column<DataTableFeatures, TData>;

export interface FacetedFilterOption {
  label: string;
  value: string;
}

export interface FacetedFilterConfig {
  id: string;
  title: string;
  options: FacetedFilterOption[];
}

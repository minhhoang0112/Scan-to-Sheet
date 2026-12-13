import type { ColumnConfig, ScanRecord } from '../types/scan';

export function getActiveColumns(columns: ColumnConfig[]): ColumnConfig[] {
  return columns
    .filter((col) => col.enabled)
    .slice()
    .sort((a, b) => a.order - b.order);
}

export function getHeaders(columns: ColumnConfig[]): string[] {
  return getActiveColumns(columns).map((col) => col.label);
}

export function recordToRow(record: ScanRecord, columns: ColumnConfig[]): string[] {
  const activeColumns = getActiveColumns(columns);
  return activeColumns.map((col) => {
    switch (col.key) {
      case 'sn':
        return record.sn ?? '';
      case 'mac':
        return record.mac ?? '';
      case 'scannedAt':
        return record.scannedAt ?? '';
      default:
        return record.extras?.[col.key] ?? '';
    }
  });
}

export function recordsToRows(records: ScanRecord[], columns: ColumnConfig[]): string[][] {
  const activeColumns = getActiveColumns(columns);
  return records.map((record) =>
    activeColumns.map((col) => {
      switch (col.key) {
        case 'sn':
          return record.sn ?? '';
        case 'mac':
          return record.mac ?? '';
        case 'scannedAt':
          return record.scannedAt ?? '';
        default:
          return record.extras?.[col.key] ?? '';
      }
    }),
  );
}

import { useCallback, useMemo, useState } from 'react';
import { getActiveColumns } from '../services/rowMapper';
import { loadColumns, saveColumns } from '../services/storage';
import { DEFAULT_COLUMNS, type ColumnConfig, type ColumnKey } from '../types/scan';

function slugifyColumnKey(label: string, existingKeys: Set<string>): string {
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'custom_field';

  let candidate = base;
  let suffix = 2;
  while (existingKeys.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function normalizeColumnOrders(columns: ColumnConfig[]): ColumnConfig[] {
  return columns
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((col, index) => ({
      ...col,
      order: index,
    }));
}

export function useColumnConfig() {
  const [columns, setColumns] = useState<ColumnConfig[]>(() => loadColumns());

  const persist = useCallback((updater: (prev: ColumnConfig[]) => ColumnConfig[]) => {
    setColumns((prev) => {
      const next = normalizeColumnOrders(updater(prev));
      saveColumns(next);
      return next;
    });
  }, []);

  const activeColumns = useMemo(() => getActiveColumns(columns), [columns]);

  // Scannable cycle order: sn -> mac -> enabled scannable optional columns ordered by order
  const scannableColumns = useMemo(() => {
    const enabled = activeColumns.filter((col) => col.scannable);
    const snCol = enabled.find((col) => col.key === 'sn');
    const macCol = enabled.find((col) => col.key === 'mac');
    const optionalCols = enabled.filter(
      (col) => col.key !== 'sn' && col.key !== 'mac' && col.key !== 'scannedAt',
    );
    const ordered: ColumnConfig[] = [];
    if (snCol) ordered.push(snCol);
    if (macCol) ordered.push(macCol);
    ordered.push(...optionalCols);
    return ordered;
  }, [activeColumns]);

  const optionalActiveColumns = useMemo(
    () =>
      activeColumns.filter(
        (col) => col.key !== 'sn' && col.key !== 'mac' && col.key !== 'scannedAt',
      ),
    [activeColumns],
  );

  const toggleColumn = useCallback(
    (key: ColumnKey) => {
      persist((prev) =>
        prev.map((col) => {
          if (col.key !== key || col.required) return col;
          return { ...col, enabled: !col.enabled };
        }),
      );
    },
    [persist],
  );

  const updateColumnLabel = useCallback(
    (key: ColumnKey, label: string) => {
      persist((prev) =>
        prev.map((col) => (col.key === key ? { ...col, label } : col)),
      );
    },
    [persist],
  );

  const updateColumnPattern = useCallback(
    (key: ColumnKey, customPattern: string) => {
      persist((prev) =>
        prev.map((col) =>
          col.key === key && !col.required
            ? { ...col, customPattern: customPattern || undefined }
            : col,
        ),
      );
    },
    [persist],
  );

  const toggleColumnScannable = useCallback(
    (key: ColumnKey) => {
      persist((prev) =>
        prev.map((col) => {
          if (col.key !== key || col.required) return col;
          return { ...col, scannable: !col.scannable };
        }),
      );
    },
    [persist],
  );

  const addCustomColumn = useCallback(
    (label: string, customPattern?: string, scannable = true) => {
      const trimmedLabel = label.trim();
      if (!trimmedLabel) return;

      persist((prev) => {
        const existingKeys = new Set(prev.map((c) => c.key));
        const key = slugifyColumnKey(trimmedLabel, existingKeys);
        const maxOrder = prev.reduce((max, c) => Math.max(max, c.order), -1);
        const nextCol: ColumnConfig = {
          key,
          label: trimmedLabel,
          enabled: true,
          required: false,
          order: maxOrder + 1,
          scannable,
          fieldType: 'custom',
          ...(customPattern?.trim() ? { customPattern: customPattern.trim() } : {}),
        };
        return [...prev, nextCol];
      });
    },
    [persist],
  );

  const removeColumn = useCallback(
    (key: ColumnKey) => {
      persist((prev) =>
        prev.filter((col) => {
          if (col.key !== key) return true;
          return col.required || col.key === 'pn' || col.key === 'mn' || col.key === 'notes';
        }),
      );
    },
    [persist],
  );

  const moveColumn = useCallback(
    (key: ColumnKey, direction: 'up' | 'down') => {
      persist((prev) => {
        const sorted = normalizeColumnOrders(prev);
        const idx = sorted.findIndex((c) => c.key === key);
        if (idx < 0) return sorted;
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= sorted.length) return sorted;

        const copy = sorted.slice();
        const temp = copy[idx];
        copy[idx] = copy[targetIdx];
        copy[targetIdx] = temp;
        return copy.map((col, order) => ({ ...col, order }));
      });
    },
    [persist],
  );

  const resetColumns = useCallback(() => {
    const fresh = DEFAULT_COLUMNS.map((c) => ({ ...c }));
    setColumns(fresh);
    saveColumns(fresh);
  }, []);

  return {
    columns,
    activeColumns,
    scannableColumns,
    optionalActiveColumns,
    toggleColumn,
    updateColumnLabel,
    updateColumnPattern,
    toggleColumnScannable,
    addCustomColumn,
    removeColumn,
    moveColumn,
    resetColumns,
  };
}

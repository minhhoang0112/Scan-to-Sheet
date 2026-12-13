import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { normalizeMac } from '../services/barcodeClassifier';
import {
  clearAllRecords as clearAllRecordsStorage,
  deleteRecord as deleteRecordStorage,
  loadRecords,
  saveRecord,
  saveRecords,
} from '../services/storage';
import type { ColumnKey, ScanRecord } from '../types/scan';

export interface NewScanRecordInput {
  sn: string;
  mac: string;
  extras?: Record<string, string>;
  sourceMode: ScanRecord['sourceMode'];
}

export interface BatchStats {
  total: number;
  pending: number;
  synced: number;
  error: number;
  syncing: number;
  unsent: number;
}

function createRecordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeExtras(extras?: Record<string, string>): Record<string, string> {
  if (!extras) return {};
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(extras)) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        result[key] = trimmed;
      }
    }
  }
  return result;
}

export function useBatchRecords() {
  const [records, setRecords] = useState<ScanRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const recordsRef = useRef<ScanRecord[]>([]);

  useEffect(() => {
    let active = true;
    loadRecords()
      .then((loaded) => {
        if (!active) return;
        const loadedIds = new Set(loaded.map((r) => r.id));
        const merged = [...loaded];
        for (const inFlight of recordsRef.current) {
          if (!loadedIds.has(inFlight.id)) {
            merged.push(inFlight);
          }
        }
        recordsRef.current = merged;
        setRecords(merged);
        setIsLoading(false);
      })
      .catch(() => {
        if (active) {
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const stats = useMemo<BatchStats>(() => {
    let pending = 0;
    let synced = 0;
    let error = 0;
    let syncing = 0;
    for (const r of records) {
      if (r.syncStatus === 'pending') pending += 1;
      else if (r.syncStatus === 'synced') synced += 1;
      else if (r.syncStatus === 'error') error += 1;
      else if (r.syncStatus === 'syncing') syncing += 1;
    }
    return {
      total: records.length,
      pending,
      synced,
      error,
      syncing,
      unsent: pending + error,
    };
  }, [records]);

  const { snCounts, macCounts } = useMemo(() => {
    const sns = new Map<string, number>();
    const macs = new Map<string, number>();
    for (const record of records) {
      const snKey = record.sn.trim().toUpperCase();
      if (snKey) {
        sns.set(snKey, (sns.get(snKey) ?? 0) + 1);
      }
      const macKey = normalizeMac(record.mac);
      if (macKey) {
        macs.set(macKey, (macs.get(macKey) ?? 0) + 1);
      }
    }
    return { snCounts: sns, macCounts: macs };
  }, [records]);

  const checkDuplicate = useCallback(
    (sn: string, mac: string): { snDuplicate: boolean; macDuplicate: boolean } => {
      const snKey = sn.trim().toUpperCase();
      const macKey = mac.trim() ? normalizeMac(mac) : '';
      return {
        snDuplicate: Boolean(snKey && (snCounts.get(snKey) ?? 0) > 0),
        macDuplicate: Boolean(macKey && (macCounts.get(macKey) ?? 0) > 0),
      };
    },
    [snCounts, macCounts],
  );

  const addRecord = useCallback(async (input: NewScanRecordInput): Promise<ScanRecord> => {
    const now = new Date().toISOString();
    const trimmedMac = input.mac.trim();
    const record: ScanRecord = {
      id: createRecordId(),
      sn: input.sn.trim(),
      mac: trimmedMac ? normalizeMac(trimmedMac) : '',
      scannedAt: now,
      extras: normalizeExtras(input.extras),
      syncStatus: 'pending',
      sourceMode: input.sourceMode,
      updatedAt: now,
    };

    const nextRecords = [...recordsRef.current, record];
    recordsRef.current = nextRecords;
    setRecords(nextRecords);
    await saveRecord(record);
    return record;
  }, []);

  const updateRecordField = useCallback(
    async (id: string, key: ColumnKey, value: string): Promise<void> => {
      let updatedRecord: ScanRecord | null = null;
      const now = new Date().toISOString();

      const nextRecords = recordsRef.current.map((record) => {
        if (record.id !== id) return record;

        const nextStatus =
          record.syncStatus === 'synced' || record.syncStatus === 'error'
            ? 'pending'
            : record.syncStatus;

        let nextSn = record.sn;
        let nextMac = record.mac;
        let nextExtras = record.extras;

        if (key === 'sn') {
          nextSn = value;
        } else if (key === 'mac') {
          nextMac = value;
        } else if (key !== 'scannedAt') {
          nextExtras = {
            ...record.extras,
            [key]: value,
          };
        }

        updatedRecord = {
          ...record,
          sn: nextSn,
          mac: nextMac,
          extras: nextExtras,
          syncStatus: nextStatus,
          syncError: nextStatus === 'pending' ? undefined : record.syncError,
          updatedAt: now,
        };
        return updatedRecord;
      });

      recordsRef.current = nextRecords;
      setRecords(nextRecords);

      if (updatedRecord) {
        await saveRecord(updatedRecord);
      }
    },
    [],
  );

  const deleteRecord = useCallback(async (id: string): Promise<void> => {
    const nextRecords = recordsRef.current.filter((record) => record.id !== id);
    recordsRef.current = nextRecords;
    setRecords(nextRecords);
    await deleteRecordStorage(id);
  }, []);

  const clearSynced = useCallback(async (): Promise<void> => {
    const remaining = recordsRef.current.filter(
      (record) => record.syncStatus !== 'synced',
    );
    recordsRef.current = remaining;
    setRecords(remaining);
    await clearAllRecordsStorage();
    if (remaining.length > 0) {
      await saveRecords(remaining);
    }
  }, []);

  const clearAll = useCallback(async (): Promise<void> => {
    recordsRef.current = [];
    setRecords([]);
    await clearAllRecordsStorage();
  }, []);

  const markChunkSynced = useCallback(async (syncedIds: string[]): Promise<void> => {
    if (syncedIds.length === 0) return;
    const idSet = new Set(syncedIds);
    const now = new Date().toISOString();
    const changed: ScanRecord[] = [];

    const nextRecords = recordsRef.current.map((record) => {
      if (!idSet.has(record.id)) return record;
      const next: ScanRecord = {
        ...record,
        syncStatus: 'synced',
        syncedAt: now,
        syncError: undefined,
        updatedAt: now,
      };
      changed.push(next);
      return next;
    });

    recordsRef.current = nextRecords;
    setRecords(nextRecords);

    if (changed.length > 0) {
      await saveRecords(changed);
    }
  }, []);

  const markRecordsError = useCallback(
    async (failedIds: string[], errorMessage: string): Promise<void> => {
      if (failedIds.length === 0) return;
      const idSet = new Set(failedIds);
      const now = new Date().toISOString();
      const changed: ScanRecord[] = [];

      const nextRecords = recordsRef.current.map((record) => {
        if (!idSet.has(record.id)) return record;
        if (record.syncStatus === 'synced') return record;
        const next: ScanRecord = {
          ...record,
          syncStatus: 'error',
          syncError: errorMessage,
          updatedAt: now,
        };
        changed.push(next);
        return next;
      });

      recordsRef.current = nextRecords;
      setRecords(nextRecords);

      if (changed.length > 0) {
        await saveRecords(changed);
      }
    },
    [],
  );

  return {
    records,
    isLoading,
    stats,
    snCounts,
    macCounts,
    checkDuplicate,
    addRecord,
    updateRecordField,
    deleteRecord,
    clearSynced,
    clearAll,
    markChunkSynced,
    markRecordsError,
  };
}

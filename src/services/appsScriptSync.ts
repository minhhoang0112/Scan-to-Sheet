import type {
  AppsScriptConfig,
  ColumnConfig,
  ScanRecord,
  SyncResult,
} from '../types/scan';
import { getHeaders, recordsToRows } from './rowMapper';

export interface AppsScriptSyncParams {
  records: ScanRecord[];
  columns: ColumnConfig[];
  config: AppsScriptConfig;
  chunkSize: number;
  onChunkSynced?: (syncedIds: string[]) => void | Promise<void>;
  fetchImpl?: typeof fetch;
}

export function validateAppsScriptUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function syncRecordsWithAppsScript(
  params: AppsScriptSyncParams,
): Promise<SyncResult> {
  const {
    records,
    columns,
    config,
    chunkSize,
    onChunkSynced,
    fetchImpl = fetch,
  } = params;

  const timestamp = new Date().toISOString();
  const targeted = records.filter(
    (record) => record.syncStatus === 'pending' || record.syncStatus === 'error',
  );

  if (targeted.length === 0) {
    return {
      mode: 'apps_script',
      totalTargeted: 0,
      syncedIds: [],
      failedIds: [],
      timestamp,
    };
  }

  const allTargetedIds = targeted.map((record) => record.id);
  const webAppUrl = config.webAppUrl.trim();

  if (!validateAppsScriptUrl(webAppUrl)) {
    return {
      mode: 'apps_script',
      totalTargeted: targeted.length,
      syncedIds: [],
      failedIds: allTargetedIds,
      errorMessage:
        'Invalid Apps Script Web App URL — must start with https:// (or http://localhost for local testing)',
      timestamp,
    };
  }

  const headers = getHeaders(columns);
  const safeChunkSize = Math.max(1, Math.floor(chunkSize || 50));
  const syncedIds: string[] = [];
  const targetSheetName = config.sheetName?.trim() || undefined;

  for (let i = 0; i < targeted.length; i += safeChunkSize) {
    const chunk = targeted.slice(i, i + safeChunkSize);
    const chunkIds = chunk.map((record) => record.id);
    const rows = recordsToRows(chunk, columns);
    const chunkRecordsPayload = chunk.map((record) => ({
      id: record.id,
      sn: record.sn,
      mac: record.mac,
      scannedAt: record.scannedAt,
      extras: record.extras ?? {},
    }));
    const remainingIds = targeted.slice(i).map((record) => record.id);

    try {
      const res = await fetchImpl(webAppUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'appendRows',
          sheetName: targetSheetName,
          headers,
          rows,
          records: chunkRecordsPayload,
        }),
      });

      const rawText = await res.text();
      let parsed: { ok?: boolean; error?: unknown } | null = null;

      try {
        parsed = JSON.parse(rawText) as { ok?: boolean; error?: unknown };
      } catch {
        return {
          mode: 'apps_script',
          totalTargeted: targeted.length,
          syncedIds,
          failedIds: remainingIds,
          errorMessage: `Apps Script did not return valid JSON (HTTP ${res.status}) — verify Web App is deployed with 'Anyone' access`,
          timestamp: new Date().toISOString(),
        };
      }

      if (!res.ok) {
        return {
          mode: 'apps_script',
          totalTargeted: targeted.length,
          syncedIds,
          failedIds: remainingIds,
          errorMessage: `Apps Script did not return valid JSON (HTTP ${res.status}) — verify Web App is deployed with 'Anyone' access`,
          timestamp: new Date().toISOString(),
        };
      }

      if (!parsed || parsed.ok !== true) {
        return {
          mode: 'apps_script',
          totalTargeted: targeted.length,
          syncedIds,
          failedIds: remainingIds,
          errorMessage: parsed?.error
            ? String(parsed.error)
            : 'Apps Script sync failed',
          timestamp: new Date().toISOString(),
        };
      }

      syncedIds.push(...chunkIds);
      await onChunkSynced?.(chunkIds);
    } catch (err) {
      return {
        mode: 'apps_script',
        totalTargeted: targeted.length,
        syncedIds,
        failedIds: remainingIds,
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Network error posting to Apps Script Web App',
        timestamp: new Date().toISOString(),
      };
    }
  }

  return {
    mode: 'apps_script',
    totalTargeted: targeted.length,
    syncedIds,
    failedIds: [],
    timestamp: new Date().toISOString(),
  };
}

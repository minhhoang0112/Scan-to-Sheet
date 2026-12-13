import {
  DEFAULT_COLUMNS,
  DEFAULT_SCANNER_PREFS,
  DEFAULT_SYNC_CONFIG,
  type ColumnConfig,
  type ScanRecord,
  type ScannerPrefs,
  type SyncConfig,
} from '../types/scan';

const DB_NAME = 'scan-to-sheet';
const DB_VERSION = 1;
const RECORDS_STORE = 'records';

const LS_RECORDS_KEY = 'sts_records_v1';
const LS_COLUMNS_KEY = 'sts_columns_v1';
const LS_SYNC_CONFIG_KEY = 'sts_sync_config_v1';
const LS_SCANNER_PREFS_KEY = 'sts_scanner_prefs_v1';

function getLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function getIndexedDbFactory(): IDBFactory | null {
  try {
    if (typeof indexedDB !== 'undefined' && indexedDB) {
      return indexedDB;
    }
  } catch {
    return null;
  }
  return null;
}

function cloneDefaultColumns(): ColumnConfig[] {
  return DEFAULT_COLUMNS.map((col) => ({ ...col }));
}

function cloneDefaultSyncConfig(): SyncConfig {
  const env =
    (typeof import.meta !== 'undefined' &&
      (import.meta as { env?: Record<string, string | undefined> }).env) ||
    {};
  const envClientId = env.VITE_GOOGLE_CLIENT_ID || '';
  const envBridgeUrl = env.VITE_DEFAULT_BRIDGE_URL || '';

  return {
    mode: envBridgeUrl ? 'apps_script' : DEFAULT_SYNC_CONFIG.mode,
    oauth: {
      ...DEFAULT_SYNC_CONFIG.oauth,
      clientId: envClientId,
    },
    appsScript: {
      ...DEFAULT_SYNC_CONFIG.appsScript,
      webAppUrl: envBridgeUrl,
    },
    chunkSize: DEFAULT_SYNC_CONFIG.chunkSize,
  };
}

function cloneDefaultScannerPrefs(): ScannerPrefs {
  return { ...DEFAULT_SCANNER_PREFS };
}

function openRecordsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDbFactory();
    if (!idb) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      let store: IDBObjectStore;
      if (!db.objectStoreNames.contains(RECORDS_STORE)) {
        store = db.createObjectStore(RECORDS_STORE, { keyPath: 'id' });
      } else {
        store = request.transaction!.objectStore(RECORDS_STORE);
      }

      if (!store.indexNames.contains('scannedAt')) {
        store.createIndex('scannedAt', 'scannedAt', { unique: false });
      }
      if (!store.indexNames.contains('syncStatus')) {
        store.createIndex('syncStatus', 'syncStatus', { unique: false });
      }
      if (!store.indexNames.contains('sn')) {
        store.createIndex('sn', 'sn', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
}

function readLocalRecords(): ScanRecord[] {
  const ls = getLocalStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(LS_RECORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ScanRecord => Boolean(item && typeof item.id === 'string'));
  } catch {
    return [];
  }
}

function writeLocalRecords(records: ScanRecord[]): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(LS_RECORDS_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota errors in fallback mode
  }
}

function sortRecords(records: ScanRecord[]): ScanRecord[] {
  return records
    .slice()
    .sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));
}

export async function loadRecords(): Promise<ScanRecord[]> {
  try {
    const db = await openRecordsDb();
    return await new Promise<ScanRecord[]>((resolve, reject) => {
      const tx = db.transaction(RECORDS_STORE, 'readonly');
      const store = tx.objectStore(RECORDS_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const result = Array.isArray(req.result) ? (req.result as ScanRecord[]) : [];
        db.close();
        resolve(sortRecords(result));
      };
      req.onerror = () => {
        db.close();
        reject(req.error ?? new Error('Failed to read records from IndexedDB'));
      };
    });
  } catch {
    return sortRecords(readLocalRecords());
  }
}

export async function saveRecord(record: ScanRecord): Promise<void> {
  try {
    const db = await openRecordsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECORDS_STORE, 'readwrite');
      const store = tx.objectStore(RECORDS_STORE);
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to save record'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Save record transaction aborted'));
      };
    });
  } catch {
    const records = readLocalRecords();
    const index = records.findIndex((r) => r.id === record.id);
    if (index >= 0) {
      records[index] = record;
    } else {
      records.push(record);
    }
    writeLocalRecords(records);
  }
}

export async function saveRecords(records: ScanRecord[]): Promise<void> {
  if (records.length === 0) return;

  try {
    const db = await openRecordsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECORDS_STORE, 'readwrite');
      const store = tx.objectStore(RECORDS_STORE);
      for (const record of records) {
        store.put(record);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to save records'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Save records transaction aborted'));
      };
    });
  } catch {
    const existing = readLocalRecords();
    const map = new Map<string, ScanRecord>();
    for (const item of existing) {
      map.set(item.id, item);
    }
    for (const item of records) {
      map.set(item.id, item);
    }
    writeLocalRecords(Array.from(map.values()));
  }
}

export async function deleteRecord(id: string): Promise<void> {
  try {
    const db = await openRecordsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECORDS_STORE, 'readwrite');
      const store = tx.objectStore(RECORDS_STORE);
      store.delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to delete record'));
      };
    });
  } catch {
    const records = readLocalRecords().filter((r) => r.id !== id);
    writeLocalRecords(records);
  }
}

export async function clearAllRecords(): Promise<void> {
  try {
    const db = await openRecordsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECORDS_STORE, 'readwrite');
      const store = tx.objectStore(RECORDS_STORE);
      store.clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to clear records'));
      };
    });
  } catch {
    const ls = getLocalStorage();
    if (ls) {
      try {
        ls.removeItem(LS_RECORDS_KEY);
      } catch {
        // Ignore
      }
    }
  }
}

function normalizeColumns(columns: ColumnConfig[]): ColumnConfig[] {
  const byKey = new Map<string, ColumnConfig>();
  for (const col of columns) {
    if (col && typeof col.key === 'string' && col.key.trim().length > 0) {
      byKey.set(col.key, { ...col });
    }
  }

  for (const core of DEFAULT_COLUMNS) {
    if (core.required) {
      const existing = byKey.get(core.key);
      if (existing) {
        byKey.set(core.key, {
          ...existing,
          enabled: true,
          required: true,
        });
      } else {
        byKey.set(core.key, { ...core });
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) => a.order - b.order);
}

export function loadColumns(): ColumnConfig[] {
  const ls = getLocalStorage();
  if (!ls) return cloneDefaultColumns();
  try {
    const raw = ls.getItem(LS_COLUMNS_KEY);
    if (!raw) return cloneDefaultColumns();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return cloneDefaultColumns();
    }
    return normalizeColumns(parsed as ColumnConfig[]);
  } catch {
    return cloneDefaultColumns();
  }
}

export function saveColumns(columns: ColumnConfig[]): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(LS_COLUMNS_KEY, JSON.stringify(normalizeColumns(columns)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSyncConfig(): SyncConfig {
  const fallback = cloneDefaultSyncConfig();
  const ls = getLocalStorage();
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(LS_SYNC_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SyncConfig> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const oauthRaw = (parsed.oauth ?? {}) as Record<string, unknown>;
    const clientId =
      typeof oauthRaw.clientId === 'string' && oauthRaw.clientId.length > 0
        ? oauthRaw.clientId
        : fallback.oauth.clientId;

    return {
      mode: parsed.mode === 'apps_script' ? 'apps_script' : 'oauth',
      oauth: {
        clientId,
        spreadsheetInput:
          typeof oauthRaw.spreadsheetInput === 'string' ? oauthRaw.spreadsheetInput : '',
        spreadsheetId:
          typeof oauthRaw.spreadsheetId === 'string' ? oauthRaw.spreadsheetId : '',
        spreadsheetTitle:
          typeof oauthRaw.spreadsheetTitle === 'string' ? oauthRaw.spreadsheetTitle : undefined,
        sheetName:
          typeof oauthRaw.sheetName === 'string' && oauthRaw.sheetName.trim().length > 0
            ? oauthRaw.sheetName
            : 'Sheet1',
      },
      appsScript: {
        webAppUrl:
          typeof parsed.appsScript?.webAppUrl === 'string' &&
          parsed.appsScript.webAppUrl.trim().length > 0
            ? parsed.appsScript.webAppUrl
            : fallback.appsScript.webAppUrl,
        spreadsheetInput:
          typeof parsed.appsScript?.spreadsheetInput === 'string'
            ? parsed.appsScript.spreadsheetInput
            : '',
        spreadsheetId:
          typeof parsed.appsScript?.spreadsheetId === 'string'
            ? parsed.appsScript.spreadsheetId
            : '',
        spreadsheetTitle:
          typeof parsed.appsScript?.spreadsheetTitle === 'string'
            ? parsed.appsScript.spreadsheetTitle
            : undefined,
        sheetName:
          typeof parsed.appsScript?.sheetName === 'string' ? parsed.appsScript.sheetName : 'Sheet1',
      },
      chunkSize:
        typeof parsed.chunkSize === 'number' && Number.isFinite(parsed.chunkSize) && parsed.chunkSize > 0
          ? Math.floor(parsed.chunkSize)
          : 50,
    };
  } catch {
    return fallback;
  }
}

export function saveSyncConfig(config: SyncConfig): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    // Explicitly construct sanitized config so OAuth accessToken is never persisted
    const sanitized: SyncConfig = {
      mode: config.mode === 'apps_script' ? 'apps_script' : 'oauth',
      oauth: {
        clientId: config.oauth.clientId ?? '',
        spreadsheetInput: config.oauth.spreadsheetInput ?? '',
        spreadsheetId: config.oauth.spreadsheetId ?? '',
        ...(config.oauth.spreadsheetTitle ? { spreadsheetTitle: config.oauth.spreadsheetTitle } : {}),
        sheetName: config.oauth.sheetName || 'Sheet1',
      },
      appsScript: {
        webAppUrl: config.appsScript.webAppUrl ?? '',
        ...(config.appsScript.spreadsheetInput
          ? { spreadsheetInput: config.appsScript.spreadsheetInput }
          : {}),
        ...(config.appsScript.spreadsheetId
          ? { spreadsheetId: config.appsScript.spreadsheetId }
          : {}),
        ...(config.appsScript.spreadsheetTitle
          ? { spreadsheetTitle: config.appsScript.spreadsheetTitle }
          : {}),
        ...(config.appsScript.sheetName !== undefined
          ? { sheetName: config.appsScript.sheetName }
          : {}),
      },
      chunkSize:
        typeof config.chunkSize === 'number' && Number.isFinite(config.chunkSize) && config.chunkSize > 0
          ? Math.floor(config.chunkSize)
          : 50,
    };
    ls.setItem(LS_SYNC_CONFIG_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadScannerPrefs(): ScannerPrefs {
  const fallback = cloneDefaultScannerPrefs();
  const ls = getLocalStorage();
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(LS_SCANNER_PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ScannerPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    return {
      scanMode: parsed.scanMode === 'multi' ? 'multi' : 'field',
      confirmBeforeCommit:
        typeof parsed.confirmBeforeCommit === 'boolean'
          ? parsed.confirmBeforeCommit
          : fallback.confirmBeforeCommit,
      autoCommitOnComplete:
        typeof parsed.autoCommitOnComplete === 'boolean'
          ? parsed.autoCommitOnComplete
          : fallback.autoCommitOnComplete,
      filterByFieldType:
        typeof parsed.filterByFieldType === 'boolean'
          ? parsed.filterByFieldType
          : fallback.filterByFieldType,
      deduplicateMode: parsed.deduplicateMode === 'allow' ? 'allow' : 'warn',
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : fallback.soundEnabled,
      vibrateEnabled:
        typeof parsed.vibrateEnabled === 'boolean'
          ? parsed.vibrateEnabled
          : fallback.vibrateEnabled,
      autoSyncOnCommit:
        typeof parsed.autoSyncOnCommit === 'boolean'
          ? parsed.autoSyncOnCommit
          : fallback.autoSyncOnCommit,
      blockCameraDuplicates:
        typeof parsed.blockCameraDuplicates === 'boolean'
          ? parsed.blockCameraDuplicates
          : fallback.blockCameraDuplicates,
    };
  } catch {
    return fallback;
  }
}

export function saveScannerPrefs(prefs: ScannerPrefs): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(LS_SCANNER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

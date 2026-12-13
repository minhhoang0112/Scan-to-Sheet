export type CoreColumnKey = 'sn' | 'mac' | 'scannedAt';
export type PresetOptionalColumnKey = 'pn' | 'mn' | 'notes';
export type ColumnKey = CoreColumnKey | PresetOptionalColumnKey | (string & {});

export type ScanFieldType = 'sn' | 'mac' | 'pn' | 'mn' | 'upc' | 'notes' | 'custom' | 'unknown';

export interface ColumnConfig {
  key: ColumnKey;
  label: string;          // Display & Sheet/Export header (e.g., "Serial Number (SN)")
  enabled: boolean;       // Core columns ('sn', 'mac', 'scannedAt') always enabled
  required: boolean;      // true for 'sn', 'mac', 'scannedAt'
  order: number;          // Deterministic column order across UI, Sheets, CSV, XLSX
  scannable: boolean;     // Whether this column can be targeted in Field-by-Field mode
  fieldType: ScanFieldType;
  customPattern?: string; // Optional user RegExp source for auto-classifying custom fields
}

export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'error';

export interface ScanRecord {
  id: string;                             // UUID / crypto.randomUUID()
  sn: string;                             // Trimmed normalized SN (empty string if omitted until filled)
  mac: string;                            // Normalized MAC (e.g., uppercase 12-hex "906D627532F9" or formatted)
  scannedAt: string;                      // ISO-8601 timestamp (e.g., "2026-12-12T15:50:00.000Z")
  extras: Record<string, string>;         // Keyed by optional ColumnConfig.key (e.g., { pn, mn, notes })
  syncStatus: SyncStatus;
  syncError?: string;
  syncedAt?: string;
  sourceMode: 'field' | 'multi' | 'wedge' | 'manual';
  updatedAt: string;
}

export type ScanMode = 'field' | 'multi';
export type InputChannel = 'camera' | 'image' | 'wedge';

export type BarcodeSymbology =
  | 'CODE_128'
  | 'CODE_39'
  | 'CODE_93'
  | 'UPC_A'
  | 'UPC_E'
  | 'EAN_13'
  | 'EAN_8'
  | 'QR_CODE'
  | 'DATA_MATRIX'
  | 'UNKNOWN';

export interface BoundingBox {
  x: number;      // Normalized 0..1 relative to decoded frame width
  y: number;      // Normalized 0..1 relative to decoded frame height
  width: number;  // Normalized 0..1 relative to decoded frame width
  height: number; // Normalized 0..1 relative to decoded frame height
}

export interface DecodedCandidate {
  rawText: string;
  normalizedValue: string;
  symbology: BarcodeSymbology;
  fieldType: ScanFieldType;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  bounds?: BoundingBox;
  matchedColumnKey?: ColumnKey;
}

export interface ScanClassificationResult {
  candidates: DecodedCandidate[];
  assigned: {
    sn?: DecodedCandidate;
    mac?: DecodedCandidate;
    extras: Record<string, DecodedCandidate>;
  };
  ignored: DecodedCandidate[]; // e.g., UPC or unmapped codes rejected from SN/MAC
}

export type SyncMode = 'oauth' | 'apps_script';

export interface GoogleOAuthConfig {
  clientId: string;
  spreadsheetInput: string;   // Full Google Sheets URL or bare spreadsheetId
  spreadsheetId: string;      // Parsed ID
  spreadsheetTitle?: string;
  sheetName: string;          // Target tab name (default "Sheet1")
}

export interface AppsScriptConfig {
  webAppUrl: string;          // https://script.google.com/macros/s/.../exec
  spreadsheetInput?: string;  // Full Google Sheets URL or bare spreadsheetId (for Multi-Sheet Master Bridge)
  spreadsheetId?: string;     // Parsed spreadsheetId
  spreadsheetTitle?: string;  // Resolved spreadsheet title
  sheetName?: string;         // Optional target tab name sent in payload
}

export interface SyncConfig {
  mode: SyncMode;
  oauth: GoogleOAuthConfig;
  appsScript: AppsScriptConfig;
  chunkSize: number;          // Default 50 rows/request for safe partial-failure recovery
}

export interface SyncResult {
  mode: SyncMode;
  totalTargeted: number;
  syncedIds: string[];
  failedIds: string[];
  errorMessage?: string;
  timestamp: string;
}

export type ExportFormat = 'csv' | 'xlsx';

export interface ScannerPrefs {
  scanMode: ScanMode;
  confirmBeforeCommit: boolean;
  autoCommitOnComplete: boolean;
  filterByFieldType: boolean;
  deduplicateMode: 'warn' | 'allow';
  soundEnabled: boolean;
  vibrateEnabled: boolean;
  autoSyncOnCommit: boolean;
  blockCameraDuplicates: boolean;
}

export const DEFAULT_COLUMNS: ColumnConfig[] = [
  {
    key: 'sn',
    label: 'SN',
    enabled: true,
    required: true,
    order: 0,
    scannable: true,
    fieldType: 'sn',
  },
  {
    key: 'mac',
    label: 'MAC',
    enabled: true,
    required: true,
    order: 1,
    scannable: true,
    fieldType: 'mac',
  },
  {
    key: 'scannedAt',
    label: 'Timestamp',
    enabled: true,
    required: true,
    order: 2,
    scannable: false,
    fieldType: 'custom',
  },
  {
    key: 'pn',
    label: 'P/N',
    enabled: false,
    required: false,
    order: 3,
    scannable: true,
    fieldType: 'pn',
  },
  {
    key: 'mn',
    label: 'M/N',
    enabled: false,
    required: false,
    order: 4,
    scannable: true,
    fieldType: 'mn',
  },
  {
    key: 'notes',
    label: 'Notes',
    enabled: false,
    required: false,
    order: 5,
    scannable: false,
    fieldType: 'notes',
  },
];

export const DEFAULT_SCANNER_PREFS: ScannerPrefs = {
  scanMode: 'field',
  confirmBeforeCommit: false,
  autoCommitOnComplete: true,
  filterByFieldType: true,
  deduplicateMode: 'warn',
  soundEnabled: true,
  vibrateEnabled: true,
  autoSyncOnCommit: false,
  blockCameraDuplicates: true,
};

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  mode: 'oauth',
  oauth: {
    clientId: '',
    spreadsheetInput: '',
    spreadsheetId: '',
    sheetName: 'Sheet1',
  },
  appsScript: {
    webAppUrl: '',
    sheetName: 'Sheet1',
  },
  chunkSize: 50,
};

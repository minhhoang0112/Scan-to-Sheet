import type {
  ColumnConfig,
  GoogleOAuthConfig,
  ScanRecord,
  SyncResult,
} from '../types/scan';
import { getHeaders, recordsToRows } from './rowMapper';

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SESSION_EXPIRED_MESSAGE =
  'Google session expired (401) — sign in again to retry unsent rows';

export interface SpreadsheetMeta {
  title: string;
  sheetNames: string[];
}

export interface OAuthSyncParams {
  records: ScanRecord[];
  columns: ColumnConfig[];
  config: GoogleOAuthConfig;
  chunkSize: number;
  accessToken: string;
  allowHeaderMismatch?: boolean;
  onChunkSynced?: (syncedIds: string[]) => void | Promise<void>;
  onResolvedSheetName?: (sheetName: string, title?: string) => void;
  fetchImpl?: typeof fetch;
}

function formatA1SheetPrefix(sheetName: string): string {
  const safe = sheetName.replace(/'/g, "''");
  // Wrap in single quotes if it contains spaces or non-ASCII / punctuation (e.g. "Trang tính1")
  if (/[^a-zA-Z0-9_]/.test(sheetName)) {
    return `'${safe}'`;
  }
  return safe;
}

export type OAuthSyncResult = SyncResult & {
  authExpired?: boolean;
  headerMismatch?: {
    expected: string[];
    actual: string[];
  };
};

export function parseSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }

  const urlMatch = trimmed.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('/')) {
    return '';
  }

  if (/^[a-zA-Z0-9-_]+$/.test(trimmed)) {
    return trimmed;
  }

  return '';
}

async function readGoogleApiError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) {
      return `Google Sheets API error (HTTP ${res.status})`;
    }
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        return `Google Sheets API error (HTTP ${res.status}): ${parsed.error.message}`;
      }
    } catch {
      // Non-JSON response body
    }
    return `Google Sheets API error (HTTP ${res.status}): ${text.slice(0, 200)}`;
  } catch {
    return `Google Sheets API error (HTTP ${res.status})`;
  }
}

function headersEqual(expected: string[], actual: string[]): boolean {
  if (expected.length !== actual.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] !== actual[i]) {
      return false;
    }
  }
  return true;
}

export async function fetchSpreadsheetMeta(
  accessToken: string,
  spreadsheetId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SpreadsheetMeta> {
  if (!accessToken.trim()) {
    throw new Error(SESSION_EXPIRED_MESSAGE);
  }

  const parsedId = parseSpreadsheetId(spreadsheetId);
  if (!parsedId) {
    throw new Error('Invalid Google Spreadsheet ID or URL');
  }

  const url = `${SHEETS_API_BASE}/${encodeURIComponent(parsedId)}?fields=properties.title,sheets.properties.title`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    throw new Error(SESSION_EXPIRED_MESSAGE);
  }

  if (!res.ok) {
    throw new Error(await readGoogleApiError(res));
  }

  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };

  const title = data.properties?.title ?? '';
  const sheetNames = (data.sheets ?? [])
    .map((sheet) => sheet.properties?.title)
    .filter((name): name is string => Boolean(name));

  return { title, sheetNames };
}

export async function syncRecordsWithOAuth(
  params: OAuthSyncParams,
): Promise<OAuthSyncResult> {
  const {
    records,
    columns,
    config,
    chunkSize,
    accessToken,
    allowHeaderMismatch = false,
    onChunkSynced,
    onResolvedSheetName,
    fetchImpl = fetch,
  } = params;

  const timestamp = new Date().toISOString();
  const targeted = records.filter(
    (record) => record.syncStatus === 'pending' || record.syncStatus === 'error',
  );

  if (targeted.length === 0) {
    return {
      mode: 'oauth',
      totalTargeted: 0,
      syncedIds: [],
      failedIds: [],
      timestamp,
    };
  }

  const allTargetedIds = targeted.map((record) => record.id);

  if (!accessToken.trim()) {
    return {
      mode: 'oauth',
      totalTargeted: targeted.length,
      syncedIds: [],
      failedIds: allTargetedIds,
      authExpired: true,
      errorMessage: SESSION_EXPIRED_MESSAGE,
      timestamp,
    };
  }

  const spreadsheetId = parseSpreadsheetId(
    config.spreadsheetId || config.spreadsheetInput,
  );
  if (!spreadsheetId) {
    return {
      mode: 'oauth',
      totalTargeted: targeted.length,
      syncedIds: [],
      failedIds: allTargetedIds,
      errorMessage: 'Invalid or missing Google Spreadsheet ID',
      timestamp,
    };
  }

  let sheetName = config.sheetName?.trim() || 'Sheet1';
  let encodedSheetName = encodeURIComponent(formatA1SheetPrefix(sheetName));
  const encodedSpreadsheetId = encodeURIComponent(spreadsheetId);
  const headers = getHeaders(columns);
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  // Step 1: Check Row 1 headers (initialize if empty, or detect drift)
  // Auto-resolve real first tab (e.g. Vietnamese "Trang tính1") if default "Sheet1" returns 400 Unable to parse range
  try {
    let headerCheckUrl = `${SHEETS_API_BASE}/${encodedSpreadsheetId}/values/${encodedSheetName}!1:1`;
    let headerRes = await fetchImpl(headerCheckUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (headerRes.status === 400) {
      try {
        const meta = await fetchSpreadsheetMeta(accessToken, spreadsheetId, fetchImpl);
        if (meta.sheetNames.length > 0 && !meta.sheetNames.includes(sheetName)) {
          sheetName = meta.sheetNames[0];
          encodedSheetName = encodeURIComponent(formatA1SheetPrefix(sheetName));
          onResolvedSheetName?.(sheetName, meta.title);
          headerCheckUrl = `${SHEETS_API_BASE}/${encodedSpreadsheetId}/values/${encodedSheetName}!1:1`;
          headerRes = await fetchImpl(headerCheckUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          });
        }
      } catch {
        // Fall through to report original error cleanly
      }
    }

    if (headerRes.status === 401) {
      return {
        mode: 'oauth',
        totalTargeted: targeted.length,
        syncedIds: [],
        failedIds: allTargetedIds,
        authExpired: true,
        errorMessage: SESSION_EXPIRED_MESSAGE,
        timestamp,
      };
    }

    if (!headerRes.ok) {
      return {
        mode: 'oauth',
        totalTargeted: targeted.length,
        syncedIds: [],
        failedIds: allTargetedIds,
        errorMessage: await readGoogleApiError(headerRes),
        timestamp,
      };
    }

    const headerData = (await headerRes.json()) as {
      values?: unknown[][];
    };
    const rawFirstRow = headerData.values?.[0];
    const hasNonEmptyHeader =
      Array.isArray(rawFirstRow) &&
      rawFirstRow.some((cell) => String(cell ?? '').trim() !== '');

    if (!hasNonEmptyHeader) {
      if (headers.length > 0) {
        const initHeaderUrl = `${SHEETS_API_BASE}/${encodedSpreadsheetId}/values/${encodedSheetName}!A1?valueInputOption=RAW`;
        const initRes = await fetchImpl(initHeaderUrl, {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify({
            values: [headers],
          }),
        });

        if (initRes.status === 401) {
          return {
            mode: 'oauth',
            totalTargeted: targeted.length,
            syncedIds: [],
            failedIds: allTargetedIds,
            authExpired: true,
            errorMessage: SESSION_EXPIRED_MESSAGE,
            timestamp,
          };
        }

        if (!initRes.ok) {
          return {
            mode: 'oauth',
            totalTargeted: targeted.length,
            syncedIds: [],
            failedIds: allTargetedIds,
            errorMessage: await readGoogleApiError(initRes),
            timestamp,
          };
        }
      }
    } else if (!allowHeaderMismatch) {
      const actual = rawFirstRow.map((cell) => String(cell ?? ''));
      if (!headersEqual(headers, actual)) {
        return {
          mode: 'oauth',
          totalTargeted: targeted.length,
          syncedIds: [],
          failedIds: allTargetedIds,
          headerMismatch: {
            expected: headers,
            actual,
          },
          errorMessage: `Sheet header mismatch on "${sheetName}": expected [${headers.join(', ')}] but found [${actual.join(', ')}]. Update sheet headers or columns before syncing.`,
          timestamp,
        };
      }
    }
  } catch (err) {
    return {
      mode: 'oauth',
      totalTargeted: targeted.length,
      syncedIds: [],
      failedIds: allTargetedIds,
      errorMessage:
        err instanceof Error ? err.message : 'Network error checking sheet headers',
      timestamp,
    };
  }

  // Step 2: Chunked append for partial failure recovery
  const safeChunkSize = Math.max(1, Math.floor(chunkSize || 50));
  const syncedIds: string[] = [];
  const appendUrl = `${SHEETS_API_BASE}/${encodedSpreadsheetId}/values/${encodedSheetName}!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;

  for (let i = 0; i < targeted.length; i += safeChunkSize) {
    const chunk = targeted.slice(i, i + safeChunkSize);
    const chunkIds = chunk.map((record) => record.id);
    const chunkRows = recordsToRows(chunk, columns);
    const remainingIds = targeted.slice(i).map((record) => record.id);

    try {
      const appendRes = await fetchImpl(appendUrl, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          majorDimension: 'ROWS',
          values: chunkRows,
        }),
      });

      if (appendRes.status === 401) {
        return {
          mode: 'oauth',
          totalTargeted: targeted.length,
          syncedIds,
          failedIds: remainingIds,
          authExpired: true,
          errorMessage: SESSION_EXPIRED_MESSAGE,
          timestamp: new Date().toISOString(),
        };
      }

      if (!appendRes.ok) {
        return {
          mode: 'oauth',
          totalTargeted: targeted.length,
          syncedIds,
          failedIds: remainingIds,
          errorMessage: await readGoogleApiError(appendRes),
          timestamp: new Date().toISOString(),
        };
      }

      syncedIds.push(...chunkIds);
      await onChunkSynced?.(chunkIds);
    } catch (err) {
      return {
        mode: 'oauth',
        totalTargeted: targeted.length,
        syncedIds,
        failedIds: remainingIds,
        errorMessage:
          err instanceof Error ? err.message : 'Network error appending rows',
        timestamp: new Date().toISOString(),
      };
    }
  }

  return {
    mode: 'oauth',
    totalTargeted: targeted.length,
    syncedIds,
    failedIds: [],
    timestamp: new Date().toISOString(),
  };
}

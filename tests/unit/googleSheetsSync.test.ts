import { describe, expect, it, vi } from 'vitest';
import {
  fetchSpreadsheetMeta,
  parseSpreadsheetId,
  syncRecordsWithOAuth,
} from '../../src/services/googleSheetsOAuth';
import {
  syncRecordsWithAppsScript,
  validateAppsScriptUrl,
} from '../../src/services/appsScriptSync';
import { APPS_SCRIPT_TEMPLATE } from '../../src/constants/appsScriptTemplate';
import {
  DEFAULT_COLUMNS,
  type ColumnConfig,
  type GoogleOAuthConfig,
  type ScanRecord,
} from '../../src/types/scan';

function makeRecord(index: number, overrides: Partial<ScanRecord> = {}): ScanRecord {
  const padded = String(index).padStart(4, '0');
  return {
    id: `id-${padded}`,
    sn: `WBCG01LC${padded}`,
    mac: `906D6275${padded}`,
    scannedAt: `2026-12-12T12:00:${String(index % 60).padStart(2, '0')}.000Z`,
    extras: {
      pn: `A90-${padded}`,
      mn: 'MT11-HW',
      notes: `Note ${padded}`,
    },
    syncStatus: 'pending',
    sourceMode: 'multi',
    updatedAt: '2026-12-12T12:00:00.000Z',
    ...overrides,
  };
}

function getEnabledColumns(): ColumnConfig[] {
  return DEFAULT_COLUMNS.map((col) =>
    col.key === 'pn' || col.key === 'mn' || col.key === 'notes'
      ? { ...col, enabled: true }
      : { ...col },
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('M3 Google Sheets OAuth Sync', () => {
  const oauthConfig: GoogleOAuthConfig = {
    clientId: 'test-client-id',
    spreadsheetInput:
      'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0',
    spreadsheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
    sheetName: 'Device Scan',
  };

  it('parses spreadsheet IDs from full Google Sheets URLs and bare IDs', () => {
    expect(
      parseSpreadsheetId(
        'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?usp=sharing',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(parseSpreadsheetId('  1AbC_dEf-12345  ')).toBe('1AbC_dEf-12345');
    expect(parseSpreadsheetId('https://example.com/not-a-sheet')).toBe('');
    expect(parseSpreadsheetId('')).toBe('');
  });

  it('fetches spreadsheet metadata and handles 401 expiry', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        properties: { title: 'Warehouse Inventory' },
        sheets: [{ properties: { title: 'Sheet1' } }, { properties: { title: 'Device Scan' } }],
      }),
    );

    const meta = await fetchSpreadsheetMeta(
      'valid-token',
      oauthConfig.spreadsheetInput,
      fetchMock,
    );
    expect(meta).toEqual({
      title: 'Warehouse Inventory',
      sheetNames: ['Sheet1', 'Device Scan'],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        'https://sheets.googleapis.com/v4/spreadsheets/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms?fields=properties.title,sheets.properties.title',
      ),
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer valid-token' },
      }),
    );

    const expiredFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Invalid Credentials' } }, 401));
    await expect(
      fetchSpreadsheetMeta('expired-token', oauthConfig.spreadsheetId, expiredFetch),
    ).rejects.toThrow(/401/);
  });

  it('initializes empty Row 1 headers with PUT !A1 and chunks 120 pending rows at chunkSize 50', async () => {
    const columns = getEnabledColumns();
    const pending120 = Array.from({ length: 120 }, (_, i) => makeRecord(i + 1));
    const alreadySynced5 = Array.from({ length: 5 }, (_, i) =>
      makeRecord(200 + i, { syncStatus: 'synced' }),
    );
    const allRecords = [...alreadySynced5, ...pending120];

    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (method === 'GET' && url.includes('!1:1')) {
        return jsonResponse({ range: "'Device Scan'!1:1" });
      }
      if (method === 'PUT' && url.includes('!A1?valueInputOption=RAW')) {
        return jsonResponse({ updatedRows: 1 });
      }
      if (method === 'POST' && url.includes('!A1:append')) {
        return jsonResponse({ updates: { updatedRows: body.values.length } });
      }
      return jsonResponse({}, 404);
    });

    const chunkNotifications: string[][] = [];
    const result = await syncRecordsWithOAuth({
      records: allRecords,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'token-ok',
      onChunkSynced: (ids) => {
        chunkNotifications.push(ids);
      },
      fetchImpl: fetchMock,
    });

    expect(result.totalTargeted).toBe(120);
    expect(result.syncedIds).toHaveLength(120);
    expect(result.failedIds).toHaveLength(0);
    expect(result.authExpired).toBeUndefined();
    expect(result.headerMismatch).toBeUndefined();

    // 1 GET (!1:1) + 1 PUT (!A1) + 3 POST (:append of 50, 50, 20)
    expect(calls).toHaveLength(5);
    expect(calls[1].method).toBe('PUT');
    expect(calls[1].url).toContain('valueInputOption=RAW');
    expect(calls[1].body).toEqual({
      values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']],
    });

    const appendCalls = calls.slice(2);
    expect(appendCalls.map((c) => (c.body as { values: string[][] }).values.length)).toEqual([
      50, 50, 20,
    ]);
    for (const call of appendCalls) {
      expect(call.url).toContain('valueInputOption=RAW');
      expect(call.url).toContain('insertDataOption=INSERT_ROWS');
      expect((call.body as { majorDimension: string }).majorDimension).toBe('ROWS');
    }

    expect(chunkNotifications.map((c) => c.length)).toEqual([50, 50, 20]);
  });

  it('guards against header drift unless allowHeaderMismatch is true', async () => {
    const columns = getEnabledColumns();
    const records = [makeRecord(1)];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return jsonResponse({ values: [['SN', 'MAC', 'Timestamp']] });
      }
      if (init?.method === 'POST') {
        return jsonResponse({ updates: { updatedRows: 1 } });
      }
      return jsonResponse({}, 404);
    });

    const blocked = await syncRecordsWithOAuth({
      records,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'token-ok',
      fetchImpl: fetchMock,
    });

    expect(blocked.syncedIds).toEqual([]);
    expect(blocked.failedIds).toEqual(['id-0001']);
    expect(blocked.headerMismatch).toEqual({
      expected: ['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes'],
      actual: ['SN', 'MAC', 'Timestamp'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const allowed = await syncRecordsWithOAuth({
      records,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'token-ok',
      allowHeaderMismatch: true,
      fetchImpl: fetchMock,
    });

    expect(allowed.syncedIds).toEqual(['id-0001']);
    expect(allowed.failedIds).toEqual([]);
  });

  it('recovers cleanly from mid-batch 500 and 401 failures without duplicating synced rows', async () => {
    const columns = getEnabledColumns();
    let records = Array.from({ length: 120 }, (_, i) => makeRecord(i + 1));

    // Case A: Chunk 2 returns HTTP 500
    let appendCount = 0;
    const fetchFail500 = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return jsonResponse({ values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']] });
      }
      if (init?.method === 'POST' && url.includes(':append')) {
        appendCount += 1;
        if (appendCount === 2) {
          return jsonResponse({ error: { message: 'Backend transient error' } }, 500);
        }
        return jsonResponse({ updates: { updatedRows: 50 } });
      }
      return jsonResponse({}, 404);
    });

    const partial500 = await syncRecordsWithOAuth({
      records,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'token-1',
      fetchImpl: fetchFail500,
    });

    expect(partial500.syncedIds).toHaveLength(50);
    expect(partial500.failedIds).toHaveLength(70);
    expect(partial500.authExpired).toBeUndefined();
    expect(partial500.errorMessage).toContain('500');

    // Mark chunk 1 synced and chunks 2+3 error, then retry
    const syncedSet = new Set(partial500.syncedIds);
    records = records.map((r) =>
      syncedSet.has(r.id) ? { ...r, syncStatus: 'synced' } : { ...r, syncStatus: 'error' },
    );

    const sentRetryBatches: string[][] = [];
    const fetchRetryOk = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return jsonResponse({ values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']] });
      }
      if (init?.method === 'POST' && url.includes(':append')) {
        const body = JSON.parse(String(init.body)) as { values: string[][] };
        sentRetryBatches.push(body.values.map((row) => row[0]));
        return jsonResponse({ updates: { updatedRows: body.values.length } });
      }
      return jsonResponse({}, 404);
    });

    const retryResult = await syncRecordsWithOAuth({
      records,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'token-1',
      fetchImpl: fetchRetryOk,
    });

    expect(retryResult.totalTargeted).toBe(70);
    expect(retryResult.syncedIds).toHaveLength(70);
    expect(retryResult.failedIds).toHaveLength(0);
    expect(sentRetryBatches.map((b) => b.length)).toEqual([50, 20]);
    expect(sentRetryBatches[0][0]).toBe('WBCG01LC0051');
    expect(sentRetryBatches[1][19]).toBe('WBCG01LC0120');

    // Case B: Chunk 2 returns HTTP 401
    let freshRecords = Array.from({ length: 120 }, (_, i) => makeRecord(i + 1));
    let append401Count = 0;
    const fetchFail401 = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return jsonResponse({ values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']] });
      }
      if (init?.method === 'POST' && url.includes(':append')) {
        append401Count += 1;
        if (append401Count === 2) {
          return jsonResponse({ error: { message: 'Token expired' } }, 401);
        }
        return jsonResponse({ updates: { updatedRows: 50 } });
      }
      return jsonResponse({}, 404);
    });

    const partial401 = await syncRecordsWithOAuth({
      records: freshRecords,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'expiring-token',
      fetchImpl: fetchFail401,
    });

    expect(partial401.authExpired).toBe(true);
    expect(partial401.syncedIds).toHaveLength(50);
    expect(partial401.failedIds).toHaveLength(70);

    const synced401Set = new Set(partial401.syncedIds);
    freshRecords = freshRecords.map((r) =>
      synced401Set.has(r.id) ? { ...r, syncStatus: 'synced' } : { ...r, syncStatus: 'error' },
    );

    const retry401 = await syncRecordsWithOAuth({
      records: freshRecords,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'refreshed-token',
      fetchImpl: fetchRetryOk,
    });

    expect(retry401.totalTargeted).toBe(70);
    expect(retry401.syncedIds).toHaveLength(70);
    expect(retry401.failedIds).toHaveLength(0);
  });
});

describe('M3 Apps Script Bridge Sync', () => {
  const scriptUrl = 'https://script.google.com/macros/s/AKfycbzTestDeployment/exec';

  it('validates Apps Script Web App URLs safely', () => {
    expect(validateAppsScriptUrl(scriptUrl)).toBe(true);
    expect(validateAppsScriptUrl('http://localhost:8787/exec')).toBe(true);
    expect(validateAppsScriptUrl('http://127.0.0.1:4173/bridge')).toBe(true);
    expect(validateAppsScriptUrl('http://script.google.com/macros/s/abc/exec')).toBe(false);
    expect(validateAppsScriptUrl('javascript:alert(1)')).toBe(false);
    expect(validateAppsScriptUrl('')).toBe(false);
  });

  it('sends text/plain JSON payload with headers, rows, and records', async () => {
    const columns = getEnabledColumns();
    const records = [makeRecord(1), makeRecord(2)];

    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | undefined;

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedHeaders = init?.headers;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({ ok: true, appendedCount: 2 });
    });

    const result = await syncRecordsWithAppsScript({
      records,
      columns,
      config: { webAppUrl: scriptUrl, sheetName: 'Scanned' },
      chunkSize: 50,
      fetchImpl: fetchMock,
    });

    expect(result.syncedIds).toEqual(['id-0001', 'id-0002']);
    expect(result.failedIds).toEqual([]);
    expect(capturedHeaders).toEqual({ 'Content-Type': 'text/plain;charset=utf-8' });
    expect(capturedBody).toMatchObject({
      action: 'appendRows',
      sheetName: 'Scanned',
      headers: ['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes'],
    });
    expect((capturedBody?.rows as string[][]).length).toBe(2);
    expect((capturedBody?.records as Array<{ id: string }>).length).toBe(2);
  });

  it('reports actionable deployment permission error on 200 OK HTML login page', async () => {
    const columns = getEnabledColumns();
    const records = [makeRecord(1), makeRecord(2)];

    const fetchHtml = vi.fn<typeof fetch>(
      async () =>
        new Response('<!DOCTYPE html><html><title>Sign in - Google Accounts</title></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
    );

    const result = await syncRecordsWithAppsScript({
      records,
      columns,
      config: { webAppUrl: scriptUrl },
      chunkSize: 50,
      fetchImpl: fetchHtml,
    });

    expect(result.syncedIds).toEqual([]);
    expect(result.failedIds).toEqual(['id-0001', 'id-0002']);
    expect(result.errorMessage).toContain("'Anyone' access");
  });

  it('handles mid-batch chunk failure for 120 rows and retries only unsent rows without duplicates', async () => {
    const columns = getEnabledColumns();
    let records = Array.from({ length: 120 }, (_, i) => makeRecord(i + 1));

    let callIndex = 0;
    const fetchPartial = vi.fn<typeof fetch>(async (_input, init) => {
      callIndex += 1;
      const body = JSON.parse(String(init?.body)) as { rows: string[][] };
      if (callIndex === 2) {
        return jsonResponse({ ok: false, error: 'Quota exceeded on chunk 2' });
      }
      return jsonResponse({ ok: true, appendedCount: body.rows.length });
    });

    const partial = await syncRecordsWithAppsScript({
      records,
      columns,
      config: { webAppUrl: scriptUrl, sheetName: 'Batch' },
      chunkSize: 50,
      fetchImpl: fetchPartial,
    });

    expect(partial.syncedIds).toHaveLength(50);
    expect(partial.failedIds).toHaveLength(70);
    expect(partial.errorMessage).toContain('Quota exceeded on chunk 2');

    const syncedSet = new Set(partial.syncedIds);
    records = records.map((r) =>
      syncedSet.has(r.id) ? { ...r, syncStatus: 'synced' } : { ...r, syncStatus: 'error' },
    );

    const retriedIds: string[] = [];
    const fetchRetry = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        records: Array<{ id: string }>;
        rows: string[][];
      };
      retriedIds.push(...body.records.map((r) => r.id));
      return jsonResponse({ ok: true, appendedCount: body.rows.length });
    });

    const retry = await syncRecordsWithAppsScript({
      records,
      columns,
      config: { webAppUrl: scriptUrl, sheetName: 'Batch' },
      chunkSize: 50,
      fetchImpl: fetchRetry,
    });

    expect(retry.totalTargeted).toBe(70);
    expect(retry.syncedIds).toHaveLength(70);
    expect(retry.failedIds).toHaveLength(0);
    expect(retriedIds).toHaveLength(70);
    expect(retriedIds[0]).toBe('id-0051');
    expect(retriedIds[69]).toBe('id-0120');
    // Ensure zero overlap with already-synced chunk 1
    expect(retriedIds.some((id) => syncedSet.has(id))).toBe(false);
  });

  it('provides a complete copyable Apps Script template with plain-text formatting', () => {
    expect(APPS_SCRIPT_TEMPLATE).toContain('function doPost(e)');
    expect(APPS_SCRIPT_TEMPLATE).toContain("setNumberFormat('@')");
    expect(APPS_SCRIPT_TEMPLATE).toContain('ContentService.MimeType.JSON');
  });
});

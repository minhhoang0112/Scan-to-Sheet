import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import App from '../../src/App';
import { SyncExportModal } from '../../src/components/SyncExportModal';
import { useBatchRecords } from '../../src/hooks/useBatchRecords';
import {
  syncRecordsWithAppsScript,
  validateAppsScriptUrl,
} from '../../src/services/appsScriptSync';
import {
  classifyCandidates,
  classifySingleCandidate,
  isCandidateCompatibleWithField,
  isValidGtinCheckDigit,
  normalizeMac,
} from '../../src/services/barcodeClassifier';
import { decodeImagePixels } from '../../src/services/barcodeDecoder';
import { buildCsvContent, buildXlsxBuffer } from '../../src/services/exportService';
import {
  parseSpreadsheetId,
  syncRecordsWithOAuth,
} from '../../src/services/googleSheetsOAuth';
import { getHeaders, recordsToRows } from '../../src/services/rowMapper';
import {
  clearAllRecords,
  deleteRecord,
  loadRecords,
  saveRecord,
  saveRecords,
} from '../../src/services/storage';
import {
  DEFAULT_COLUMNS,
  DEFAULT_SYNC_CONFIG,
  type ColumnConfig,
  type GoogleOAuthConfig,
  type ScanRecord,
} from '../../src/types/scan';
import {
  generateReferenceLabel1,
  generateReferenceLabel2,
  generateStackedBarcodeLabel,
  renderSingleBarcodePng,
  decodePngToRgba,
} from '../fixtures/barcodeFixtures';

function getColumnsWithOptionalEnabled(): ColumnConfig[] {
  return DEFAULT_COLUMNS.map((col) =>
    col.key === 'pn' || col.key === 'mn' || col.key === 'notes'
      ? { ...col, enabled: true }
      : { ...col },
  );
}

function makeBatchRecord(index: number, overrides: Partial<ScanRecord> = {}): ScanRecord {
  const padded = String(index).padStart(4, '0');
  const sec = String(index % 60).padStart(2, '0');
  const min = String(Math.floor(index / 60) % 60).padStart(2, '0');
  const hr = String(Math.floor(index / 3600) % 24).padStart(2, '0');
  return {
    id: `stress-${padded}`,
    sn: `WBCG01LC${padded}`,
    mac: `906D6275${padded}`,
    scannedAt: `2026-12-12T${hr}:${min}:${sec}.000Z`,
    extras: {
      pn: `A90-${padded}`,
      mn: 'MT11-HW',
      notes: `Unit ${padded}`,
    },
    syncStatus: 'pending',
    sourceMode: 'multi',
    updatedAt: `2026-12-12T${hr}:${min}:${sec}.000Z`,
    ...overrides,
  };
}

function applyBoxBlur3x3(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const idx = (ny * width + nx) * 4;
          r += rgba[idx];
          g += rgba[idx + 1];
          b += rgba[idx + 2];
          count++;
        }
      }
      const dst = (y * width + x) * 4;
      out[dst] = Math.round(r / count);
      out[dst + 1] = Math.round(g / count);
      out[dst + 2] = Math.round(b / count);
      out[dst + 3] = 255;
    }
  }
  return out;
}

function rotateRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  angleDeg: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  out.fill(255);
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const sx = Math.round(dx * cos + dy * sin + cx);
      const sy = Math.round(-dx * sin + dy * cos + cy);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        const srcIdx = (sy * width + sx) * 4;
        const dstIdx = (y * width + x) * 4;
        out[dstIdx] = rgba[srcIdx];
        out[dstIdx + 1] = rgba[srcIdx + 1];
        out[dstIdx + 2] = rgba[srcIdx + 2];
        out[dstIdx + 3] = rgba[srcIdx + 3];
      }
    }
  }
  return out;
}

function applyCardboardContrast(rgba: Uint8ClampedArray): Uint8ClampedArray {
  // Simulate brown cardboard background (~#A88864) and dark charcoal bars (~#26201A)
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
    const t = lum / 255;
    out[i] = Math.round(38 + t * (172 - 38));
    out[i + 1] = Math.round(32 + t * (140 - 32));
    out[i + 2] = Math.round(26 + t * (102 - 26));
    out[i + 3] = 255;
  }
  return out;
}

describe('Challenger Probe 1: Closely Spaced & Challenging Barcode Decoder', () => {
  it('decodes Reference Label 2 with tight 8px and 12px gaps', async () => {
    for (const gapY of [12, 8]) {
      const label = await generateReferenceLabel2({ gapY, marginY: 10, marginX: 14 });
      const decoded = await decodeImagePixels(label.rgba, label.width, label.height, {
        mode: 'multi',
        useNativeDetector: false,
      });
      const texts = decoded.map((d) => d.rawText);
      expect(texts, `gapY=${gapY}`).toEqual(
        expect.arrayContaining(['WBCG01LC75TC', '906D627532F9']),
      );
    }
  }, 30000);

  it('decodes Reference Label 1 with tight 8px gap and smaller scale=2', async () => {
    const tightLabel1 = await generateStackedBarcodeLabel(
      [
        { bcid: 'code128', text: 'Q3CE-C2GD-FJKB', scale: 2, height: 10 },
        { bcid: 'code128', text: 'A90-84400', scale: 2, height: 10 },
        { bcid: 'code128', text: 'MT11-HW', scale: 2, height: 10 },
        { bcid: 'upca', text: '810979018193', scale: 2, height: 12 },
      ],
      { gapY: 8, marginX: 14, marginY: 12 },
    );

    const decoded = await decodeImagePixels(
      tightLabel1.rgba,
      tightLabel1.width,
      tightLabel1.height,
      { mode: 'multi', useNativeDetector: false },
    );
    const texts = decoded.map((d) => d.rawText);
    expect(texts).toEqual(
      expect.arrayContaining(['Q3CE-C2GD-FJKB', 'A90-84400', 'MT11-HW', '810979018193']),
    );
  }, 30000);

  it('decodes mixed Code 39 + Code 128 + EAN-13 stacked labels with horizontal shifts', async () => {
    const mixed = await generateStackedBarcodeLabel(
      [
        { bcid: 'code39', text: 'Q3CE-C2GD-FJKB', scale: 2, height: 11, includetext: false },
        { bcid: 'code39', text: 'MT11-HW', scale: 2, height: 11, includetext: false },
        { bcid: 'code128', text: '906D627532F9', scale: 2, height: 11, includetext: false },
        { bcid: 'ean13', text: '4901234567894', scale: 2, height: 12, includetext: false },
      ],
      { gapY: 10, marginX: 16, marginY: 12, align: 'center' },
    );

    const decoded = await decodeImagePixels(mixed.rgba, mixed.width, mixed.height, {
      mode: 'multi',
      useNativeDetector: false,
    });
    const texts = decoded.map((d) => d.rawText);
    expect(texts).toEqual(
      expect.arrayContaining(['Q3CE-C2GD-FJKB', 'MT11-HW', '906D627532F9', '4901234567894']),
    );
  }, 30000);

  it('decodes slightly blurred, low-contrast cardboard, and 2-degree tilted stacked labels', async () => {
    const label2 = await generateReferenceLabel2({ gapY: 14 });
    const blurred = applyBoxBlur3x3(label2.rgba, label2.width, label2.height);
    const cardboard = applyCardboardContrast(blurred);
    const tilted = rotateRgba(cardboard, label2.width, label2.height, 2);

    const decoded = await decodeImagePixels(tilted, label2.width, label2.height, {
      mode: 'multi',
      useNativeDetector: false,
    });
    const texts = decoded.map((d) => d.rawText);
    expect(texts).toEqual(
      expect.arrayContaining(['WBCG01LC75TC', '906D627532F9']),
    );
  }, 30000);

  it('decodes a label embedded in the center 50% of a cluttered frame (like real box photo)', async () => {
    const label1 = await generateReferenceLabel1({ gapY: 14, marginX: 12, marginY: 12 });
    const frameW = label1.width * 2;
    const frameH = Math.round(label1.height * 1.8);
    const frame = new Uint8ClampedArray(frameW * frameH * 4);
    // Simulate bright desk surround (luminance ~230) with dark left/right borders
    for (let y = 0; y < frameH; y++) {
      for (let x = 0; x < frameW; x++) {
        const idx = (y * frameW + x) * 4;
        const isDarkMonitor = x < frameW * 0.15 || y < frameH * 0.15;
        const v = isDarkMonitor ? 45 : 225;
        frame[idx] = v;
        frame[idx + 1] = v;
        frame[idx + 2] = v;
        frame[idx + 3] = 255;
      }
    }
    const cardboardLabel = applyCardboardContrast(label1.rgba);
    const offsetX = Math.floor((frameW - label1.width) / 2);
    const offsetY = Math.floor((frameH - label1.height) / 2);
    for (let y = 0; y < label1.height; y++) {
      const srcStart = y * label1.width * 4;
      const dstStart = ((offsetY + y) * frameW + offsetX) * 4;
      frame.set(cardboardLabel.subarray(srcStart, srcStart + label1.width * 4), dstStart);
    }

    const decoded = await decodeImagePixels(frame, frameW, frameH, {
      mode: 'multi',
      useNativeDetector: false,
    });
    expect(decoded.map((d) => d.rawText)).toEqual(
      expect.arrayContaining(['Q3CE-C2GD-FJKB', 'A90-84400', 'MT11-HW', '810979018193']),
    );
    for (const item of decoded) {
      expect(item.bounds).toBeDefined();
      const b = item.bounds!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.width).toBeGreaterThan(0);
      expect(b.height).toBeGreaterThan(0);
      expect(b.x + b.width).toBeLessThanOrEqual(1 + 1e-9);
      expect(b.y + b.height).toBeLessThanOrEqual(1 + 1e-9);
    }
  }, 30000);

  it('clamps bounds within [0..1] after -4 degree rotation fallback', async () => {
    const label2 = await generateReferenceLabel2({ gapY: 14 });
    const blurred = applyBoxBlur3x3(label2.rgba, label2.width, label2.height);
    const cardboard = applyCardboardContrast(blurred);
    const tilted = rotateRgba(cardboard, label2.width, label2.height, -4);

    const decoded = await decodeImagePixels(tilted, label2.width, label2.height, {
      mode: 'multi',
      useNativeDetector: false,
    });
    expect(decoded.map((d) => d.rawText)).toEqual(
      expect.arrayContaining(['WBCG01LC75TC', '906D627532F9']),
    );
    for (const item of decoded) {
      expect(item.bounds).toBeDefined();
      const b = item.bounds!;
      expect(Number.isFinite(b.x)).toBe(true);
      expect(Number.isFinite(b.y)).toBe(true);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.width).toBeGreaterThan(0);
      expect(b.height).toBeGreaterThan(0);
      expect(b.x + b.width).toBeLessThanOrEqual(1 + 1e-9);
      expect(b.y + b.height).toBeLessThanOrEqual(1 + 1e-9);
    }
  }, 30000);
});

describe('Challenger Probe 2: Classifier Boundary & Collision Probes', () => {
  it('handles 12-digit all-numeric MACs across GTIN-valid/invalid and symbologies', () => {
    // 123456789012 has valid GTIN-12 check digit (98 % 10 = 8 -> 10-8 = 2)
    expect(isValidGtinCheckDigit('123456789012')).toBe(true);
    expect(isValidGtinCheckDigit('906062753209')).toBe(false);

    // GTIN-valid numeric MAC in CODE_128 -> MAC (medium), NOT UPC
    expect(classifySingleCandidate('123456789012', 'CODE_128', DEFAULT_COLUMNS)).toMatchObject({
      fieldType: 'mac',
      confidence: 'medium',
      normalizedValue: '123456789012',
    });

    // GTIN-valid numeric string in UNKNOWN wedge -> UPC (high) even when targeting MAC
    expect(
      classifySingleCandidate('123456789012', 'UNKNOWN', DEFAULT_COLUMNS, {
        targetField: 'mac',
      }),
    ).toMatchObject({
      fieldType: 'upc',
      confidence: 'high',
      normalizedValue: '123456789012',
    });

    // Prefixed MAC with valid GTIN digits -> MAC (high)
    expect(classifySingleCandidate('MAC: 123456789012', 'UNKNOWN', DEFAULT_COLUMNS)).toMatchObject({
      fieldType: 'mac',
      confidence: 'high',
      normalizedValue: '123456789012',
    });

    // GTIN-invalid 12-digit numeric MAC in CODE_39 -> should NOT become SN
    const code39NumericMac = classifySingleCandidate(
      '906062753209',
      'CODE_39',
      DEFAULT_COLUMNS,
    );
    expect(code39NumericMac.fieldType).not.toBe('sn');
  });

  it('probes ambiguous SNs, P/Ns, M/Ns, whitespace, lowercase, and control characters', () => {
    const cols = getColumnsWithOptionalEnabled();

    // Known M/N patterns
    expect(classifySingleCandidate('MT11-HW', 'CODE_128', cols).fieldType).toBe('mn');
    expect(classifySingleCandidate('MS120-8-HW', 'CODE_128', cols).fieldType).toBe('mn');
    expect(classifySingleCandidate('MS120-24P-HW', 'CODE_128', cols).fieldType).toBe('mn');

    // Known P/N patterns vs SN
    expect(classifySingleCandidate('A90-84400', 'CODE_128', cols).fieldType).toBe('pn');
    expect(classifySingleCandidate('MA-PWR-30W', 'CODE_128', cols).fieldType).toBe('pn');
    expect(classifySingleCandidate('Q3CE-C2GD-FJKB', 'CODE_128', cols).fieldType).toBe('sn');

    // 10-digit and 11-digit numeric SNs (not 12-digit MAC, not 8/12/13/14 GTIN)
    expect(classifySingleCandidate('1234567890', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'sn',
      confidence: 'high',
    });
    expect(classifySingleCandidate('12345678901', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'sn',
      confidence: 'high',
    });

    // Lowercase and whitespace-padded prefixed scans
    expect(
      classifySingleCandidate('  s/n (n/s) :  q3ce-c2gd-fjkb \r\n', 'UNKNOWN', cols),
    ).toMatchObject({
      fieldType: 'sn',
      normalizedValue: 'q3ce-c2gd-fjkb',
      confidence: 'high',
    });
    expect(
      classifySingleCandidate('\tmac(esn)=90:6d:62:75:32:f9\n', 'UNKNOWN', cols),
    ).toMatchObject({
      fieldType: 'mac',
      normalizedValue: '906D627532F9',
      confidence: 'high',
    });

    // Empty / whitespace-only / empty-after-prefix must not match SN/MAC
    expect(classifySingleCandidate('   \t\r\n  ', 'UNKNOWN', cols).fieldType).toBe('unknown');
    expect(classifySingleCandidate('S/N:   ', 'UNKNOWN', cols).fieldType).toBe('unknown');

    // Non-hex MAC separator formats
    expect(normalizeMac('906d.6275.32f9')).toBe('906D627532F9');
    expect(normalizeMac('90-6d-62-75-32-f9')).toBe('906D627532F9');
  });

  it('does not crash on invalid customPattern regexes and routes valid custom regexes', () => {
    const customCols: ColumnConfig[] = [
      ...DEFAULT_COLUMNS,
      {
        key: 'bad_regex',
        label: 'Broken Regex',
        enabled: true,
        required: false,
        order: 6,
        scannable: true,
        fieldType: 'custom',
        customPattern: '[unclosed(group',
      },
      {
        key: 'asset_tag',
        label: 'Asset Tag',
        enabled: true,
        required: false,
        order: 7,
        scannable: true,
        fieldType: 'custom',
        customPattern: '^ASSET-\\d{4,6}$',
      },
    ];

    expect(() =>
      classifySingleCandidate('ASSET-12345', 'CODE_128', customCols),
    ).not.toThrow();

    const assetCand = classifySingleCandidate('ASSET-12345', 'CODE_128', customCols);
    expect(assetCand).toMatchObject({
      fieldType: 'custom',
      matchedColumnKey: 'asset_tag',
      confidence: 'high',
    });

    const brokenCol = customCols.find((c) => c.key === 'bad_regex')!;
    expect(() => isCandidateCompatibleWithField(assetCand, brokenCol)).not.toThrow();
    expect(isCandidateCompatibleWithField(assetCand, brokenCol)).toBe(false);
  });
});

describe('Challenger Probe 3: Scale (500-1000 rows) & Partial-Failure Recovery Stress', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists, maps, exports CSV & XLSX cleanly for 1000 device records', async () => {
    const columns: ColumnConfig[] = [
      ...getColumnsWithOptionalEnabled(),
      {
        key: 'rack',
        label: 'Rack',
        enabled: true,
        required: false,
        order: 6,
        scannable: false,
        fieldType: 'custom',
      },
    ];

    const records: ScanRecord[] = Array.from({ length: 1000 }, (_, i) =>
      makeBatchRecord(i + 1, {
        sn: i === 0 ? '0011223344' : `WBCG01LC${String(i + 1).padStart(4, '0')}`,
        mac: i === 0 ? '001122334455' : `906D6275${String(i + 1).padStart(4, '0')}`,
        extras: {
          pn: `A90-${String(i + 1).padStart(4, '0')}`,
          mn: 'MT11-HW',
          notes: i === 500 ? '=CMD|"/C calc"!A0' : `Note ${i + 1}`,
          rack: `R-${Math.floor(i / 20) + 1}`,
        },
      }),
    );

    await saveRecords(records);
    const loaded = await loadRecords();
    expect(loaded).toHaveLength(1000);

    const headers = getHeaders(columns);
    expect(headers).toEqual(['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes', 'Rack']);
    const mappedRows = recordsToRows(loaded, columns);
    expect(mappedRows).toHaveLength(1000);

    // CSV check: 1 header + 1000 rows, formula neutralized on row 501
    const csv = buildCsvContent(loaded, columns);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const csvLines = csv.slice(1).split('\r\n');
    expect(csvLines).toHaveLength(1001);
    expect(csvLines[501]).toContain('\'=CMD|""/C calc""!A0');

    // XLSX check: read back via XLSX.read, verify 1001 rows & leading zeros preserved as text
    const buf = buildXlsxBuffer(loaded, columns);
    const wb = XLSX.read(buf, { type: 'array', cellNF: true });
    const ws = wb.Sheets['Scan Records'];
    expect(ws['A2'].t).toBe('s');
    expect(ws['A2'].v).toBe('0011223344');
    expect(ws['A2'].z).toBe('@');
    expect(ws['B2'].t).toBe('s');
    expect(ws['B2'].v).toBe('001122334455');
    expect(ws['B2'].z).toBe('@');

    const sheetRows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false });
    expect(sheetRows).toHaveLength(1001);
    expect(sheetRows[1000][0]).toBe('WBCG01LC1000');

    await deleteRecord('stress-0500');
    expect(await loadRecords()).toHaveLength(999);
    await clearAllRecords();
    expect(await loadRecords()).toHaveLength(0);
  }, 20000);

  it('syncs 500 rows at chunkSize 50 with chunk 7/10 failure and zero-duplicate retry in OAuth & Apps Script', async () => {
    const columns = getColumnsWithOptionalEnabled();
    const oauthConfig: GoogleOAuthConfig = {
      clientId: 'cid',
      spreadsheetInput: 'sheet-500',
      spreadsheetId: 'sheet-500',
      sheetName: 'Batch500',
    };

    // OAuth 500 rows, fail on chunk 7 of 10
    let oauthRecords = Array.from({ length: 500 }, (_, i) => makeBatchRecord(i + 1));
    let oauthAppendCall = 0;
    const oauthChunkCallbacks: string[][] = [];

    const oauthFetchFail7 = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return new Response(
          JSON.stringify({ values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']] }),
          { status: 200 },
        );
      }
      if (init?.method === 'POST' && url.includes(':append')) {
        oauthAppendCall += 1;
        if (oauthAppendCall === 7) {
          return new Response(JSON.stringify({ error: { message: 'Rate limit chunk 7' } }), {
            status: 429,
          });
        }
        const body = JSON.parse(String(init.body)) as { values: string[][] };
        return new Response(JSON.stringify({ updates: { updatedRows: body.values.length } }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    });

    const partialOAuth = await syncRecordsWithOAuth({
      records: oauthRecords,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'tok',
      onChunkSynced: (ids) => {
        oauthChunkCallbacks.push(ids);
      },
      fetchImpl: oauthFetchFail7,
    });

    expect(partialOAuth.totalTargeted).toBe(500);
    expect(partialOAuth.syncedIds).toHaveLength(300); // Chunks 1..6
    expect(partialOAuth.failedIds).toHaveLength(200); // Chunks 7..10
    expect(oauthChunkCallbacks).toHaveLength(6);

    const oauthSyncedSet = new Set(partialOAuth.syncedIds);
    oauthRecords = oauthRecords.map((r) =>
      oauthSyncedSet.has(r.id) ? { ...r, syncStatus: 'synced' } : { ...r, syncStatus: 'error' },
    );

    const sentRetrySns: string[] = [];
    const oauthFetchRetry = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('!1:1')) {
        return new Response(
          JSON.stringify({ values: [['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']] }),
          { status: 200 },
        );
      }
      if (init?.method === 'POST' && url.includes(':append')) {
        const body = JSON.parse(String(init.body)) as { values: string[][] };
        sentRetrySns.push(...body.values.map((row) => row[0]));
        return new Response(JSON.stringify({ updates: { updatedRows: body.values.length } }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    });

    const retryOAuth = await syncRecordsWithOAuth({
      records: oauthRecords,
      columns,
      config: oauthConfig,
      chunkSize: 50,
      accessToken: 'tok',
      fetchImpl: oauthFetchRetry,
    });

    expect(retryOAuth.totalTargeted).toBe(200);
    expect(retryOAuth.syncedIds).toHaveLength(200);
    expect(retryOAuth.failedIds).toHaveLength(0);
    expect(sentRetrySns[0]).toBe('WBCG01LC0301');
    expect(sentRetrySns[199]).toBe('WBCG01LC0500');

    // Apps Script 500 rows, fail on chunk 7 of 10
    let scriptRecords = Array.from({ length: 500 }, (_, i) => makeBatchRecord(i + 1));
    let scriptCall = 0;
    const scriptFetchFail7 = vi.fn<typeof fetch>(async (_input, init) => {
      scriptCall += 1;
      if (scriptCall === 7) {
        return new Response(JSON.stringify({ ok: false, error: 'Timeout on chunk 7' }), {
          status: 200,
        });
      }
      const body = JSON.parse(String(init?.body)) as { rows: string[][] };
      return new Response(JSON.stringify({ ok: true, appendedCount: body.rows.length }), {
        status: 200,
      });
    });

    const partialScript = await syncRecordsWithAppsScript({
      records: scriptRecords,
      columns,
      config: { webAppUrl: 'https://script.google.com/macros/s/test/exec', sheetName: 'B500' },
      chunkSize: 50,
      fetchImpl: scriptFetchFail7,
    });

    expect(partialScript.syncedIds).toHaveLength(300);
    expect(partialScript.failedIds).toHaveLength(200);

    const scriptSyncedSet = new Set(partialScript.syncedIds);
    scriptRecords = scriptRecords.map((r) =>
      scriptSyncedSet.has(r.id) ? { ...r, syncStatus: 'synced' } : { ...r, syncStatus: 'error' },
    );

    const scriptRetryIds: string[] = [];
    const scriptFetchRetry = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        records: Array<{ id: string }>;
        rows: string[][];
      };
      scriptRetryIds.push(...body.records.map((r) => r.id));
      return new Response(JSON.stringify({ ok: true, appendedCount: body.rows.length }), {
        status: 200,
      });
    });

    const retryScript = await syncRecordsWithAppsScript({
      records: scriptRecords,
      columns,
      config: { webAppUrl: 'https://script.google.com/macros/s/test/exec', sheetName: 'B500' },
      chunkSize: 50,
      fetchImpl: scriptFetchRetry,
    });

    expect(retryScript.syncedIds).toHaveLength(200);
    expect(retryScript.failedIds).toHaveLength(0);
    expect(scriptRetryIds[0]).toBe('stress-0301');
    expect(scriptRetryIds[199]).toBe('stress-0500');
  });
});

describe('Challenger Probe 4: Concurrency, Race, URL & Storage Sync State Probes', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('validates validateAppsScriptUrl and parseSpreadsheetId edge cases', () => {
    // validateAppsScriptUrl edge cases
    expect(validateAppsScriptUrl('javascript:alert(1)')).toBe(false);
    expect(validateAppsScriptUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(validateAppsScriptUrl('vbscript:msgbox(1)')).toBe(false);
    expect(validateAppsScriptUrl('http://evil.com/macros/s/abc/exec')).toBe(false);
    expect(validateAppsScriptUrl('not a valid url')).toBe(false);
    expect(validateAppsScriptUrl('   ')).toBe(false);
    expect(validateAppsScriptUrl('  https://script.google.com/macros/s/abc/exec  ')).toBe(true);
    expect(validateAppsScriptUrl('http://localhost:8787/exec')).toBe(true);
    expect(validateAppsScriptUrl('http://127.0.0.1:4173/exec')).toBe(true);

    // parseSpreadsheetId edge cases
    expect(
      parseSpreadsheetId(
        'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(
      parseSpreadsheetId(
        'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    // Multi-account URL format: /spreadsheets/u/0/d/<ID>/edit
    expect(
      parseSpreadsheetId(
        'https://docs.google.com/spreadsheets/u/0/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
      ),
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(parseSpreadsheetId('abc_123-XYZ')).toBe('abc_123-XYZ');
    expect(parseSpreadsheetId('https://drive.google.com/file/d/12345/view')).toBe('');
    expect(parseSpreadsheetId('bad id with spaces')).toBe('');
  });

  it('persists markChunkSynced, markRecordsError, updateRecordField, and clearSynced to storage in React 19', async () => {
    const seeded = [
      makeBatchRecord(1, { syncStatus: 'pending' }),
      makeBatchRecord(2, { syncStatus: 'pending' }),
      makeBatchRecord(3, { syncStatus: 'pending' }),
    ];
    await saveRecords(seeded);

    const { result } = renderHook(() => useBatchRecords());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.records).toHaveLength(3);

    // Mark record 1 synced via markChunkSynced (simulating onChunkSynced callback)
    await act(async () => {
      await result.current.markChunkSynced(['stress-0001']);
    });

    const afterSynced = await loadRecords();
    expect(afterSynced.find((r) => r.id === 'stress-0001')?.syncStatus).toBe('synced');

    // Mark record 2 error via markRecordsError
    await act(async () => {
      await result.current.markRecordsError(['stress-0002'], 'Chunk 2 failed');
    });

    const afterError = await loadRecords();
    expect(afterError.find((r) => r.id === 'stress-0002')?.syncStatus).toBe('error');
    expect(afterError.find((r) => r.id === 'stress-0002')?.syncError).toBe('Chunk 2 failed');

    // Edit record 1 (currently synced) -> must transition to pending in both state AND storage
    await act(async () => {
      await result.current.updateRecordField('stress-0001', 'sn', 'EDITED-SN-1');
    });

    const afterEdit = await loadRecords();
    expect(afterEdit.find((r) => r.id === 'stress-0001')?.sn).toBe('EDITED-SN-1');
    expect(afterEdit.find((r) => r.id === 'stress-0001')?.syncStatus).toBe('pending');

    // Re-mark record 1 synced, then clearSynced -> records 2 & 3 MUST survive in storage!
    await act(async () => {
      await result.current.markChunkSynced(['stress-0001']);
    });
    await act(async () => {
      await result.current.clearSynced();
    });

    const afterClearSynced = await loadRecords();
    expect(afterClearSynced.map((r) => r.id)).toEqual(['stress-0002', 'stress-0003']);
  });

  it('prevents duplicate concurrent syncs on rapid double-click of Sync button', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchSpy = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const records = [makeBatchRecord(1), makeBatchRecord(2)];
    const syncConfig = {
      ...DEFAULT_SYNC_CONFIG,
      mode: 'apps_script' as const,
      appsScript: {
        webAppUrl: 'https://script.google.com/macros/s/test-double-click/exec',
        sheetName: 'Sheet1',
      },
    };

    render(
      React.createElement(SyncExportModal, {
        isOpen: true,
        records,
        columns: DEFAULT_COLUMNS,
        stats: { total: 2, pending: 2, synced: 0, error: 0, syncing: 0, unsent: 2 },
        syncConfig,
        accessToken: '',
        authStatusMessage: '',
        isSigningIn: false,
        onClose: vi.fn(),
        onSetSyncMode: vi.fn(),
        onUpdateOAuthConfig: vi.fn(),
        onUpdateAppsScriptConfig: vi.fn(),
        onSignInGoogle: vi.fn(async () => null),
        onClearAccessToken: vi.fn(),
        onChunkSynced: vi.fn(async () => undefined),
        onRecordsError: vi.fn(async () => undefined),
      }),
    );

    const syncBtn = screen.getByTestId('sync-unsent-btn') as HTMLButtonElement;
    // Rapid double-click in the same synchronous frame before React re-renders disabled=true
    await act(async () => {
      syncBtn.click();
      syncBtn.click();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch(
        new Response(JSON.stringify({ ok: true, appendedCount: 2 }), { status: 200 }),
      );
    });
  });

  it('handles rapid back-to-back keyboard-wedge device bursts in Fast Auto-Advance without dropping device 2', async () => {
    // Rapid back-to-back wedge bursts with async storage delay
    const delayedStore = new Map<string, ScanRecord>();
    const createDelayedIdb = (delayMs: number) => ({
      open: () => {
        const req: Record<string, unknown> = {
          result: {
            objectStoreNames: { contains: () => true },
            close: () => undefined,
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  getAll: () => {
                    const r: Record<string, unknown> = {};
                    setTimeout(() => {
                      r.result = Array.from(delayedStore.values());
                      (r.onsuccess as (() => void) | undefined)?.();
                    }, delayMs);
                    return r;
                  },
                  put: (rec: ScanRecord) => {
                    delayedStore.set(rec.id, rec);
                  },
                }),
              };
              setTimeout(() => {
                (tx.oncomplete as (() => void) | undefined)?.();
              }, delayMs);
              return tx;
            },
          },
        };
        setTimeout(() => {
          (req.onsuccess as (() => void) | undefined)?.();
        }, delayMs);
        return req;
      },
    });

    vi.stubGlobal('indexedDB', createDelayedIdb(15));
    const renderRes = render(React.createElement(App));

    fireEvent.click(screen.getByTestId('input-tab-wedge'));

    const delayedWedgeInput = screen.getByTestId('wedge-input') as HTMLInputElement;

    // Device 1: SN + MAC
    fireEvent.change(delayedWedgeInput, { target: { value: 'WBCG01LC0001' } });
    fireEvent.keyDown(delayedWedgeInput, { key: 'Enter' });
    fireEvent.change(delayedWedgeInput, { target: { value: '906D62750001' } });
    fireEvent.keyDown(delayedWedgeInput, { key: 'Tab' });

    // Immediately Device 2: SN + MAC before async IndexedDB saveRecord resolves
    fireEvent.change(delayedWedgeInput, { target: { value: 'WBCG01LC0002' } });
    fireEvent.keyDown(delayedWedgeInput, { key: 'Enter' });
    fireEvent.change(delayedWedgeInput, { target: { value: '906D62750002' } });
    fireEvent.keyDown(delayedWedgeInput, { key: 'Tab' });

    await waitFor(() => {
      expect(screen.getByTestId('batch-counter')).toHaveTextContent('2 thiết bị');
      expect(delayedStore.size).toBe(2);
    });
    renderRes.unmount();
  });

  it('merges in-flight addRecord with delayed initial loadRecords in useBatchRecords', async () => {
    const existing = makeBatchRecord(1, { sn: 'EXISTING-0001' });
    const store = new Map<string, ScanRecord>([[existing.id, existing]]);

    let releaseLoad!: () => void;
    const loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });

    const gatedIdb = {
      open: () => {
        const req: Record<string, unknown> = {
          result: {
            objectStoreNames: { contains: () => true },
            close: () => undefined,
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  getAll: () => {
                    const r: Record<string, unknown> = {};
                    void loadGate.then(() => {
                      r.result = Array.from(store.values());
                      (r.onsuccess as (() => void) | undefined)?.();
                    });
                    return r;
                  },
                  put: (rec: ScanRecord) => {
                    store.set(rec.id, rec);
                  },
                }),
              };
              queueMicrotask(() => {
                (tx.oncomplete as (() => void) | undefined)?.();
              });
              return tx;
            },
          },
        };
        queueMicrotask(() => {
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };

    vi.stubGlobal('indexedDB', gatedIdb);
    const { result } = renderHook(() => useBatchRecords());
    expect(result.current.isLoading).toBe(true);

    // Add a new record while initial loadRecords() is still pending
    await act(async () => {
      await result.current.addRecord({
        sn: 'INFLIGHT-0002',
        mac: 'AABBCCDDEEFF',
        sourceMode: 'manual',
      });
    });
    expect(result.current.records.map((r) => r.sn)).toContain('INFLIGHT-0002');

    // Now release the initial load -> both EXISTING-0001 and INFLIGHT-0002 must remain
    await act(async () => {
      releaseLoad();
      await new Promise((r) => setTimeout(r, 10));
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    const sns = result.current.records.map((r) => r.sn);
    expect(sns).toEqual(expect.arrayContaining(['EXISTING-0001', 'INFLIGHT-0002']));
    expect(result.current.records).toHaveLength(2);
  });

  it('recovers SyncExportModal lock after error/rejection and guards OAuth double-click', async () => {
    let callCount = 0;
    let resolveSecond!: (value: Response) => void;
    const fetchSpy = vi.fn<typeof fetch>(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.reject(new Error('Transient network failure'));
      }
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const onRecordsError = vi.fn(async () => undefined);

    const records = [makeBatchRecord(1)];
    const syncConfig = {
      ...DEFAULT_SYNC_CONFIG,
      mode: 'oauth' as const,
      oauth: {
        clientId: 'cid',
        spreadsheetInput: 'sheet-id-1',
        spreadsheetId: 'sheet-id-1',
        sheetName: 'Sheet1',
      },
    };

    render(
      React.createElement(SyncExportModal, {
        isOpen: true,
        records,
        columns: DEFAULT_COLUMNS,
        stats: { total: 1, pending: 1, synced: 0, error: 0, syncing: 0, unsent: 1 },
        syncConfig,
        accessToken: 'tok-123',
        authStatusMessage: '',
        isSigningIn: false,
        onClose: vi.fn(),
        onSetSyncMode: vi.fn(),
        onUpdateOAuthConfig: vi.fn(),
        onUpdateAppsScriptConfig: vi.fn(),
        onSignInGoogle: vi.fn(async () => null),
        onClearAccessToken: vi.fn(),
        onChunkSynced: vi.fn(async () => undefined),
        onRecordsError,
      }),
    );

    const syncBtn = screen.getByTestId('sync-unsent-btn') as HTMLButtonElement;

    // First click rejects inside fetch -> finally must release isSyncingRef
    await act(async () => {
      syncBtn.click();
    });
    await waitFor(() => {
      expect(onRecordsError).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('sync-result-banner')).toHaveTextContent(
      /Transient network failure/,
    );

    // Retry with same-tick double-click -> must unlock and fire exactly 1 new request (total 2)
    await act(async () => {
      syncBtn.click();
      syncBtn.click();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSecond(
        new Response(JSON.stringify({ values: [['SN', 'MAC', 'Timestamp']] }), {
          status: 200,
        }),
      );
    });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  clearAllRecords,
  deleteRecord,
  loadColumns,
  loadRecords,
  loadScannerPrefs,
  loadSyncConfig,
  saveColumns,
  saveRecord,
  saveRecords,
  saveScannerPrefs,
  saveSyncConfig,
} from '../../src/services/storage';
import {
  getActiveColumns,
  getHeaders,
  recordsToRows,
  recordToRow,
} from '../../src/services/rowMapper';
import {
  buildCsvContent,
  buildXlsxBuffer,
  downloadCsv,
  downloadXlsx,
  sanitizeCsvCell,
} from '../../src/services/exportService';
import {
  DEFAULT_COLUMNS,
  DEFAULT_SYNC_CONFIG,
  type ColumnConfig,
  type ScanRecord,
  type SyncConfig,
} from '../../src/types/scan';

function makeRecord(index: number, overrides: Partial<ScanRecord> = {}): ScanRecord {
  const padded = String(index).padStart(4, '0');
  const second = String(index % 60).padStart(2, '0');
  const minute = String(Math.floor(index / 60) % 60).padStart(2, '0');
  return {
    id: `rec-${padded}`,
    sn: `WBCG01LC${padded}`,
    mac: `906D6275${padded}`,
    scannedAt: `2026-12-12T10:${minute}:${second}.000Z`,
    extras: {
      pn: `A90-${padded}`,
      mn: 'MT11-HW',
      notes: `Device #${padded}`,
    },
    syncStatus: 'pending',
    sourceMode: 'multi',
    updatedAt: `2026-12-12T10:${minute}:${second}.000Z`,
    ...overrides,
  };
}

function getConfiguredColumns(): ColumnConfig[] {
  return [
    ...DEFAULT_COLUMNS.map((col) =>
      col.key === 'pn' || col.key === 'mn' || col.key === 'notes'
        ? { ...col, enabled: true }
        : { ...col },
    ),
    {
      key: 'rack_slot',
      label: 'Rack Slot',
      enabled: true,
      required: false,
      order: 6,
      scannable: false,
      fieldType: 'custom',
    },
  ];
}

describe('M1 Storage Service (localStorage fallback & settings)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('saves, loads, updates, and deletes 125 records via fallback without any cap', async () => {
    const batch: ScanRecord[] = Array.from({ length: 125 }, (_, i) =>
      makeRecord(i + 1),
    );

    await saveRecords(batch);
    const loaded = await loadRecords();
    expect(loaded).toHaveLength(125);
    expect(loaded[0].sn).toBe('WBCG01LC0001');
    expect(loaded[124].sn).toBe('WBCG01LC0125');

    // Update an individual record
    const updatedFirst = {
      ...loaded[0],
      sn: 'Q3CE-C2GD-FJKB',
      extras: { ...loaded[0].extras, notes: 'Edited item' },
    };
    await saveRecord(updatedFirst);

    const afterUpdate = await loadRecords();
    expect(afterUpdate).toHaveLength(125);
    expect(afterUpdate.find((r) => r.id === updatedFirst.id)?.sn).toBe('Q3CE-C2GD-FJKB');

    // Delete one record
    await deleteRecord(updatedFirst.id);
    const afterDelete = await loadRecords();
    expect(afterDelete).toHaveLength(124);
    expect(afterDelete.some((r) => r.id === updatedFirst.id)).toBe(false);

    // Clear all records
    await clearAllRecords();
    expect(await loadRecords()).toHaveLength(0);
  });

  it('persists column configuration and enforces required core columns', () => {
    const customColumns: ColumnConfig[] = [
      ...getConfiguredColumns().map((c) =>
        c.key === 'sn' ? { ...c, enabled: false, required: false } : c,
      ),
    ];

    saveColumns(customColumns);
    const loaded = loadColumns();

    const snCol = loaded.find((c) => c.key === 'sn');
    const macCol = loaded.find((c) => c.key === 'mac');
    const tsCol = loaded.find((c) => c.key === 'scannedAt');
    const rackCol = loaded.find((c) => c.key === 'rack_slot');

    expect(snCol?.enabled).toBe(true);
    expect(snCol?.required).toBe(true);
    expect(macCol?.enabled).toBe(true);
    expect(tsCol?.enabled).toBe(true);
    expect(rackCol?.label).toBe('Rack Slot');
    expect(loaded.find((c) => c.key === 'pn')?.enabled).toBe(true);
  });

  it('persists sync config while never persisting OAuth accessToken', () => {
    const dirtyConfig = {
      ...DEFAULT_SYNC_CONFIG,
      mode: 'apps_script' as const,
      oauth: {
        clientId: 'client-123.apps.googleusercontent.com',
        spreadsheetInput: 'https://docs.google.com/spreadsheets/d/sheet-abc/edit',
        spreadsheetId: 'sheet-abc',
        spreadsheetTitle: 'Inventory',
        sheetName: 'Devices',
        accessToken: 'ya29.secret-should-not-persist',
      },
      appsScript: {
        webAppUrl: 'https://script.google.com/macros/s/deploy123/exec',
        sheetName: 'BridgeTab',
      },
      chunkSize: 40,
      accessToken: 'ya29.top-level-secret',
    } as unknown as SyncConfig;

    saveSyncConfig(dirtyConfig);

    const rawStored = localStorage.getItem('sts_sync_config_v1') ?? '';
    expect(rawStored).not.toContain('ya29.');
    expect(rawStored).not.toContain('accessToken');

    const loaded = loadSyncConfig();
    expect(loaded.mode).toBe('apps_script');
    expect(loaded.oauth.spreadsheetId).toBe('sheet-abc');
    expect(loaded.oauth.sheetName).toBe('Devices');
    expect(loaded.appsScript.webAppUrl).toBe(
      'https://script.google.com/macros/s/deploy123/exec',
    );
    expect(loaded.chunkSize).toBe(40);
  });

  it('persists and loads scanner preferences', () => {
    saveScannerPrefs({
      scanMode: 'multi',
      confirmBeforeCommit: false,
      autoCommitOnComplete: true,
      filterByFieldType: false,
      deduplicateMode: 'allow',
      soundEnabled: false,
      vibrateEnabled: false,
      autoSyncOnCommit: true,
      blockCameraDuplicates: false,
    });

    expect(loadScannerPrefs()).toEqual({
      scanMode: 'multi',
      confirmBeforeCommit: false,
      autoCommitOnComplete: true,
      filterByFieldType: false,
      deduplicateMode: 'allow',
      soundEnabled: false,
      vibrateEnabled: false,
      autoSyncOnCommit: true,
      blockCameraDuplicates: false,
    });
  });
});

describe('M1 Row Mapper & Export Service (120+ records, CSV & XLSX)', () => {
  it('maps configured active columns in deterministic order', () => {
    const columns = getConfiguredColumns().map((col) => {
      if (col.key === 'notes') return { ...col, order: 3 };
      if (col.key === 'pn') return { ...col, order: 4 };
      return col;
    });

    const active = getActiveColumns(columns);
    expect(active.map((c) => c.key)).toEqual([
      'sn',
      'mac',
      'scannedAt',
      'notes',
      'pn',
      'mn',
      'rack_slot',
    ]);
    expect(getHeaders(columns)).toEqual([
      'SN',
      'MAC',
      'Timestamp',
      'Notes',
      'P/N',
      'M/N',
      'Rack Slot',
    ]);

    const rec = makeRecord(1, {
      extras: { pn: 'A90-84400', mn: 'MT11-HW', notes: 'Checked', rack_slot: 'R1-B2' },
    });
    expect(recordToRow(rec, columns)).toEqual([
      'WBCG01LC0001',
      '906D62750001',
      rec.scannedAt,
      'Checked',
      'A90-84400',
      'MT11-HW',
      'R1-B2',
    ]);
    expect(recordsToRows([rec], columns)).toHaveLength(1);
  });

  it('neutralizes CSV formula injection prefixes and applies RFC 4180 quoting', () => {
    expect(sanitizeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell('+1-800-555-0199')).toBe("'+1-800-555-0199");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@cmd')).toBe("'@cmd");
    expect(sanitizeCsvCell('\tcmd')).toBe("'\tcmd");
    expect(sanitizeCsvCell('\rcmd')).toBe("'\rcmd");
    expect(sanitizeCsvCell(' =HYPERLINK("http://evil")')).toBe(
      '\' =HYPERLINK("http://evil")',
    );
    expect(sanitizeCsvCell('Q3CE-C2GD-FJKB')).toBe('Q3CE-C2GD-FJKB');

    const columns = getConfiguredColumns();
    const records: ScanRecord[] = [
      makeRecord(1, {
        sn: 'Q3CE-C2GD-FJKB',
        mac: '906D627532F9',
        extras: {
          pn: 'A90-84400',
          mn: 'MT11-HW',
          notes: '=SUM(A1), "quoted"\nline2',
          rack_slot: '+RACK-1',
        },
      }),
      ...Array.from({ length: 124 }, (_, idx) =>
        makeRecord(idx + 2, {
          extras: {
            pn: `A90-${String(idx + 2).padStart(4, '0')}`,
            mn: 'MT11-HW',
            notes: `Row ${idx + 2}`,
            rack_slot: `B-${idx + 2}`,
          },
        }),
      ),
    ];

    const csv = buildCsvContent(records, columns);
    expect(csv.startsWith('\uFEFF')).toBe(true);

    // Strip BOM and verify RFC 4180 records separated by CRLF (\r\n)
    const csvBody = csv.slice(1);
    const lines = csvBody.split('\r\n');
    expect(lines[0]).toBe('SN,MAC,Timestamp,P/N,M/N,Notes,Rack Slot');
    // Embedded \n inside quoted cell stays within row 1, so CRLF split yields 1 header + 125 data rows = 126
    expect(lines).toHaveLength(126);
    expect(lines[1]).toContain('"\'=SUM(A1), ""quoted""\nline2"');
    expect(lines[1]).toContain("'+RACK-1");
    expect(lines[125]).toContain('WBCG01LC0125');

    // Parse CSV with a strict RFC 4180 parser to assert exact 126 rows and zero dropped rows
    const parsedRows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < csvBody.length; i += 1) {
      const ch = csvBody[i];
      if (inQuotes) {
        if (ch === '"' && csvBody[i + 1] === '"') {
          field += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && csvBody[i + 1] === '\n') {
        row.push(field);
        parsedRows.push(row);
        row = [];
        field = '';
        i += 1;
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      parsedRows.push(row);
    }

    expect(parsedRows).toHaveLength(126);
    expect(parsedRows[0]).toEqual(['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes', 'Rack Slot']);
    expect(parsedRows[1][5]).toBe('\'=SUM(A1), "quoted"\nline2');
    expect(parsedRows[1][6]).toBe("'+RACK-1");
    expect(parsedRows[125][0]).toBe('WBCG01LC0125');
  });

  it('builds valid .xlsx for 125 records preserving leading zeros and hex MACs as text', () => {
    const columns = getConfiguredColumns();
    const specialRecords: ScanRecord[] = [
      makeRecord(1, {
        sn: 'Q3CE-C2GD-FJKB',
        mac: '906D627532F9',
        extras: {
          pn: 'A90-84400',
          mn: 'MT11-HW',
          notes: 'Ref 1',
          rack_slot: '001122334455',
        },
      }),
      makeRecord(2, {
        sn: '001122334455',
        mac: '810979018193',
        extras: {
          pn: '00042',
          mn: 'MT11-HW',
          notes: 'Leading zero & 12-digit numeric',
          rack_slot: '1234567890123456',
        },
      }),
      ...Array.from({ length: 123 }, (_, idx) =>
        makeRecord(idx + 3, {
          extras: {
            pn: `A90-${String(idx + 3).padStart(4, '0')}`,
            mn: 'MT11-HW',
            notes: `Batch ${idx + 3}`,
            rack_slot: `S-${idx + 3}`,
          },
        }),
      ),
    ];

    const buffer = buildXlsxBuffer(specialRecords, columns);
    expect(buffer.byteLength).toBeGreaterThan(1000);

    const wb = XLSX.read(buffer, { type: 'array', cellNF: true });
    expect(wb.SheetNames).toContain('Scan Records');
    const ws = wb.Sheets['Scan Records'];

    // Check cell types and text format '@' on header + special cells
    expect(ws['A1'].t).toBe('s');
    expect(ws['A1'].z).toBe('@');
    expect(ws['B2'].t).toBe('s');
    expect(ws['B2'].v).toBe('906D627532F9');
    expect(ws['B2'].z).toBe('@');
    expect(ws['A3'].t).toBe('s');
    expect(ws['A3'].v).toBe('001122334455');
    expect(ws['A3'].z).toBe('@');
    expect(ws['B3'].t).toBe('s');
    expect(ws['B3'].v).toBe('810979018193');
    expect(ws['B3'].z).toBe('@');
    expect(ws['D3'].v).toBe('00042');
    expect(ws['G3'].v).toBe('1234567890123456');

    const rows = XLSX.utils.sheet_to_json<string[]>(ws, {
      header: 1,
      raw: false,
    });
    expect(rows).toHaveLength(126); // 1 header + 125 data rows
    expect(rows[0]).toEqual(['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes', 'Rack Slot']);
    expect(rows[1][0]).toBe('Q3CE-C2GD-FJKB');
    expect(rows[1][1]).toBe('906D627532F9');
    expect(rows[2][0]).toBe('001122334455');
    expect(rows[2][1]).toBe('810979018193');
    expect(rows[125][0]).toBe('WBCG01LC0125');
  });

  it('triggers browser blob download for CSV and XLSX', () => {
    const columns = getConfiguredColumns();
    const records = [makeRecord(1)];

    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:test-export');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    downloadCsv(records, columns, 'custom-export.csv');
    downloadXlsx(records, columns, 'custom-export.xlsx');

    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(2);

    createObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });
});

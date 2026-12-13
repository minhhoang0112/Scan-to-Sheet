import * as XLSX from 'xlsx';
import type { ColumnConfig, ScanRecord } from '../types/scan';
import { getHeaders, recordsToRows } from './rowMapper';

export function sanitizeCsvCell(value: string): string {
  const str = String(value ?? '');
  if (str.length === 0) return '';
  if (/^[=+\-@\t\r]/.test(str) || /^[=+\-@]/.test(str.trimStart())) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvField(value: string): string {
  const safe = sanitizeCsvCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvContent(records: ScanRecord[], columns: ColumnConfig[]): string {
  const headers = getHeaders(columns);
  const rows = recordsToRows(records, columns);
  const lines = [
    headers.map(escapeCsvField).join(','),
    ...rows.map((row) => row.map(escapeCsvField).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

function formatExportTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${yyyy}${mm}${dd}-${hh}${min}${ss}`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(
  records: ScanRecord[],
  columns: ColumnConfig[],
  filename?: string,
): void {
  const csv = buildCsvContent(records, columns);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const targetName = filename ?? `scan-to-sheet-${formatExportTimestamp()}.csv`;
  triggerBlobDownload(blob, targetName);
}

export function buildXlsxBuffer(records: ScanRecord[], columns: ColumnConfig[]): ArrayBuffer {
  const headers = getHeaders(columns);
  const rows = recordsToRows(records, columns);
  const aoa: string[][] = [headers, ...rows];

  const worksheet = XLSX.utils.aoa_to_sheet(aoa);

  for (let r = 0; r < aoa.length; r += 1) {
    const row = aoa[r];
    for (let c = 0; c < row.length; c += 1) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const val = String(row[c] ?? '');
      worksheet[addr] = {
        t: 's',
        v: val,
        z: '@',
      };
    }
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Scan Records');

  const written = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as
    | ArrayBuffer
    | Uint8Array;

  if (written instanceof ArrayBuffer) {
    return written;
  }
  return written.buffer.slice(written.byteOffset, written.byteOffset + written.byteLength) as ArrayBuffer;
}

export function downloadXlsx(
  records: ScanRecord[],
  columns: ColumnConfig[],
  filename?: string,
): void {
  const buffer = buildXlsxBuffer(records, columns);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const targetName = filename ?? `scan-to-sheet-${formatExportTimestamp()}.xlsx`;
  triggerBlobDownload(blob, targetName);
}

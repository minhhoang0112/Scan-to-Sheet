import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function attachErrorCollectors(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  return {
    assertZeroErrors() {
      expect(pageErrors, 'Uncaught page errors').toEqual([]);
      expect(consoleErrors, 'Console errors').toEqual([]);
    },
  };
}

test.describe('Scan-to-Sheet E2E (Desktop & Mobile)', () => {
  test('full scan, column config, dual Sheets sync, and CSV/XLSX export workflow', async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);

    // Stub Google Identity Services client so OAuth sign-in works offline with zero console errors
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).google = {
        accounts: {
          oauth2: {
            initTokenClient: (config: {
              callback: (res: { access_token: string }) => void;
            }) => ({
              requestAccessToken: () => {
                config.callback({ access_token: 'mock-oauth-access-token' });
              },
            }),
          },
        },
      };
    });

    await page.goto('/');
    await expect(page.getByTestId('mode-field')).toBeVisible();

    // 1. Configure optional columns (P/N, M/N, Notes)
    await page.getByTestId('open-columns-btn').click();
    const columnsModal = page.getByTestId('columns-modal');
    await expect(columnsModal).toBeVisible();

    await columnsModal.getByTestId('column-toggle-pn').check();
    await columnsModal.getByTestId('column-toggle-mn').check();
    await columnsModal.getByTestId('column-toggle-notes').check();
    await columnsModal.getByTestId('close-columns-btn').click();

    await expect(page.getByTestId('draft-extra-pn-input')).toBeVisible();
    await expect(page.getByTestId('draft-extra-mn-input')).toBeVisible();
    await expect(page.getByTestId('draft-extra-notes-input')).toBeVisible();

    // 2. Auto Multi-Barcode image upload: Reference Label 1
    await page.getByTestId('mode-multi').click();
    await page.getByTestId('input-tab-image').click();
    await page
      .getByTestId('image-upload-input')
      .setInputFiles(path.join(FIXTURES_DIR, 'reference-label-1.png'));

    await expect(page.getByTestId('draft-sn-input')).toHaveValue('Q3CE-C2GD-FJKB', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('draft-extra-pn-input')).toHaveValue('A90-84400');
    await expect(page.getByTestId('draft-extra-mn-input')).toHaveValue('MT11-HW');
    await expect(page.getByTestId('draft-mac-input')).toHaveValue('');
    await expect(page.getByTestId('candidate-chips')).toContainText('[UPC - Bỏ qua]');

    // Enter a leading-zero 12-digit MAC to verify text preservation end-to-end
    await page.getByTestId('draft-mac-input').fill('001122334455');
    await page.getByTestId('add-to-batch-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText('1 thiết bị');

    // 3. Auto Multi-Barcode image upload: Reference Label 2 (stacked SN + MAC auto-commits in fast mode)
    await page
      .getByTestId('image-upload-input')
      .setInputFiles(path.join(FIXTURES_DIR, 'reference-label-2.png'));

    await expect(page.getByTestId('batch-counter')).toContainText('2 thiết bị', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('batch-cell-sn-1')).toHaveValue('WBCG01LC75TC');
    await expect(page.getByTestId('batch-cell-mac-1')).toHaveValue('906D627532F9');

    // 4. Field-by-Field mode + Hardware Scanner (wedge) with manual confirmation enabled
    await page.getByTestId('mode-field').click();
    await page.getByTestId('input-tab-wedge').click();
    await page.getByTestId('toggle-confirm-before-commit').check();
    await page.getByTestId('toggle-auto-commit').uncheck();

    const wedgeInput = page.getByTestId('wedge-input');
    await wedgeInput.fill('SN-WEDGE-0003');
    await wedgeInput.press('Enter');
    await expect(page.getByTestId('confirm-scan-btn')).toBeVisible();
    await page.getByTestId('confirm-scan-btn').click();
    await expect(page.getByTestId('draft-sn-input')).toHaveValue('SN-WEDGE-0003');

    await wedgeInput.fill('AABBCCDDEEFF');
    await wedgeInput.press('Tab');
    await expect(page.getByTestId('confirm-scan-btn')).toBeVisible();
    await page.getByTestId('confirm-scan-btn').click();
    await expect(page.getByTestId('draft-mac-input')).toHaveValue('AABBCCDDEEFF');

    await page.getByTestId('add-to-batch-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText('3 thiết bị');

    // Inline edit Notes on row 3
    await page.getByTestId('batch-cell-notes-2').fill('Verified on E2E');

    // 5. Mocked Apps Script Bridge Sync (first attempt returns ok:false -> reload persistence -> retry succeeds)
    let appsScriptContentType = '';
    let appsScriptPayload: {
      action?: string;
      sheetName?: string;
      headers?: string[];
      rows?: string[][];
    } | null = null;
    let failAppsScriptOnce = true;

    await page.route('https://script.google.com/macros/s/test-bridge/exec', async (route) => {
      const req = route.request();
      appsScriptContentType = req.headers()['content-type'] ?? '';
      appsScriptPayload = JSON.parse(req.postData() ?? '{}');
      if (failAppsScriptOnce) {
        failAppsScriptOnce = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Simulated bridge failure' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, appendedCount: appsScriptPayload?.rows?.length ?? 0 }),
      });
    });

    await page.getByTestId('open-sync-btn').click();
    const syncModal = page.getByTestId('sync-modal');
    await expect(syncModal).toBeVisible();

    await syncModal.getByTestId('sync-tab-apps-script').click();
    const bridgeAdvBtn = syncModal.getByTestId('toggle-apps-script-advanced-btn');
    if (await bridgeAdvBtn.isVisible()) {
      await bridgeAdvBtn.click();
    }
    await syncModal
      .getByTestId('apps-script-url-input')
      .fill('https://script.google.com/macros/s/test-bridge/exec');
    await syncModal.getByTestId('apps-script-sheet-input').fill('Devices');

    // First attempt fails gracefully -> error status persists across page.reload()
    await syncModal.getByTestId('sync-unsent-btn').click();
    await expect(syncModal.getByTestId('sync-result-banner')).toContainText(
      'còn 3 dòng chưa gửi để thử lại',
    );
    await syncModal.getByTestId('close-sync-btn').click();

    await page.reload();
    await expect(page.getByTestId('batch-counter')).toContainText(/3 thiết bị\s*\|\s*3 chưa gửi/);
    await expect(page.getByText('3 lỗi')).toBeVisible();
    await expect(page.getByTestId('batch-table')).toContainText('Simulated bridge failure');
    await expect(page.getByTestId('batch-cell-notes-2')).toHaveValue('Verified on E2E');

    // Retry Apps Script sync after reload -> all 3 rows become synced
    await page.getByTestId('open-sync-btn').click();
    await syncModal.getByTestId('sync-unsent-btn').click();

    await expect(syncModal.getByTestId('sync-result-banner')).toContainText(
      'Đã gửi thành công 3 thiết bị',
    );
    expect(appsScriptContentType).toContain('text/plain');
    expect(appsScriptPayload).not.toBeNull();
    expect(appsScriptPayload!.headers).toEqual([
      'SN',
      'MAC',
      'Timestamp',
      'P/N',
      'M/N',
      'Notes',
    ]);
    expect(appsScriptPayload!.rows).toHaveLength(3);
    expect(appsScriptPayload!.rows![0][0]).toBe('Q3CE-C2GD-FJKB');
    expect(appsScriptPayload!.rows![1][0]).toBe('WBCG01LC75TC');
    expect(appsScriptPayload!.rows![2][5]).toBe('Verified on E2E');

    await syncModal.getByTestId('close-sync-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText(/3 thiết bị\s*\|\s*0 chưa gửi/);

    // Verify inline edits and synced status survive a full page reload from IndexedDB
    await page.reload();
    await expect(page.getByTestId('batch-counter')).toContainText(/3 thiết bị\s*\|\s*0 chưa gửi/);
    await expect(page.getByTestId('batch-cell-notes-2')).toHaveValue('Verified on E2E');

    // 6. Add 4th device and test Mocked Google OAuth Sync
    await page.getByTestId('draft-sn-input').fill('SN-OAUTH-0004');
    await page.getByTestId('draft-mac-input').fill('112233445566');
    await page.getByTestId('add-to-batch-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText(/4 thiết bị\s*\|\s*1 chưa gửi/);

    let oauthHeaderPut: string[][] | null = null;
    let oauthAppendedRows: string[][] | null = null;

    await page.route('https://sheets.googleapis.com/v4/spreadsheets/test-sheet-123**', async (route) => {
      const req = route.request();
      const url = req.url();
      const method = req.method();

      if (method === 'GET' && url.includes('fields=properties.title')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            properties: { title: 'QA Inventory Sheet' },
            sheets: [{ properties: { title: 'Sheet1' } }],
          }),
        });
        return;
      }

      if (method === 'GET' && url.includes('!1:1')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ range: "'Sheet1'!1:1" }),
        });
        return;
      }

      if (method === 'PUT' && url.includes('!A1')) {
        const body = JSON.parse(req.postData() ?? '{}') as { values?: string[][] };
        oauthHeaderPut = body.values ?? null;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ updatedRows: 1 }),
        });
        return;
      }

      if (method === 'POST' && url.includes('!A1:append')) {
        const body = JSON.parse(req.postData() ?? '{}') as { values?: string[][] };
        oauthAppendedRows = body.values ?? null;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ updates: { updatedRows: oauthAppendedRows?.length ?? 0 } }),
        });
        return;
      }

      await route.fulfill({ status: 404, body: '{}' });
    });

    await page.getByTestId('open-sync-btn').click();
    await syncModal.getByTestId('sync-tab-oauth').click();
    const advBtn = syncModal.getByTestId('toggle-oauth-advanced-btn');
    if (await advBtn.isVisible()) {
      await advBtn.click();
    }
    await syncModal
      .getByTestId('oauth-client-id-input')
      .fill('test-client.apps.googleusercontent.com');
    await syncModal.getByTestId('google-signin-btn').click();
    await expect(syncModal.getByTestId('oauth-connected-badge')).toBeVisible();

    await syncModal
      .getByTestId('oauth-spreadsheet-input')
      .fill('https://docs.google.com/spreadsheets/d/test-sheet-123/edit');
    await syncModal.getByTestId('load-tabs-btn').click();
    await expect(syncModal.getByTestId('oauth-sheet-select')).toHaveValue('Sheet1');

    await syncModal.getByTestId('sync-unsent-btn').click();
    await expect(syncModal.getByTestId('sync-result-banner')).toContainText(
      'Đã gửi thành công 1 thiết bị',
    );
    expect(oauthHeaderPut).toEqual([['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']]);
    expect(oauthAppendedRows).toHaveLength(1);
    expect(oauthAppendedRows![0][0]).toBe('SN-OAUTH-0004');
    expect(oauthAppendedRows![0][1]).toBe('112233445566');

    // 7. Download CSV & XLSX and parse actual downloaded files from disk
    await syncModal.getByTestId('export-scope-select').selectOption('all');

    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      syncModal.getByTestId('export-csv-btn').click(),
    ]);
    const csvPath = await csvDownload.path();
    expect(csvPath).toBeTruthy();
    const csvText = fs.readFileSync(csvPath!, 'utf8');
    expect(csvText.startsWith('\uFEFF')).toBe(true);
    const csvLines = csvText.slice(1).split('\r\n');
    expect(csvLines[0]).toBe('SN,MAC,Timestamp,P/N,M/N,Notes');
    expect(csvLines).toHaveLength(5);
    expect(csvText).toContain('Q3CE-C2GD-FJKB,001122334455');
    expect(csvText).toContain('WBCG01LC75TC,906D627532F9');
    expect(csvText).toContain('SN-WEDGE-0003,AABBCCDDEEFF');
    expect(csvText).toContain('SN-OAUTH-0004,112233445566');

    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download'),
      syncModal.getByTestId('export-xlsx-btn').click(),
    ]);
    const xlsxPath = await xlsxDownload.path();
    expect(xlsxPath).toBeTruthy();
    const xlsxBuf = fs.readFileSync(xlsxPath!);
    const wb = XLSX.read(xlsxBuf, { type: 'buffer', cellNF: true });
    const ws = wb.Sheets['Scan Records'];
    const xlsxRows = XLSX.utils.sheet_to_json<string[]>(ws, {
      header: 1,
      raw: false,
    });
    expect(xlsxRows).toHaveLength(5);
    expect(xlsxRows[0]).toEqual(['SN', 'MAC', 'Timestamp', 'P/N', 'M/N', 'Notes']);
    expect(xlsxRows[1][0]).toBe('Q3CE-C2GD-FJKB');
    expect(xlsxRows[1][1]).toBe('001122334455');
    expect(xlsxRows[2][0]).toBe('WBCG01LC75TC');
    expect(xlsxRows[2][1]).toBe('906D627532F9');

    await syncModal.getByTestId('close-sync-btn').click();

    // 8. Add an unsent row, run Clear Synced, and confirm unsent row survives page.reload()
    await page.getByTestId('draft-sn-input').fill('SN-UNSENT-0005');
    await page.getByTestId('draft-mac-input').fill('FFEEDDCCBBAA');
    await page.getByTestId('add-to-batch-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText(/5 thiết bị\s*\|\s*1 chưa gửi/);

    await page.getByTestId('clear-synced-btn').click();
    await expect(page.getByTestId('batch-counter')).toContainText(/1 thiết bị\s*\|\s*1 chưa gửi/);

    await page.reload();
    await expect(page.getByTestId('batch-counter')).toContainText(/1 thiết bị\s*\|\s*1 chưa gửi/);
    await expect(page.getByTestId('batch-cell-sn-0')).toHaveValue('SN-UNSENT-0005');

    errors.assertZeroErrors();
  });

  test('renders and exports 105+ device batch smoothly on desktop and mobile with zero errors', async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);

    await page.goto('/');
    await expect(page.getByTestId('batch-empty-state')).toBeVisible();

    // Seed 105 records directly into IndexedDB and reload to verify real persistence
    await page.evaluate(async () => {
      const records = Array.from({ length: 105 }, (_, i) => {
        const n = String(i + 1).padStart(4, '0');
        const sec = String(i % 60).padStart(2, '0');
        const min = String(Math.floor(i / 60) % 60).padStart(2, '0');
        return {
          id: `e2e-seed-${n}`,
          sn: `WBCG01LC${n}`,
          mac: `906D6275${n}`,
          scannedAt: `2026-12-12T10:${min}:${sec}.000Z`,
          extras: {},
          syncStatus: 'pending',
          sourceMode: 'multi',
          updatedAt: `2026-12-12T10:${min}:${sec}.000Z`,
        };
      });

      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('scan-to-sheet', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('records')) {
            const store = db.createObjectStore('records', { keyPath: 'id' });
            store.createIndex('scannedAt', 'scannedAt', { unique: false });
            store.createIndex('syncStatus', 'syncStatus', { unique: false });
            store.createIndex('sn', 'sn', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('records', 'readwrite');
          const store = tx.objectStore('records');
          for (const rec of records) {
            store.put(rec);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
        req.onerror = () => reject(req.error);
      });
    });

    await page.reload();
    await expect(page.getByTestId('batch-counter')).toContainText('105 thiết bị');
    await expect(page.getByTestId('batch-table').locator('tbody tr')).toHaveCount(105);

    await page.getByTestId('open-sync-btn').click();
    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-xlsx-btn').click(),
    ]);
    const xlsxPath = await xlsxDownload.path();
    const wb = XLSX.read(fs.readFileSync(xlsxPath!), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Scan Records'], {
      header: 1,
      raw: false,
    });
    expect(rows).toHaveLength(106); // 1 header + 105 devices
    expect(rows[105][0]).toBe('WBCG01LC0105');

    errors.assertZeroErrors();
  });

  test('has zero header overlap and zero horizontal overflow across main screen and modals', async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await page.goto('/');
    await expect(page.getByTestId('batch-counter')).toBeVisible();

    const checkNoOverlap = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number },
    ) => {
      const separated =
        a.x + a.width <= b.x + 1 ||
        b.x + b.width <= a.x + 1 ||
        a.y + a.height <= b.y + 1 ||
        b.y + b.height <= a.y + 1;
      expect(separated).toBe(true);
    };

    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    const brandBox = await page.locator('.app-brand').boundingBox();
    const statsBox = await page.getByTestId('batch-counter').boundingBox();
    const actionsBox = await page.locator('.header-actions').boundingBox();
    expect(brandBox && statsBox && actionsBox).toBeTruthy();
    checkNoOverlap(brandBox!, actionsBox!);
    checkNoOverlap(statsBox!, actionsBox!);

    // Verify all 3 modals fit cleanly without horizontal overflow
    for (const [openId, modalId, closeId] of [
      ['open-settings-btn', 'settings-modal', 'close-settings-btn'],
      ['open-columns-btn', 'columns-modal', 'close-columns-btn'],
      ['open-sync-btn', 'sync-modal', 'close-sync-btn'],
    ] as const) {
      await page.getByTestId(openId).click();
      await expect(page.getByTestId(modalId)).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      await page.getByTestId(closeId).click();
    }

    errors.assertZeroErrors();
  });
});

export const APPS_SCRIPT_TEMPLATE = `/**
 * Scan-to-Sheet Master Multi-Sheet Bridge (Google Apps Script Web App)
 *
 * Supports writing to ANY Google Sheet by spreadsheetId (shared as "Anyone with the link: Editor"
 * or shared directly with the deploying Google account) — ZERO Google OAuth login needed for users!
 *
 * Deployment steps (1 time only):
 * 1. Go to https://script.google.com -> New project -> paste this script into Code.gs and Save.
 * 2. Click Deploy -> New deployment -> Select type: Web app.
 * 3. Execute as: Me | Who has access: Anyone -> Deploy & authorize once.
 * 4. Copy the Web App URL (https://script.google.com/macros/s/.../exec) into Scan-to-Sheet.
 */

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function openTargetSpreadsheet_(spreadsheetId) {
  if (spreadsheetId) {
    return SpreadsheetApp.openById(String(spreadsheetId).trim());
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('Missing spreadsheetId — paste a Google Sheet link first.');
  }
  return active;
}

function resolveTargetSheet_(ss, requestedSheetName) {
  var name = requestedSheetName ? String(requestedSheetName).trim() : '';
  if (name) {
    var exact = ss.getSheetByName(name);
    if (exact) return exact;
    // If default "Sheet1" does not exist (e.g. Vietnamese "Trang tính1"), use the first real tab
    if (name.toLowerCase() === 'sheet1') {
      var sheets = ss.getSheets();
      if (sheets.length > 0) return sheets[0];
    }
    return ss.insertSheet(name);
  }
  var allSheets = ss.getSheets();
  return allSheets.length > 0 ? allSheets[0] : ss.insertSheet('Sheet1');
}

function doGet() {
  return jsonResponse_({ ok: true, service: 'Scan-to-Sheet Master Bridge' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var lockAcquired = false;

  try {
    lock.waitLock(15000);
    lockAcquired = true;

    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Empty request body' });
    }

    var payload = JSON.parse(e.postData.contents);
    var action = payload && payload.action ? String(payload.action) : 'appendRows';
    var spreadsheetId = payload && payload.spreadsheetId ? String(payload.spreadsheetId).trim() : '';

    var ss = openTargetSpreadsheet_(spreadsheetId);

    if (action === 'getMeta') {
      var sheetNames = ss.getSheets().map(function (s) { return s.getName(); });
      return jsonResponse_({
        ok: true,
        title: ss.getName(),
        sheetNames: sheetNames
      });
    }

    if (action !== 'appendRows') {
      return jsonResponse_({ ok: false, error: 'Unsupported action: ' + action });
    }

    var headers = Array.isArray(payload.headers)
      ? payload.headers.map(function (h) { return String(h); })
      : [];
    var rows = Array.isArray(payload.rows) ? payload.rows : [];
    var requestedSheetName = payload.sheetName ? String(payload.sheetName).trim() : '';
    var allowHeaderMismatch = Boolean(payload.allowHeaderMismatch);

    var sheet = resolveTargetSheet_(ss, requestedSheetName);

    // Check Row 1 headers
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var row1Values = [];

    if (lastRow > 0 && lastCol > 0) {
      row1Values = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) {
        return String(v === null || v === undefined ? '' : v);
      });
      while (row1Values.length > 0 && row1Values[row1Values.length - 1] === '') {
        row1Values.pop();
      }
    }

    if (row1Values.length === 0) {
      if (headers.length > 0) {
        var headerRange = sheet.getRange(1, 1, 1, headers.length);
        headerRange.setNumberFormat('@');
        headerRange.setValues([headers]);
        headerRange.setFontWeight('bold');
      }
    } else if (headers.length > 0 && !allowHeaderMismatch) {
      var mismatch = row1Values.length !== headers.length;
      if (!mismatch) {
        for (var i = 0; i < headers.length; i++) {
          if (row1Values[i] !== headers[i]) {
            mismatch = true;
            break;
          }
        }
      }
      if (mismatch) {
        return jsonResponse_({
          ok: false,
          headerMismatch: {
            expected: headers,
            actual: row1Values
          },
          error:
            'Header mismatch on "' + sheet.getName() + '": expected [' +
            headers.join(', ') +
            '] but sheet has [' +
            row1Values.join(', ') +
            ']'
        });
      }
    }

    if (rows.length > 0) {
      var colCount = Math.max(headers.length, rows[0] ? rows[0].length : 0);
      if (colCount > 0) {
        var normalizedRows = rows.map(function (row) {
          var out = [];
          for (var c = 0; c < colCount; c++) {
            var val = Array.isArray(row) && c < row.length ? row[c] : '';
            out.push(val === null || val === undefined ? '' : String(val));
          }
          return out;
        });

        var startRow = Math.max(sheet.getLastRow() + 1, headers.length > 0 ? 2 : 1);
        var dataRange = sheet.getRange(startRow, 1, normalizedRows.length, colCount);
        // Set plain-text format before writing values so leading zeros and hex MACs stay text
        dataRange.setNumberFormat('@');
        dataRange.setValues(normalizedRows);
      }
    }

    return jsonResponse_({
      ok: true,
      appendedCount: rows.length,
      resolvedSheetName: sheet.getName(),
      spreadsheetTitle: ss.getName()
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? String(err.message) : String(err)
    });
  } finally {
    if (lockAcquired) {
      lock.releaseLock();
    }
  }
}
`;

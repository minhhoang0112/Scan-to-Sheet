export const APPS_SCRIPT_TEMPLATE = `/**
 * Scan-to-Sheet Google Apps Script Web App Bridge
 *
 * Deployment steps:
 * 1. Open your target Google Sheet -> Extensions -> Apps Script.
 * 2. Replace Code.gs with this script and Save.
 * 3. Click Deploy -> New deployment -> Select type: Web app.
 * 4. Execute as: Me | Who has access: Anyone.
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec) into Scan-to-Sheet.
 */

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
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
    if (action !== 'appendRows') {
      return jsonResponse_({ ok: false, error: 'Unsupported action: ' + action });
    }

    var headers = Array.isArray(payload.headers)
      ? payload.headers.map(function (h) { return String(h); })
      : [];
    var rows = Array.isArray(payload.rows) ? payload.rows : [];
    var requestedSheetName = payload.sheetName ? String(payload.sheetName).trim() : '';

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet;
    if (requestedSheetName) {
      sheet = ss.getSheetByName(requestedSheetName);
      if (!sheet) {
        sheet = ss.insertSheet(requestedSheetName);
      }
    } else {
      sheet = ss.getActiveSheet() || ss.getSheets()[0];
    }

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
    } else if (headers.length > 0) {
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
          error:
            'Header mismatch: expected [' +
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
      appendedCount: rows.length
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

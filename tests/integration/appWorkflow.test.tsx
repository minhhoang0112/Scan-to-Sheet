import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/App';
import { saveRecords } from '../../src/services/storage';
import type { ScanRecord } from '../../src/types/scan';

function makeSeedRecord(index: number): ScanRecord {
  const padded = String(index).padStart(4, '0');
  const sec = String(index % 60).padStart(2, '0');
  const min = String(Math.floor(index / 60) % 60).padStart(2, '0');
  return {
    id: `seed-${padded}`,
    sn: `WBCG01LC${padded}`,
    mac: `906D6275${padded}`,
    scannedAt: `2026-12-12T08:${min}:${sec}.000Z`,
    extras: {
      pn: `A90-${padded}`,
      mn: 'MT11-HW',
      notes: `Seeded device ${padded}`,
    },
    syncStatus: 'pending',
    sourceMode: 'multi',
    updatedAt: `2026-12-12T08:${min}:${sec}.000Z`,
  };
}

describe('M4 App Integration Workflows', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('switches modes, enforces Field-by-Field filtering & confirmation, and advances to MAC', async () => {
    const user = userEvent.setup();
    render(<App />);

    const modeField = screen.getByTestId('mode-field');
    const modeMulti = screen.getByTestId('mode-multi');
    expect(modeField).toHaveAttribute('aria-selected', 'true');
    expect(modeMulti).toHaveAttribute('aria-selected', 'false');

    await user.click(modeMulti);
    expect(modeMulti).toHaveAttribute('aria-selected', 'true');

    await user.click(modeField);
    expect(modeField).toHaveAttribute('aria-selected', 'true');

    // Switch to Hardware Scanner (wedge) and enable manual confirmation mode
    await user.click(screen.getByTestId('input-tab-wedge'));
    await user.click(screen.getByTestId('toggle-confirm-before-commit'));
    await user.click(screen.getByTestId('toggle-auto-commit'));
    const wedgeInput = screen.getByTestId('wedge-input') as HTMLInputElement;

    // While targeting SN, adjacent codes P/N, M/N, and UPC must be ignored
    for (const ignoredCode of ['A90-84400', 'MT11-HW', '810979018193']) {
      await user.clear(wedgeInput);
      await user.type(wedgeInput, ignoredCode);
      fireEvent.keyDown(wedgeInput, { key: 'Enter' });

      expect(screen.getByTestId('scanner-status-notice')).toHaveTextContent(/Đã bỏ qua/i);
      expect(screen.queryByTestId('confirm-scan-btn')).not.toBeInTheDocument();
      expect(screen.getByTestId('draft-sn-input')).toHaveValue('');
    }

    // Scanning a valid SN populates pending confirmation banner
    await user.clear(wedgeInput);
    await user.type(wedgeInput, 'Q3CE-C2GD-FJKB');
    fireEvent.keyDown(wedgeInput, { key: 'Enter' });

    expect(screen.getByTestId('pending-confirm-banner')).toHaveTextContent('Q3CE-C2GD-FJKB');
    await user.click(screen.getByTestId('confirm-scan-btn'));

    expect(screen.getByTestId('draft-sn-input')).toHaveValue('Q3CE-C2GD-FJKB');
    // Auto-advanced target to MAC
    expect(screen.getByTestId('target-pill-mac')).toHaveClass('active');

    // Scan MAC via Tab termination -> confirm -> Add to Batch
    await user.type(wedgeInput, '906D627532F9');
    fireEvent.keyDown(wedgeInput, { key: 'Tab' });
    expect(screen.getByTestId('pending-confirm-banner')).toHaveTextContent('906D627532F9');

    await user.click(screen.getByTestId('confirm-scan-btn'));
    expect(screen.getByTestId('draft-mac-input')).toHaveValue('906D627532F9');

    await user.click(screen.getByTestId('add-to-batch-btn'));
    const table = await screen.findByTestId('batch-table');
    expect(within(table).getByDisplayValue('Q3CE-C2GD-FJKB')).toBeInTheDocument();
    expect(within(table).getByDisplayValue('906D627532F9')).toBeInTheDocument();
  });

  it('supports Fast Auto-Advance out of the box (confirm off + auto-commit on) via wedge Enter and Tab', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('input-tab-wedge'));

    const wedgeInput = screen.getByTestId('wedge-input');
    await user.type(wedgeInput, 'WBCG01LC75TC');
    fireEvent.keyDown(wedgeInput, { key: 'Enter' });

    expect(screen.getByTestId('draft-sn-input')).toHaveValue('WBCG01LC75TC');
    expect(screen.getByTestId('target-pill-mac')).toHaveClass('active');

    await user.type(wedgeInput, '906D627532F9');
    fireEvent.keyDown(wedgeInput, { key: 'Tab' });

    await waitFor(() => {
      expect(screen.getByTestId('batch-counter')).toHaveTextContent('1 thiết bị');
    });
    expect(screen.getByTestId('draft-sn-input')).toHaveValue('');
    expect(screen.getByTestId('draft-mac-input')).toHaveValue('');
    const table = screen.getByTestId('batch-table');
    expect(within(table).getByDisplayValue('WBCG01LC75TC')).toBeInTheDocument();
    expect(within(table).getByDisplayValue('906D627532F9')).toBeInTheDocument();
  });

  it('configures optional columns and custom columns, updating Draft Card and Batch Table headers', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByTestId('open-columns-btn'));
    const modal = screen.getByTestId('columns-modal');

    await user.click(within(modal).getByTestId('column-toggle-pn'));
    await user.click(within(modal).getByTestId('column-toggle-mn'));
    await user.click(within(modal).getByTestId('column-toggle-notes'));

    await user.type(within(modal).getByTestId('new-column-label-input'), 'Rack Slot');
    await user.click(within(modal).getByTestId('add-custom-column-btn'));
    await user.click(within(modal).getByTestId('close-columns-btn'));

    expect(screen.getByTestId('draft-extra-pn-input')).toBeInTheDocument();
    expect(screen.getByTestId('draft-extra-mn-input')).toBeInTheDocument();
    expect(screen.getByTestId('draft-extra-notes-input')).toBeInTheDocument();
    expect(screen.getByTestId('draft-extra-rack_slot-input')).toBeInTheDocument();

    await user.type(screen.getByTestId('draft-sn-input'), 'Q3CE-C2GD-FJKB');
    await user.type(screen.getByTestId('draft-mac-input'), '906D627532F9');
    await user.type(screen.getByTestId('draft-extra-pn-input'), 'A90-84400');
    await user.type(screen.getByTestId('draft-extra-mn-input'), 'MT11-HW');
    await user.type(screen.getByTestId('draft-extra-notes-input'), 'Line A');
    await user.type(screen.getByTestId('draft-extra-rack_slot-input'), 'R4');
    await user.click(screen.getByTestId('add-to-batch-btn'));

    const table = await screen.findByTestId('batch-table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(headers).toEqual([
      '#',
      'SN',
      'MAC',
      'Timestamp',
      'P/N',
      'M/N',
      'Notes',
      'Rack Slot',
      'Trạng thái',
      'Thao tác',
    ]);
    expect(within(table).getByDisplayValue('A90-84400')).toBeInTheDocument();
    expect(within(table).getByDisplayValue('R4')).toBeInTheDocument();
  });

  it('handles 105+ device rows without caps, supports inline editing, search, and duplicate warnings', async () => {
    const user = userEvent.setup();
    const seeded = Array.from({ length: 105 }, (_, i) => makeSeedRecord(i + 1));
    await saveRecords(seeded);

    const { unmount } = render(<App />);

    const table = await screen.findByTestId('batch-table');
    expect(screen.getByTestId('batch-counter')).toHaveTextContent('105 thiết bị');
    expect(within(table).getAllByRole('row')).toHaveLength(106); // 1 header + 105 data rows

    // Typing duplicate SN triggers non-blocking duplicate warning badge
    await user.type(screen.getByTestId('draft-sn-input'), 'WBCG01LC0001');
    await user.type(screen.getByTestId('draft-mac-input'), 'AABBCCDDEEFF');
    expect(screen.getByTestId('duplicate-warning-badge')).toHaveTextContent(/SN đã có trong danh sách/i);

    await user.click(screen.getByTestId('add-to-batch-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('batch-counter')).toHaveTextContent('106 thiết bị');
    });
    expect(within(table).getAllByTestId('row-duplicate-sn-badge').length).toBeGreaterThanOrEqual(2);

    // Inline edit row 0 SN
    const firstSnCell = screen.getByTestId('batch-cell-sn-0') as HTMLInputElement;
    fireEvent.change(firstSnCell, { target: { value: 'EDITED-SN-0001' } });
    expect(firstSnCell.value).toBe('EDITED-SN-0001');

    // Search filters rows cleanly and clearing restores all 106 rows
    const searchInput = screen.getByTestId('batch-search-input');
    await user.type(searchInput, 'EDITED-SN-0001');
    expect(within(table).getAllByRole('row')).toHaveLength(2);

    await user.clear(searchInput);
    expect(within(table).getAllByRole('row')).toHaveLength(107);

    // Unmount and remount <App /> to confirm inline edit and 106 rows persist in storage
    unmount();
    render(<App />);
    const remountedTable = await screen.findByTestId('batch-table');
    expect(screen.getByTestId('batch-counter')).toHaveTextContent('106 thiết bị');
    expect(within(remountedTable).getByDisplayValue('EDITED-SN-0001')).toBeInTheDocument();
  }, 15000);
});

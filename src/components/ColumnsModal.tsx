import { useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Lock, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { ColumnConfig, ColumnKey } from '../types/scan';

export interface ColumnsModalProps {
  isOpen: boolean;
  columns: ColumnConfig[];
  onClose: () => void;
  onToggleColumn: (key: ColumnKey) => void;
  onUpdateLabel: (key: ColumnKey, label: string) => void;
  onUpdatePattern: (key: ColumnKey, customPattern: string) => void;
  onToggleScannable: (key: ColumnKey) => void;
  onAddCustomColumn: (label: string, customPattern?: string, scannable?: boolean) => void;
  onRemoveColumn: (key: ColumnKey) => void;
  onMoveColumn: (key: ColumnKey, direction: 'up' | 'down') => void;
  onResetColumns: () => void;
}

const PRESET_KEYS = new Set<string>(['sn', 'mac', 'scannedAt', 'pn', 'mn', 'notes']);

export function ColumnsModal({
  isOpen,
  columns,
  onClose,
  onToggleColumn,
  onUpdateLabel,
  onUpdatePattern,
  onToggleScannable,
  onAddCustomColumn,
  onRemoveColumn,
  onMoveColumn,
  onResetColumns,
}: ColumnsModalProps) {
  const [newLabel, setNewLabel] = useState('');
  const [newPattern, setNewPattern] = useState('');
  const [newScannable, setNewScannable] = useState(true);
  const [patternError, setPatternError] = useState('');

  if (!isOpen) return null;

  const sortedColumns = columns.slice().sort((a, b) => a.order - b.order);

  const handleAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newLabel.trim();
    if (!trimmed) return;

    const patternTrimmed = newPattern.trim();
    if (patternTrimmed) {
      try {
        new RegExp(patternTrimmed, 'i');
      } catch {
        setPatternError('Cú pháp Regex không hợp lệ.');
        return;
      }
    }

    setPatternError('');
    onAddCustomColumn(trimmed, patternTrimmed || undefined, newScannable);
    setNewLabel('');
    setNewPattern('');
    setNewScannable(true);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="columns-modal-title"
      data-testid="columns-modal"
    >
      <div className="modal-panel">
        <div className="modal-header">
          <h2 id="columns-modal-title" className="modal-title">
            Cấu hình cột hiển thị &amp; xuất file
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Đóng cửa sổ cấu hình cột"
            data-testid="close-columns-btn"
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.84rem' }}>
          Các cột được bật sẽ hiển thị đồng nhất ở Bảng danh sách, Google Sheets, file CSV và
          Excel (.xlsx). Các cột chính (SN, MAC, Timestamp) luôn bắt buộc.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {sortedColumns.map((col, idx) => {
            const isCore = col.required;
            const isCustom = !PRESET_KEYS.has(col.key);

            return (
              <div
                key={col.key}
                data-testid={`column-row-${col.key}`}
                style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--radius-md)',
                  padding: 'var(--space-2) var(--space-3)',
                  backgroundColor: col.enabled ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--space-2)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--space-2)',
                    flexWrap: 'wrap',
                  }}
                >
                  <label className="toggle-row" style={{ flex: '1 1 160px' }}>
                    <input
                      type="checkbox"
                      checked={col.enabled}
                      disabled={isCore}
                      onChange={() => onToggleColumn(col.key)}
                      data-testid={`column-toggle-${col.key}`}
                    />
                    <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                      {col.key}
                    </span>
                    {isCore && (
                      <span className="badge badge-neutral">
                        <Lock size={11} aria-hidden="true" />
                        Cột chính
                      </span>
                    )}
                  </label>

                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === 0}
                      onClick={() => onMoveColumn(col.key, 'up')}
                      aria-label={`Move ${col.label} up`}
                      data-testid={`column-up-${col.key}`}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === sortedColumns.length - 1}
                      onClick={() => onMoveColumn(col.key, 'down')}
                      aria-label={`Move ${col.label} down`}
                      data-testid={`column-down-${col.key}`}
                    >
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                    {isCustom && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => onRemoveColumn(col.key)}
                        aria-label={`Delete ${col.label}`}
                        data-testid={`column-remove-${col.key}`}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isCore ? '1fr' : '1fr 1fr',
                    gap: 'var(--space-2)',
                    alignItems: 'end',
                  }}
                >
                  <div className="field-group">
                    <label
                      htmlFor={`col-label-${col.key}`}
                      className="field-label"
                    >
                      Tên tiêu đề cột
                    </label>
                    <input
                      id={`col-label-${col.key}`}
                      type="text"
                      className="input"
                      style={{ minHeight: '36px' }}
                      value={col.label}
                      onChange={(e) => onUpdateLabel(col.key, e.target.value)}
                      data-testid={`column-label-${col.key}`}
                    />
                  </div>

                  {!isCore && (
                    <div className="field-group">
                      <label
                        htmlFor={`col-pattern-${col.key}`}
                        className="field-label"
                      >
                        Regex tự nhận diện (Tùy chọn)
                      </label>
                      <input
                        id={`col-pattern-${col.key}`}
                        type="text"
                        className="input input-mono"
                        style={{ minHeight: '36px' }}
                        placeholder="VD: ^LOC-[0-9]+$"
                        value={col.customPattern ?? ''}
                        onChange={(e) => onUpdatePattern(col.key, e.target.value)}
                        data-testid={`column-pattern-${col.key}`}
                      />
                    </div>
                  )}
                </div>

                {!isCore && (
                  <label className="toggle-row" style={{ fontSize: '0.78rem' }}>
                    <input
                      type="checkbox"
                      checked={col.scannable}
                      onChange={() => onToggleScannable(col.key)}
                      data-testid={`column-scannable-${col.key}`}
                    />
                    <span>Thêm vào vòng quét từng trường</span>
                  </label>
                )}
              </div>
            );
          })}
        </div>

        <form
          onSubmit={handleAddSubmit}
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 'var(--space-3)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>Thêm cột tùy chỉnh</div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 'var(--space-2)',
            }}
          >
            <div className="field-group">
              <label htmlFor="new-custom-col-label" className="field-label">
                Tên cột
              </label>
              <input
                id="new-custom-col-label"
                type="text"
                className="input"
                style={{ minHeight: '38px' }}
                placeholder="VD: Asset Tag hoặc Vị trí Rack"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                data-testid="new-column-label-input"
              />
            </div>

            <div className="field-group">
              <label htmlFor="new-custom-col-pattern" className="field-label">
                Mẫu Regex (Tùy chọn)
              </label>
              <input
                id="new-custom-col-pattern"
                type="text"
                className="input input-mono"
                style={{ minHeight: '38px' }}
                placeholder="VD: ^TAG-\\d+$"
                value={newPattern}
                onChange={(e) => {
                  setNewPattern(e.target.value);
                  setPatternError('');
                }}
                data-testid="new-column-pattern-input"
              />
            </div>
          </div>

          {patternError && (
            <div className="notice notice-danger">{patternError}</div>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={newScannable}
                onChange={(e) => setNewScannable(e.target.checked)}
              />
              <span>Cho phép quét mã vào cột này</span>
            </label>

            <div className="row-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onResetColumns}
                data-testid="reset-columns-btn"
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Mặc định</span>
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={!newLabel.trim()}
                data-testid="add-custom-column-btn"
              >
                <Plus size={14} aria-hidden="true" />
                <span>Thêm cột</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

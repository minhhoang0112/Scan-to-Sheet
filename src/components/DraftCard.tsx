import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Eraser,
  PlusCircle,
  X,
} from 'lucide-react';
import type {
  ColumnConfig,
  ColumnKey,
  DecodedCandidate,
  ScanMode,
  ScanRecord,
  ScannerPrefs,
} from '../types/scan';

export interface DraftRecordState {
  sn: string;
  mac: string;
  extras: Record<string, string>;
}

export interface PendingScanConfirmation {
  fieldKey: ColumnKey;
  fieldLabel: string;
  value: string;
  candidate: DecodedCandidate;
  sourceMode: 'field' | 'multi' | 'wedge';
}

export interface DraftCardProps {
  draft: DraftRecordState;
  scanMode: ScanMode;
  prefs: ScannerPrefs;
  activeTargetField: ColumnKey;
  scannableColumns: ColumnConfig[];
  optionalActiveColumns: ColumnConfig[];
  pendingConfirmation: PendingScanConfirmation | null;
  lastCandidates: DecodedCandidate[];
  duplicateInfo: { snDuplicate: boolean; macDuplicate: boolean };
  readyToAdd: boolean;
  lastSavedRecord: ScanRecord | null;
  onSelectTargetField: (key: ColumnKey) => void;
  onDraftChange: (key: ColumnKey, value: string) => void;
  onUpdatePrefs: (patch: Partial<ScannerPrefs>) => void;
  onConfirmPending: () => void;
  onDiscardPending: () => void;
  onAssignCandidate: (candidate: DecodedCandidate) => void;
  onAddToBatch: () => void;
  onClearDraft: () => void;
  onWedgeKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}

function getCandidateTag(candidate: DecodedCandidate): string {
  switch (candidate.fieldType) {
    case 'sn':
      return 'SN';
    case 'mac':
      return 'MAC';
    case 'pn':
      return 'P/N';
    case 'mn':
      return 'M/N';
    case 'upc':
      return 'UPC - Bỏ qua';
    case 'notes':
      return 'Notes';
    case 'custom':
      return candidate.matchedColumnKey
        ? String(candidate.matchedColumnKey).toUpperCase()
        : 'CUSTOM';
    case 'unknown':
    default:
      return candidate.confidence === 'low' ? 'Bỏ qua' : 'MÃ';
  }
}

export function DraftCard({
  draft,
  scanMode,
  prefs,
  activeTargetField,
  scannableColumns,
  optionalActiveColumns,
  pendingConfirmation,
  lastCandidates,
  duplicateInfo,
  readyToAdd,
  lastSavedRecord,
  onSelectTargetField,
  onDraftChange,
  onUpdatePrefs,
  onConfirmPending,
  onDiscardPending,
  onAssignCandidate,
  onAddToBatch,
  onClearDraft,
  onWedgeKeyDown,
}: DraftCardProps) {
  const hasAnyDraftValue =
    Boolean(draft.sn.trim()) ||
    Boolean(draft.mac.trim()) ||
    Object.values(draft.extras).some((v) => Boolean(v.trim()));

  const canCommit = Boolean(draft.sn.trim() || draft.mac.trim());

  const isFieldFilled = (key: ColumnKey): boolean => {
    if (key === 'sn') return Boolean(draft.sn.trim());
    if (key === 'mac') return Boolean(draft.mac.trim());
    return Boolean(draft.extras[key]?.trim());
  };

  return (
    <section className="card" aria-label="Thông tin thiết bị đang quét">
      {/* Compact Target Pills Row */}
      <div className="card-header">
        <div className="pill-row">
          {scannableColumns.map((col, idx) => {
            const isActive = col.key === activeTargetField;
            const filled = isFieldFilled(col.key);
            return (
              <button
                key={col.key}
                type="button"
                className={`field-pill ${isActive ? 'active' : ''} ${filled ? 'filled' : ''}`}
                data-testid={`target-pill-${col.key}`}
                onClick={() => onSelectTargetField(col.key)}
              >
                {filled && !isActive ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <span>{idx + 1}.</span>
                )}
                <span>{col.label}</span>
              </button>
            );
          })}
        </div>

        {readyToAdd && canCommit && (
          <span className="badge badge-synced">
            <CheckCircle2 size={12} aria-hidden="true" />
            Sẵn sàng lưu
          </span>
        )}
      </div>

      {/* Pending Confirmation Banner */}
      {pendingConfirmation && (
        <div className="notice notice-info" data-testid="pending-confirm-banner">
          <div style={{ fontWeight: 700 }}>
            Xác nhận {pendingConfirmation.fieldLabel}:{' '}
            <span className="mono">{pendingConfirmation.value}</span>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="confirm-scan-btn"
              onClick={onConfirmPending}
            >
              <Check size={14} aria-hidden="true" />
              <span>Xác nhận</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="discard-scan-btn"
              onClick={onDiscardPending}
            >
              <X size={14} aria-hidden="true" />
              <span>Bỏ qua</span>
            </button>
          </div>
        </div>
      )}

      {/* Duplicate Warning Badge */}
      {prefs.deduplicateMode === 'warn' &&
        (duplicateInfo.snDuplicate || duplicateInfo.macDuplicate) && (
          <div
            className="notice notice-warning"
            role="status"
            data-testid="duplicate-warning-badge"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
              <AlertTriangle size={15} aria-hidden="true" />
              <span>
                Trùng mã:{' '}
                {[
                  duplicateInfo.snDuplicate ? 'SN đã có trong danh sách' : '',
                  duplicateInfo.macDuplicate ? 'MAC đã có trong danh sách' : '',
                ]
                  .filter(Boolean)
                  .join(' & ')}
              </span>
            </div>
          </div>
        )}

      {/* Primary SN & MAC Inputs */}
      <div className="field-grid-2">
        <div className="field-group">
          <label htmlFor="draft-sn-input" className="field-label">
            <span>{scannableColumns.find((c) => c.key === 'sn')?.label ?? 'SN'}</span>
            {scanMode === 'field' && activeTargetField === 'sn' && (
              <span className="badge badge-syncing">Đang quét</span>
            )}
          </label>
          <div className="input-with-clear">
            <input
              id="draft-sn-input"
              type="text"
              className={`input input-mono ${
                scanMode === 'field' && activeTargetField === 'sn' ? 'input-active-target' : ''
              }`}
              style={{ paddingRight: draft.sn ? '34px' : undefined }}
              placeholder="VD: Q3CE-C2GD-FJKB"
              value={draft.sn}
              onFocus={() => onSelectTargetField('sn')}
              onChange={(e) => onDraftChange('sn', e.target.value)}
              onKeyDown={onWedgeKeyDown}
              data-testid="draft-sn-input"
              autoComplete="off"
            />
            {draft.sn && (
              <button
                type="button"
                className="input-clear-btn"
                onClick={() => onDraftChange('sn', '')}
                aria-label="Xóa SN"
                tabIndex={-1}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div className="field-group">
          <label htmlFor="draft-mac-input" className="field-label">
            <span>{scannableColumns.find((c) => c.key === 'mac')?.label ?? 'MAC'}</span>
            {scanMode === 'field' && activeTargetField === 'mac' && (
              <span className="badge badge-syncing">Đang quét</span>
            )}
          </label>
          <div className="input-with-clear">
            <input
              id="draft-mac-input"
              type="text"
              className={`input input-mono ${
                scanMode === 'field' && activeTargetField === 'mac' ? 'input-active-target' : ''
              }`}
              style={{ paddingRight: draft.mac ? '34px' : undefined }}
              placeholder="VD: 906D627532F9"
              value={draft.mac}
              onFocus={() => onSelectTargetField('mac')}
              onChange={(e) => onDraftChange('mac', e.target.value)}
              onKeyDown={onWedgeKeyDown}
              data-testid="draft-mac-input"
              autoComplete="off"
            />
            {draft.mac && (
              <button
                type="button"
                className="input-clear-btn"
                onClick={() => onDraftChange('mac', '')}
                aria-label="Xóa MAC"
                tabIndex={-1}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Enabled Optional Fields */}
      {optionalActiveColumns.length > 0 && (
        <div className="field-grid-2">
          {optionalActiveColumns.map((col) => {
            const isTarget = scanMode === 'field' && activeTargetField === col.key;
            return (
              <div className="field-group" key={col.key}>
                <label htmlFor={`draft-extra-${col.key}-input`} className="field-label">
                  <span>{col.label}</span>
                  {isTarget && <span className="badge badge-syncing">Đang quét</span>}
                </label>
                <input
                  id={`draft-extra-${col.key}-input`}
                  type="text"
                  className={`input ${col.scannable ? 'input-mono' : ''} ${
                    isTarget ? 'input-active-target' : ''
                  }`}
                  placeholder={`Nhập ${col.label}...`}
                  value={draft.extras[col.key] ?? ''}
                  onFocus={() => {
                    if (col.scannable) onSelectTargetField(col.key);
                  }}
                  onChange={(e) => onDraftChange(col.key, e.target.value)}
                  onKeyDown={col.scannable ? onWedgeKeyDown : undefined}
                  data-testid={`draft-extra-${col.key}-input`}
                  autoComplete="off"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Detected Candidate Chips */}
      {lastCandidates.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          <span className="field-label">
            <span>Mã vừa nhận ({lastCandidates.length}) — chạm để gán</span>
          </span>
          <div className="pill-row" data-testid="candidate-chips">
            {lastCandidates.map((cand, idx) => {
              const isIgnored =
                cand.fieldType === 'upc' ||
                cand.fieldType === 'unknown' ||
                cand.confidence === 'low';
              const tag = getCandidateTag(cand);

              return (
                <button
                  key={`${cand.normalizedValue}-${cand.symbology}-${idx}`}
                  type="button"
                  className={`candidate-chip ${isIgnored ? 'ignored' : ''}`}
                  onClick={() => onAssignCandidate(cand)}
                  title={`${cand.reason} — chạm để gán`}
                  data-testid={`candidate-chip-${idx}`}
                >
                  <span style={{ fontWeight: 700 }}>[{tag}]</span>
                  <span className="mono">{cand.normalizedValue}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Commit / Clear Actions */}
      <div className="row-actions">
        <button
          type="button"
          className={`btn ${readyToAdd || canCommit ? 'btn-success' : 'btn-primary'}`}
          style={{ flex: '1 1 160px' }}
          disabled={!canCommit}
          onClick={onAddToBatch}
          data-testid="add-to-batch-btn"
        >
          <PlusCircle size={16} aria-hidden="true" />
          <span>Lưu thiết bị</span>
        </button>

        <button
          type="button"
          className="btn"
          disabled={!hasAnyDraftValue && !pendingConfirmation}
          onClick={onClearDraft}
          data-testid="clear-draft-btn"
          title="Xóa dữ liệu đang nhập"
        >
          <Eraser size={15} aria-hidden="true" />
          <span>Xóa</span>
        </button>
      </div>

      {/* Compact Quick-Toggle Chips (1-tap speed controls without clutter) */}
      <div className="quick-chip-bar">
        <label className={`quick-chip ${prefs.autoCommitOnComplete ? 'on' : ''}`}>
          <input
            type="checkbox"
            checked={prefs.autoCommitOnComplete}
            onChange={(e) => onUpdatePrefs({ autoCommitOnComplete: e.target.checked })}
            data-testid="toggle-auto-commit"
          />
          <span>Tự lưu khi đủ SN &amp; MAC</span>
        </label>

        <label className={`quick-chip ${prefs.filterByFieldType ? 'on' : ''}`}>
          <input
            type="checkbox"
            checked={prefs.filterByFieldType}
            onChange={(e) => onUpdatePrefs({ filterByFieldType: e.target.checked })}
            data-testid="toggle-filter-by-field"
          />
          <span>Lọc đúng mã</span>
        </label>

        <label className={`quick-chip ${prefs.confirmBeforeCommit ? 'on' : ''}`}>
          <input
            type="checkbox"
            checked={prefs.confirmBeforeCommit}
            onChange={(e) => onUpdatePrefs({ confirmBeforeCommit: e.target.checked })}
            data-testid="toggle-confirm-before-commit"
          />
          <span>Hỏi xác nhận</span>
        </label>
      </div>

      {/* Live Last-Saved Confirmation Strip */}
      {lastSavedRecord && (
        <div className="last-saved-strip" data-testid="last-saved-strip">
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
            <CheckCircle2 size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span
              className="mono"
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontWeight: 600,
              }}
            >
              Vừa lưu: {lastSavedRecord.sn || '(không SN)'}
              {lastSavedRecord.mac ? ` · ${lastSavedRecord.mac}` : ''}
            </span>
          </div>
          <span
            className={`badge ${
              lastSavedRecord.syncStatus === 'synced'
                ? 'badge-synced'
                : lastSavedRecord.syncStatus === 'error'
                  ? 'badge-error'
                  : 'badge-pending'
            }`}
          >
            {lastSavedRecord.syncStatus === 'synced'
              ? 'Đã lên Sheet'
              : lastSavedRecord.syncStatus === 'error'
                ? 'Lỗi gửi'
                : 'Chờ gửi'}
          </span>
        </div>
      )}
    </section>
  );
}

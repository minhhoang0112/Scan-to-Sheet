import {
  CloudUpload,
  Columns3,
  FileSpreadsheet,
  FileText,
  Sliders,
  Volume2,
  X,
} from 'lucide-react';
import { playCommitBeep, unlockAudio } from '../services/soundFeedback';
import type { ColumnConfig, ColumnKey, ScannerPrefs } from '../types/scan';

export interface SettingsModalProps {
  isOpen: boolean;
  prefs: ScannerPrefs;
  columns: ColumnConfig[];
  isSheetConfigured: boolean;
  sheetSummary: string;
  recordCount: number;
  onClose: () => void;
  onUpdatePrefs: (patch: Partial<ScannerPrefs>) => void;
  onToggleColumn: (key: ColumnKey) => void;
  onOpenColumns: () => void;
  onOpenSync: () => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
}

export function SettingsModal({
  isOpen,
  prefs,
  columns,
  isSheetConfigured,
  sheetSummary,
  recordCount,
  onClose,
  onUpdatePrefs,
  onToggleColumn,
  onOpenColumns,
  onOpenSync,
  onExportCsv,
  onExportXlsx,
}: SettingsModalProps) {
  if (!isOpen) return null;

  const quickOptionalCols = columns.filter(
    (c) => c.key === 'pn' || c.key === 'mn' || c.key === 'notes',
  );

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      data-testid="settings-modal"
    >
      <div className="modal-panel">
        <div className="modal-header">
          <h2 id="settings-modal-title" className="modal-title">
            Cài đặt quét &amp; hệ thống
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            data-testid="close-settings-btn"
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        {/* Section 1: Sound & Haptic Feedback */}
        <div className="settings-section">
          <div className="settings-section-title">
            <Volume2 size={15} aria-hidden="true" />
            <span>Âm thanh &amp; Phản hồi khi quét</span>
          </div>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Tiếng bíp khi quét mã</span>
              <span className="setting-switch-desc">
                Phát tiếng bíp ngắn khi nhận SN/MAC và bíp đôi khi lưu thiết bị
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.soundEnabled}
              onChange={(e) => {
                unlockAudio();
                onUpdatePrefs({ soundEnabled: e.target.checked });
              }}
              data-testid="setting-sound-toggle"
            />
          </label>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Rung điện thoại khi quét</span>
              <span className="setting-switch-desc">
                Hỗ trợ rung phản hồi trên trình duyệt di động Android
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.vibrateEnabled}
              onChange={(e) => onUpdatePrefs({ vibrateEnabled: e.target.checked })}
              data-testid="setting-vibrate-toggle"
            />
          </label>

          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                unlockAudio();
                playCommitBeep({ soundEnabled: true, vibrateEnabled: prefs.vibrateEnabled });
              }}
              data-testid="test-beep-btn"
            >
              <Volume2 size={14} aria-hidden="true" />
              <span>Thử tiếng bíp</span>
            </button>
          </div>
        </div>

        {/* Section 2: Scanning Behavior */}
        <div className="settings-section">
          <div className="settings-section-title">
            <Sliders size={15} aria-hidden="true" />
            <span>Tối ưu thao tác quét</span>
          </div>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Tự lưu khi đủ SN &amp; MAC</span>
              <span className="setting-switch-desc">
                Quét xong SN và MAC là tự động thêm vào danh sách, không cần bấm Lưu
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.autoCommitOnComplete}
              onChange={(e) => onUpdatePrefs({ autoCommitOnComplete: e.target.checked })}
            />
          </label>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Hỏi xác nhận trước khi điền</span>
              <span className="setting-switch-desc">
                Bật nếu muốn kiểm tra kỹ từng mã trước khi nhận (tắt để quét nhanh)
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.confirmBeforeCommit}
              onChange={(e) => onUpdatePrefs({ confirmBeforeCommit: e.target.checked })}
            />
          </label>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Lọc đúng định dạng trường</span>
              <span className="setting-switch-desc">
                Tự bỏ qua mã P/N, M/N, UPC khi đang quét SN hoặc MAC
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.filterByFieldType}
              onChange={(e) => onUpdatePrefs({ filterByFieldType: e.target.checked })}
            />
          </label>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">
                Chặn camera quét trùng máy đã có trong danh sách
              </span>
              <span className="setting-switch-desc">
                Tự bỏ qua nếu camera chiếu lại hộp đã quét (tránh tạo dòng thừa)
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.blockCameraDuplicates}
              onChange={(e) =>
                onUpdatePrefs({ blockCameraDuplicates: e.target.checked })
              }
              data-testid="setting-block-camera-dup-toggle"
            />
          </label>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">Cảnh báo trùng SN / MAC</span>
              <span className="setting-switch-desc">
                Hiện cảnh báo nếu mã nhập tay hoặc máy quét đã tồn tại trong danh sách
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.deduplicateMode === 'warn'}
              onChange={(e) =>
                onUpdatePrefs({
                  deduplicateMode: e.target.checked ? 'warn' : 'allow',
                })
              }
            />
          </label>
        </div>

        {/* Section 3: Google Sheets Auto-Sync */}
        <div className="settings-section">
          <div className="settings-section-title">
            <CloudUpload size={15} aria-hidden="true" />
            <span>Kết nối Google Sheets</span>
            <span
              className={`badge ${isSheetConfigured ? 'badge-synced' : 'badge-neutral'}`}
            >
              {isSheetConfigured ? 'Đã cấu hình' : 'Chưa kết nối'}
            </span>
          </div>

          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {sheetSummary}
          </div>

          <label className="setting-switch-row">
            <div className="setting-switch-text">
              <span className="setting-switch-label">
                Tự động bắn thẳng lên Google Sheet khi lưu
              </span>
              <span className="setting-switch-desc">
                Mỗi khi lưu xong 1 thiết bị sẽ tự gửi ngay (lỗi mạng vẫn giữ nguyên để gửi lại)
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.autoSyncOnCommit}
              onChange={(e) => onUpdatePrefs({ autoSyncOnCommit: e.target.checked })}
              data-testid="setting-auto-sync-toggle"
            />
          </label>

          <div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                onClose();
                onOpenSync();
              }}
            >
              <CloudUpload size={14} aria-hidden="true" />
              <span>Cấu hình kết nối Google Sheets</span>
            </button>
          </div>
        </div>

        {/* Section 4: Quick Columns */}
        <div className="settings-section">
          <div className="settings-section-title">
            <Columns3 size={15} aria-hidden="true" />
            <span>Cột dữ liệu tùy chọn</span>
          </div>

          <div className="pill-row">
            {quickOptionalCols.map((col) => (
              <label key={col.key} className={`quick-chip ${col.enabled ? 'on' : ''}`}>
                <input
                  type="checkbox"
                  checked={col.enabled}
                  onChange={() => onToggleColumn(col.key)}
                />
                <span>{col.label}</span>
              </label>
            ))}
          </div>

          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onClose();
                onOpenColumns();
              }}
            >
              <Columns3 size={14} aria-hidden="true" />
              <span>Tùy chỉnh cột nâng cao (thêm cột, đổi thứ tự, Regex)</span>
            </button>
          </div>
        </div>

        {/* Section 5: Quick Export */}
        <div className="row-actions">
          <button
            type="button"
            className="btn btn-sm"
            style={{ flex: '1 1 140px' }}
            disabled={recordCount === 0}
            onClick={onExportCsv}
          >
            <FileText size={14} aria-hidden="true" />
            <span>Tải CSV ({recordCount})</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-success"
            style={{ flex: '1 1 140px' }}
            disabled={recordCount === 0}
            onClick={onExportXlsx}
          >
            <FileSpreadsheet size={14} aria-hidden="true" />
            <span>Tải Excel (.xlsx) ({recordCount})</span>
          </button>
        </div>
      </div>
    </div>
  );
}

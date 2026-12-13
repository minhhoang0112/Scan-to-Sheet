import {
  CloudUpload,
  Columns3,
  ScanBarcode,
  Settings,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { BatchStats } from '../hooks/useBatchRecords';

export interface HeaderBarProps {
  stats: BatchStats;
  soundEnabled: boolean;
  isSheetConfigured: boolean;
  onToggleSound: () => void;
  onOpenSettings: () => void;
  onOpenColumns: () => void;
  onOpenSync: () => void;
}

export function HeaderBar({
  stats,
  soundEnabled,
  isSheetConfigured,
  onToggleSound,
  onOpenSettings,
  onOpenColumns,
  onOpenSync,
}: HeaderBarProps) {
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="app-header-top-row">
          <div className="app-brand">
            <span className="app-logo-mark" aria-hidden="true">
              <ScanBarcode size={18} />
            </span>
            <h1 className="app-title">Scan-to-Sheet</h1>
          </div>

          <div className="header-actions">
            <button
              type="button"
              className="btn btn-sm btn-icon btn-dark-ghost"
              onClick={onToggleSound}
              title={soundEnabled ? 'Tắt tiếng bíp' : 'Bật tiếng bíp'}
              aria-label={soundEnabled ? 'Tắt tiếng bíp' : 'Bật tiếng bíp'}
              data-testid="toggle-sound-btn"
            >
              {soundEnabled ? (
                <Volume2 size={16} aria-hidden="true" />
              ) : (
                <VolumeX size={16} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              className="btn btn-sm btn-dark-ghost header-action-btn"
              data-testid="open-settings-btn"
              onClick={onOpenSettings}
              title="Cài đặt quét & âm thanh"
              aria-label="Cài đặt quét và âm thanh"
            >
              <Settings size={15} aria-hidden="true" />
              <span className="header-label-desktop">Cài đặt</span>
            </button>

            <button
              type="button"
              className="btn btn-sm btn-dark-ghost header-action-btn"
              data-testid="open-columns-btn"
              onClick={onOpenColumns}
              title="Cấu hình cột dữ liệu"
              aria-label="Cấu hình cột dữ liệu"
            >
              <Columns3 size={15} aria-hidden="true" />
              <span className="header-label-desktop">Cột</span>
            </button>

            <button
              type="button"
              className="btn btn-sm btn-primary header-action-btn"
              data-testid="open-sync-btn"
              onClick={onOpenSync}
              title="Đồng bộ & Xuất"
              aria-label="Đồng bộ và Xuất"
            >
              <CloudUpload size={15} aria-hidden="true" />
              <span className="header-label-desktop">
                Đồng bộ &amp; Xuất{stats.unsent > 0 ? ` (${stats.unsent})` : ''}
              </span>
              {stats.unsent > 0 && (
                <span className="header-count-mobile">{stats.unsent}</span>
              )}
            </button>
          </div>
        </div>

        <div className="header-stats-wrap">
          <span className="header-stats" data-testid="batch-counter">
            <span
              className={`sheet-dot ${isSheetConfigured ? 'connected' : 'disconnected'}`}
              title={
                isSheetConfigured
                  ? 'Đã cấu hình Google Sheets'
                  : 'Chưa cấu hình Google Sheets'
              }
            />
            <span>{stats.total} thiết bị</span>
            <span aria-hidden="true">|</span>
            <span>{stats.unsent} chưa gửi</span>
          </span>
          <span className="header-sheet-label-mobile">
            {isSheetConfigured ? 'Đã kết nối Sheet' : 'Chưa kết nối Sheet'}
          </span>
        </div>
      </div>
    </header>
  );
}

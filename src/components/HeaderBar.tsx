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
        <div className="app-brand">
          <span className="app-logo-mark" aria-hidden="true">
            <ScanBarcode size={18} />
          </span>
          <h1 className="app-title">Scan-to-Sheet</h1>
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
            className="btn btn-sm btn-dark-ghost"
            data-testid="open-settings-btn"
            onClick={onOpenSettings}
            title="Cài đặt quét & âm thanh"
          >
            <Settings size={15} aria-hidden="true" />
            <span className="header-label-desktop">Cài đặt</span>
          </button>

          <button
            type="button"
            className="btn btn-sm btn-dark-ghost"
            data-testid="open-columns-btn"
            onClick={onOpenColumns}
            title="Cấu hình cột dữ liệu"
          >
            <Columns3 size={15} aria-hidden="true" />
            <span className="header-label-desktop">Cột</span>
          </button>

          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="open-sync-btn"
            onClick={onOpenSync}
          >
            <CloudUpload size={15} aria-hidden="true" />
            <span>
              <span className="header-label-desktop">Đồng bộ &amp; Xuất</span>
              <span className="sr-only-mobile">
                {stats.unsent > 0 ? ` (${stats.unsent})` : ''}
              </span>
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}

import { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudUpload,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { BatchStats } from '../hooks/useBatchRecords';
import { normalizeMac } from '../services/barcodeClassifier';
import type { ColumnConfig, ColumnKey, ScanRecord, SyncStatus } from '../types/scan';

export type StatusFilter = 'all' | 'pending' | 'error' | 'synced';

export interface BatchTableProps {
  records: ScanRecord[];
  activeColumns: ColumnConfig[];
  stats: BatchStats;
  snCounts: Map<string, number>;
  macCounts: Map<string, number>;
  searchQuery: string;
  statusFilter: StatusFilter;
  onSearchChange: (value: string) => void;
  onStatusFilterChange: (status: StatusFilter) => void;
  onUpdateField: (id: string, key: ColumnKey, value: string) => void;
  onDeleteRecord: (id: string) => void;
  onClearSynced: () => void;
  onClearAll: () => void;
  onOpenSync: () => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderStatusBadge(status: SyncStatus, syncError?: string) {
  switch (status) {
    case 'synced':
      return (
        <span className="badge badge-synced">
          <CheckCircle2 size={12} aria-hidden="true" />
          Đã gửi
        </span>
      );
    case 'syncing':
      return (
        <span className="badge badge-syncing">
          <Clock size={12} aria-hidden="true" />
          Đang gửi
        </span>
      );
    case 'error':
      return (
        <span className="badge badge-error" title={syncError || 'Gửi thất bại'}>
          <XCircle size={12} aria-hidden="true" />
          Lỗi
        </span>
      );
    case 'pending':
    default:
      return (
        <span className="badge badge-pending">
          <Clock size={12} aria-hidden="true" />
          Chờ gửi
        </span>
      );
  }
}

interface BatchTableRowProps {
  record: ScanRecord;
  index: number;
  activeColumns: ColumnConfig[];
  isDupSn: boolean;
  isDupMac: boolean;
  onUpdateField: (id: string, key: ColumnKey, value: string) => void;
  onDeleteRecord: (id: string) => void;
}

const BatchTableRow = memo(function BatchTableRow({
  record,
  index,
  activeColumns,
  isDupSn,
  isDupMac,
  onUpdateField,
  onDeleteRecord,
}: BatchTableRowProps) {
  return (
    <tr data-testid={`batch-row-${record.id}`}>
      <td className="mono" style={{ color: 'var(--text-muted)', width: '38px' }}>
        {index + 1}
      </td>

      {activeColumns.map((col) => {
        if (col.key === 'scannedAt') {
          return (
            <td
              key={col.key}
              className="mono"
              style={{
                fontSize: '0.76rem',
                whiteSpace: 'nowrap',
                color: 'var(--text-secondary)',
              }}
              title={record.scannedAt}
            >
              {formatTimestamp(record.scannedAt)}
            </td>
          );
        }

        const cellValue =
          col.key === 'sn'
            ? record.sn
            : col.key === 'mac'
              ? record.mac
              : record.extras?.[col.key] ?? '';

        return (
          <td key={col.key}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <input
                type="text"
                className="cell-input"
                aria-label={`${col.label} row ${index + 1}`}
                value={cellValue}
                onChange={(e) => onUpdateField(record.id, col.key, e.target.value)}
                data-testid={`batch-cell-${col.key}-${index}`}
              />
              {col.key === 'sn' && isDupSn && (
                <span
                  className="badge badge-pending"
                  title="Trùng SN trong danh sách"
                  data-testid="row-duplicate-sn-badge"
                >
                  <AlertTriangle size={11} aria-hidden="true" />
                  Trùng
                </span>
              )}
              {col.key === 'mac' && isDupMac && (
                <span
                  className="badge badge-pending"
                  title="Trùng MAC trong danh sách"
                  data-testid="row-duplicate-mac-badge"
                >
                  <AlertTriangle size={11} aria-hidden="true" />
                  Trùng
                </span>
              )}
            </div>
          </td>
        );
      })}

      <td>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          {renderStatusBadge(record.syncStatus, record.syncError)}
          {record.syncStatus === 'error' && record.syncError && (
            <span
              style={{
                fontSize: '0.7rem',
                color: 'var(--color-danger)',
                maxWidth: '150px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={record.syncError}
            >
              {record.syncError}
            </span>
          )}
        </div>
      </td>

      <td>
        <button
          type="button"
          className="btn btn-sm btn-danger"
          onClick={() => onDeleteRecord(record.id)}
          aria-label={`Xóa dòng ${index + 1}`}
          data-testid={`delete-row-${index}`}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </td>
    </tr>
  );
});

export function BatchTable({
  records,
  activeColumns,
  stats,
  snCounts,
  macCounts,
  searchQuery,
  statusFilter,
  onSearchChange,
  onStatusFilterChange,
  onUpdateField,
  onDeleteRecord,
  onClearSynced,
  onClearAll,
  onOpenSync,
}: BatchTableProps) {
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const filteredRecords = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return records.filter((record) => {
      if (statusFilter !== 'all' && record.syncStatus !== statusFilter) {
        return false;
      }
      if (!query) return true;

      if (record.sn.toLowerCase().includes(query)) return true;
      if (record.mac.toLowerCase().includes(query)) return true;
      if (record.scannedAt.toLowerCase().includes(query)) return true;

      for (const value of Object.values(record.extras ?? {})) {
        if (value.toLowerCase().includes(query)) return true;
      }
      return false;
    });
  }, [records, searchQuery, statusFilter]);

  return (
    <section className="card" aria-label="Danh sách thiết bị đã quét" id="batch-section">
      <div className="card-header">
        <h2 className="card-title">
          <span>Danh sách đã quét ({filteredRecords.length})</span>
          {stats.error > 0 && (
            <span className="badge badge-error">{stats.error} lỗi</span>
          )}
          {stats.synced > 0 && (
            <span className="badge badge-synced">{stats.synced} đã gửi</span>
          )}
        </h2>

        <div className="row-actions">
          {stats.unsent > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={onOpenSync}
              data-testid="table-quick-sync-btn"
            >
              <CloudUpload size={14} aria-hidden="true" />
              <span>Gửi Sheet ({stats.unsent})</span>
            </button>
          )}
          {stats.synced > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClearSynced}
              data-testid="clear-synced-btn"
            >
              Xóa đã gửi
            </button>
          )}
          {records.length > 0 && !confirmClearAll && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => setConfirmClearAll(true)}
              data-testid="clear-all-btn"
            >
              Xóa hết
            </button>
          )}
          {confirmClearAll && (
            <div className="row-actions">
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  onClearAll();
                  setConfirmClearAll(false);
                }}
                data-testid="confirm-clear-all-btn"
              >
                Xác nhận ({records.length})
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConfirmClearAll(false)}
              >
                Hủy
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="batch-toolbar">
        <div style={{ position: 'relative', flex: '1 1 200px' }}>
          <Search
            size={15}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '10px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
              pointerEvents: 'none',
            }}
          />
          <input
            type="search"
            className="input"
            style={{ paddingLeft: '32px', minHeight: '38px' }}
            placeholder="Tìm SN, MAC, P/N, M/N, Notes..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            data-testid="batch-search-input"
          />
        </div>

        <select
          aria-label="Lọc theo trạng thái đồng bộ"
          className="select"
          style={{ width: 'auto', minWidth: '130px', minHeight: '38px' }}
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value as StatusFilter)}
          data-testid="batch-status-filter"
        >
          <option value="all">Tất cả ({stats.total})</option>
          <option value="pending">Chờ gửi ({stats.pending})</option>
          <option value="error">Lỗi ({stats.error})</option>
          <option value="synced">Đã gửi ({stats.synced})</option>
        </select>
      </div>

      {filteredRecords.length === 0 ? (
        <div
          className="notice"
          style={{
            textAlign: 'center',
            padding: 'var(--space-5)',
            color: 'var(--text-muted)',
          }}
          data-testid="batch-empty-state"
        >
          {records.length === 0
            ? 'Chưa có thiết bị nào. Đưa Camera vào mã SN & MAC để bắt đầu quét ngay.'
            : 'Không tìm thấy dòng nào khớp bộ lọc.'}
        </div>
      ) : (
        <div className="batch-table-wrap">
          <table className="batch-table" data-testid="batch-table">
            <thead>
              <tr>
                <th>#</th>
                {activeColumns.map((col) => (
                  <th key={col.key}>{col.label}</th>
                ))}
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecords.map((record, index) => {
                const snKey = record.sn.trim().toUpperCase();
                const macKey = record.mac.trim() ? normalizeMac(record.mac) : '';
                const isDupSn = Boolean(snKey && (snCounts.get(snKey) ?? 0) > 1);
                const isDupMac = Boolean(macKey && (macCounts.get(macKey) ?? 0) > 1);

                return (
                  <BatchTableRow
                    key={record.id}
                    record={record}
                    index={index}
                    activeColumns={activeColumns}
                    isDupSn={isDupSn}
                    isDupMac={isDupMac}
                    onUpdateField={onUpdateField}
                    onDeleteRecord={onDeleteRecord}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

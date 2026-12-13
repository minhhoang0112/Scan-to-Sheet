import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  FileSpreadsheet,
  FileText,
  LogIn,
  LogOut,
  RefreshCw,
  X,
} from 'lucide-react';
import { APPS_SCRIPT_TEMPLATE } from '../constants/appsScriptTemplate';
import type { BatchStats } from '../hooks/useBatchRecords';
import {
  fetchSpreadsheetMetaViaAppsScript,
  syncRecordsWithAppsScript,
  validateAppsScriptUrl,
} from '../services/appsScriptSync';
import { downloadCsv, downloadXlsx } from '../services/exportService';
import {
  fetchSpreadsheetMeta,
  parseSpreadsheetId,
  syncRecordsWithOAuth,
} from '../services/googleSheetsOAuth';
import type {
  AppsScriptConfig,
  ColumnConfig,
  GoogleOAuthConfig,
  ScanRecord,
  SyncConfig,
  SyncMode,
  SyncResult,
} from '../types/scan';

export interface SyncExportModalProps {
  isOpen: boolean;
  records: ScanRecord[];
  columns: ColumnConfig[];
  stats: BatchStats;
  syncConfig: SyncConfig;
  accessToken: string;
  authStatusMessage: string;
  isSigningIn: boolean;
  autoSyncOnCommit: boolean;
  onClose: () => void;
  onSetSyncMode: (mode: SyncMode) => void;
  onUpdateOAuthConfig: (patch: Partial<GoogleOAuthConfig>) => void;
  onUpdateAppsScriptConfig: (patch: Partial<AppsScriptConfig>) => void;
  onToggleAutoSync: (enabled: boolean) => void;
  onSignInGoogle: () => Promise<string | null>;
  onClearAccessToken: (reason?: string) => void;
  onChunkSynced: (syncedIds: string[]) => Promise<void>;
  onRecordsError: (failedIds: string[], errorMessage: string) => Promise<void>;
}

export function SyncExportModal({
  isOpen,
  records,
  columns,
  stats,
  syncConfig,
  accessToken,
  authStatusMessage,
  isSigningIn,
  autoSyncOnCommit,
  onClose,
  onSetSyncMode,
  onUpdateOAuthConfig,
  onUpdateAppsScriptConfig,
  onToggleAutoSync,
  onSignInGoogle,
  onClearAccessToken,
  onChunkSynced,
  onRecordsError,
}: SyncExportModalProps) {
  const [availableTabs, setAvailableTabs] = useState<string[]>([]);
  const [bridgeTabs, setBridgeTabs] = useState<string[]>([]);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState('');

  const [isSyncing, setIsSyncing] = useState(false);
  const isSyncingRef = useRef(false);
  const [lastSyncResult, setLastSyncResult] = useState<SyncResult | null>(null);
  const [headerMismatch, setHeaderMismatch] = useState<{
    expected: string[];
    actual: string[];
  } | null>(null);

  const [showTemplate, setShowTemplate] = useState(false);
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [showAdvancedBridge, setShowAdvancedBridge] = useState(false);
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const [exportScope, setExportScope] = useState<'all' | 'unsent'>('all');

  if (!isOpen) return null;

  const isLanIpHost =
    typeof window !== 'undefined' &&
    /^(\d{1,3}\.){3}\d{1,3}$/.test(window.location.hostname) &&
    window.location.hostname !== '127.0.0.1';
  const hasConfiguredClientId = Boolean(syncConfig.oauth.clientId.trim());
  const hasConfiguredBridgeUrl = validateAppsScriptUrl(syncConfig.appsScript.webAppUrl);

  const unsentRecords = records.filter(
    (r) => r.syncStatus === 'pending' || r.syncStatus === 'error',
  );
  const exportRecords = exportScope === 'unsent' ? unsentRecords : records;

  const handleLoadTabs = async () => {
    setMetaError('');
    const parsedId = parseSpreadsheetId(
      syncConfig.oauth.spreadsheetId || syncConfig.oauth.spreadsheetInput,
    );
    if (!parsedId) {
      setMetaError('Hãy nhập link Google Sheets hoặc Spreadsheet ID hợp lệ.');
      return;
    }
    if (!accessToken.trim()) {
      setMetaError('Hãy đăng nhập Google trước khi tải danh sách tab Sheet.');
      return;
    }

    setIsLoadingMeta(true);
    try {
      const meta = await fetchSpreadsheetMeta(accessToken, parsedId);
      setAvailableTabs(meta.sheetNames);
      onUpdateOAuthConfig({
        spreadsheetId: parsedId,
        spreadsheetTitle: meta.title,
        sheetName:
          meta.sheetNames.includes(syncConfig.oauth.sheetName)
            ? syncConfig.oauth.sheetName
            : meta.sheetNames[0] || syncConfig.oauth.sheetName || 'Sheet1',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không tải được danh sách tab Sheet';
      setMetaError(msg);
      if (msg.includes('401')) {
        onClearAccessToken(msg);
      }
    } finally {
      setIsLoadingMeta(false);
    }
  };

  const handleOAuthSync = async (allowHeaderMismatch = false) => {
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsSyncing(true);
    setHeaderMismatch(null);
    setLastSyncResult(null);

    try {
      const result = await syncRecordsWithOAuth({
        records,
        columns,
        config: syncConfig.oauth,
        chunkSize: syncConfig.chunkSize,
        accessToken,
        allowHeaderMismatch,
        onChunkSynced,
        onResolvedSheetName: (resolvedName, resolvedTitle) => {
          onUpdateOAuthConfig({
            sheetName: resolvedName,
            ...(resolvedTitle ? { spreadsheetTitle: resolvedTitle } : {}),
          });
        },
      });

      setLastSyncResult(result);

      if (result.authExpired) {
        onClearAccessToken(result.errorMessage);
      }
      if (result.headerMismatch) {
        setHeaderMismatch(result.headerMismatch);
      }
      if (result.failedIds.length > 0 && result.errorMessage && !result.headerMismatch) {
        await onRecordsError(result.failedIds, result.errorMessage);
      }
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  };

  const handleLoadBridgeTabs = async () => {
    setMetaError('');
    const sheetInput =
      syncConfig.appsScript.spreadsheetId || syncConfig.appsScript.spreadsheetInput || '';
    const parsedId = parseSpreadsheetId(sheetInput);
    if (!parsedId) {
      setMetaError('Hãy dán link Google Sheets (docs.google.com/spreadsheets/d/...) hợp lệ.');
      return;
    }

    setIsLoadingMeta(true);
    try {
      const meta = await fetchSpreadsheetMetaViaAppsScript(
        syncConfig.appsScript.webAppUrl,
        parsedId,
      );
      setBridgeTabs(meta.sheetNames);
      onUpdateAppsScriptConfig({
        spreadsheetId: parsedId,
        spreadsheetTitle: meta.title,
        sheetName:
          syncConfig.appsScript.sheetName &&
          meta.sheetNames.includes(syncConfig.appsScript.sheetName)
            ? syncConfig.appsScript.sheetName
            : meta.sheetNames[0] || syncConfig.appsScript.sheetName || 'Sheet1',
      });
    } catch (err) {
      setMetaError(
        err instanceof Error
          ? err.message
          : 'Không tải được tab Sheet. Hãy kiểm tra link đã bật quyền "Người chỉnh sửa" chưa.',
      );
    } finally {
      setIsLoadingMeta(false);
    }
  };

  const handleAppsScriptSync = async (allowHeaderMismatch = false) => {
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsSyncing(true);
    setHeaderMismatch(null);
    setLastSyncResult(null);

    try {
      const result = await syncRecordsWithAppsScript({
        records,
        columns,
        config: syncConfig.appsScript,
        chunkSize: syncConfig.chunkSize,
        allowHeaderMismatch,
        onChunkSynced,
        onResolvedSheetMeta: (resolvedSheetName, spreadsheetTitle) => {
          onUpdateAppsScriptConfig({
            sheetName: resolvedSheetName,
            ...(spreadsheetTitle ? { spreadsheetTitle } : {}),
          });
        },
      });

      setLastSyncResult(result);
      if (result.headerMismatch) {
        setHeaderMismatch(result.headerMismatch);
      }
      if (result.failedIds.length > 0 && result.errorMessage && !result.headerMismatch) {
        await onRecordsError(result.failedIds, result.errorMessage);
      }
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  };

  const handleCopyTemplate = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(APPS_SCRIPT_TEMPLATE);
      }
      setCopiedTemplate(true);
      window.setTimeout(() => setCopiedTemplate(false), 2000);
    } catch {
      setCopiedTemplate(false);
    }
  };

  const appsScriptUrl = syncConfig.appsScript.webAppUrl;
  const isSpreadsheetUrlPastedInAppsScript = /docs\.google\.com\/spreadsheets/i.test(
    appsScriptUrl,
  );
  const isAppsScriptUrlValid =
    !appsScriptUrl.trim() ||
    (!isSpreadsheetUrlPastedInAppsScript && validateAppsScriptUrl(appsScriptUrl));

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-modal-title"
      data-testid="sync-modal"
    >
      <div className="modal-panel">
        <div className="modal-header">
          <h2 id="sync-modal-title" className="modal-title">
            Đồng bộ Google Sheets &amp; Xuất file
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            data-testid="close-sync-btn"
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="segmented-group" role="tablist" aria-label="Phương thức đồng bộ Google Sheets">
          <button
            type="button"
            role="tab"
            aria-selected={syncConfig.mode === 'apps_script'}
            className={`segmented-btn ${syncConfig.mode === 'apps_script' ? 'active' : ''}`}
            onClick={() => onSetSyncMode('apps_script')}
            data-testid="sync-tab-apps-script"
          >
            <span>Dán link Sheet (Nhanh)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={syncConfig.mode === 'oauth'}
            className={`segmented-btn ${syncConfig.mode === 'oauth' ? 'active' : ''}`}
            onClick={() => onSetSyncMode('oauth')}
            data-testid="sync-tab-oauth"
          >
            <span>Đăng nhập Google</span>
          </button>
        </div>

        {/* Mode 1: Direct Google OAuth */}
        {syncConfig.mode === 'oauth' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {!accessToken && isLanIpHost && (
              <div className="notice notice-warning" style={{ fontSize: '0.78rem' }}>
                <div>
                  <strong>Đang truy cập qua IP mạng LAN ({window.location.hostname}):</strong>{' '}
                  Google chỉ cho phép đăng nhập OAuth trên <code>localhost</code> hoặc tên miền
                  HTTPS công khai (GitHub Pages / Netlify).
                </div>
                <div>
                  Trên điện thoại trong mạng LAN, bạn có thể dùng tạm tab{' '}
                  <strong>Apps Script</strong> hoặc đẩy web lên GitHub Pages để đăng nhập Google
                  trực tiếp trên điện thoại.
                </div>
              </div>
            )}

            <div className="row-actions" style={{ justifyContent: 'space-between' }}>
              {accessToken ? (
                <>
                  <span className="badge badge-synced" data-testid="oauth-connected-badge">
                    <CheckCircle2 size={13} aria-hidden="true" />
                    Đã đăng nhập Google
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onClearAccessToken('Đã đăng xuất khỏi tài khoản Google.')}
                    data-testid="google-signout-btn"
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Đăng xuất</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: '1 1 auto' }}
                  disabled={isSigningIn}
                  onClick={() => void onSignInGoogle()}
                  data-testid="google-signin-btn"
                >
                  <LogIn size={16} aria-hidden="true" />
                  <span>{isSigningIn ? 'Đang đăng nhập...' : 'Đăng nhập bằng Google'}</span>
                </button>
              )}
            </div>

            {authStatusMessage && (
              <div
                className={`notice ${accessToken ? 'notice-success' : 'notice-warning'}`}
                data-testid="oauth-auth-status"
              >
                {authStatusMessage}
              </div>
            )}

            {/* Only show raw Client ID input when not yet pre-configured or user opens Advanced */}
            {(!hasConfiguredClientId || showAdvancedOAuth) && (
              <div className="field-group">
                <label htmlFor="oauth-client-id" className="field-label">
                  Google OAuth Client ID
                </label>
                <input
                  id="oauth-client-id"
                  type="text"
                  className="input input-mono"
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  value={syncConfig.oauth.clientId}
                  onChange={(e) => onUpdateOAuthConfig({ clientId: e.target.value })}
                  data-testid="oauth-client-id-input"
                />
              </div>
            )}

            {hasConfiguredClientId && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ minHeight: '28px', fontSize: '0.74rem', border: 'none', color: 'var(--text-muted)' }}
                  onClick={() => setShowAdvancedOAuth((v) => !v)}
                  data-testid="toggle-oauth-advanced-btn"
                >
                  {showAdvancedOAuth ? 'Ẩn Client ID' : 'Cài đặt nâng cao (đổi Client ID)'}
                </button>
              </div>
            )}

            <div className="field-group">
              <label htmlFor="oauth-spreadsheet" className="field-label">
                <span>Link Google Sheets hoặc Spreadsheet ID</span>
                {syncConfig.oauth.spreadsheetTitle && (
                  <span className="badge badge-neutral">
                    {syncConfig.oauth.spreadsheetTitle}
                  </span>
                )}
              </label>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <input
                  id="oauth-spreadsheet"
                  type="text"
                  className="input"
                  style={{ flex: '1 1 200px' }}
                  placeholder="https://docs.google.com/spreadsheets/d/... hoặc ID"
                  value={syncConfig.oauth.spreadsheetInput}
                  onChange={(e) =>
                    onUpdateOAuthConfig({ spreadsheetInput: e.target.value })
                  }
                  data-testid="oauth-spreadsheet-input"
                />
                <button
                  type="button"
                  className="btn"
                  disabled={isLoadingMeta || !accessToken}
                  onClick={() => void handleLoadTabs()}
                  data-testid="load-tabs-btn"
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  <span>{isLoadingMeta ? 'Đang tải...' : 'Tải tab Sheet'}</span>
                </button>
              </div>
            </div>

            {metaError && <div className="notice notice-danger">{metaError}</div>}

            <div className="field-group">
              <label htmlFor="oauth-sheet-name" className="field-label">
                Tên tab Sheet
              </label>
              {availableTabs.length > 0 ? (
                <select
                  id="oauth-sheet-name"
                  className="select"
                  value={syncConfig.oauth.sheetName}
                  onChange={(e) => onUpdateOAuthConfig({ sheetName: e.target.value })}
                  data-testid="oauth-sheet-select"
                >
                  {availableTabs.map((tab) => (
                    <option key={tab} value={tab}>
                      {tab}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="oauth-sheet-name"
                  type="text"
                  className="input"
                  placeholder="Sheet1"
                  value={syncConfig.oauth.sheetName}
                  onChange={(e) => onUpdateOAuthConfig({ sheetName: e.target.value })}
                  data-testid="oauth-sheet-select"
                />
              )}
            </div>

            {headerMismatch && (
              <div className="notice notice-warning" data-testid="header-mismatch-warning">
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Tiêu đề dòng 1 trên Google Sheet không khớp cấu hình cột</span>
                </div>
                <div style={{ fontSize: '0.78rem' }}>
                  <div>
                    <strong>Kỳ vọng:</strong> [{headerMismatch.expected.join(', ')}]
                  </div>
                  <div>
                    <strong>Đang có trên Sheet:</strong> [{headerMismatch.actual.join(', ')}]
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleOAuthSync(true)}
                    data-testid="allow-header-mismatch-btn"
                  >
                    Vẫn gửi dữ liệu (bỏ qua lệch tiêu đề)
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary"
              disabled={isSyncing || stats.unsent === 0 || !accessToken}
              onClick={() => void handleOAuthSync(false)}
              data-testid="sync-unsent-btn"
            >
              <CloudUpload size={16} aria-hidden="true" />
              <span>
                {!accessToken
                  ? 'Hãy bấm Đăng nhập bằng Google trước'
                  : isSyncing
                    ? 'Đang gửi...'
                    : `Gửi ${stats.unsent} dòng chưa đồng bộ lên Google Sheets`}
              </span>
            </button>
          </div>
        )}

        {/* Mode 2: Quick Multi-Sheet Bridge (Zero-Login) */}
        {syncConfig.mode === 'apps_script' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {hasConfiguredBridgeUrl && (
              <div className="notice notice-success" style={{ fontSize: '0.78rem' }}>
                <strong>Không cần đăng nhập Google!</strong> Chỉ cần dán link bất kỳ file Google
                Sheet nào đã mở quyền <em>"Bất kỳ ai có liên kết đều là Người chỉnh sửa"</em> rồi
                bấm gửi.
              </div>
            )}

            <div className="field-group">
              <label htmlFor="apps-script-spreadsheet" className="field-label">
                <span>Link Google Sheets hoặc Spreadsheet ID</span>
                {syncConfig.appsScript.spreadsheetTitle && (
                  <span className="badge badge-neutral">
                    {syncConfig.appsScript.spreadsheetTitle}
                  </span>
                )}
              </label>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <input
                  id="apps-script-spreadsheet"
                  type="text"
                  className="input"
                  style={{ flex: '1 1 200px' }}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  value={syncConfig.appsScript.spreadsheetInput ?? ''}
                  onChange={(e) =>
                    onUpdateAppsScriptConfig({ spreadsheetInput: e.target.value })
                  }
                  data-testid="apps-script-spreadsheet-input"
                />
                <button
                  type="button"
                  className="btn"
                  disabled={isLoadingMeta || !hasConfiguredBridgeUrl}
                  onClick={() => void handleLoadBridgeTabs()}
                  data-testid="load-bridge-tabs-btn"
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  <span>{isLoadingMeta ? 'Đang tải...' : 'Tải tab Sheet'}</span>
                </button>
              </div>
            </div>

            {metaError && <div className="notice notice-danger">{metaError}</div>}

            <div className="field-group">
              <label htmlFor="apps-script-sheet" className="field-label">
                Tên tab Sheet (tự chọn tab đầu nếu để mặc định)
              </label>
              {bridgeTabs.length > 0 ? (
                <select
                  id="apps-script-sheet"
                  className="select"
                  value={syncConfig.appsScript.sheetName ?? ''}
                  onChange={(e) =>
                    onUpdateAppsScriptConfig({ sheetName: e.target.value })
                  }
                  data-testid="apps-script-sheet-input"
                >
                  {bridgeTabs.map((tab) => (
                    <option key={tab} value={tab}>
                      {tab}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="apps-script-sheet"
                  type="text"
                  className="input"
                  placeholder="Sheet1 hoặc Trang tính1"
                  value={syncConfig.appsScript.sheetName ?? ''}
                  onChange={(e) =>
                    onUpdateAppsScriptConfig({ sheetName: e.target.value })
                  }
                  data-testid="apps-script-sheet-input"
                />
              )}
            </div>

            {headerMismatch && (
              <div className="notice notice-warning" data-testid="header-mismatch-warning">
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Tiêu đề dòng 1 trên Google Sheet không khớp cấu hình cột</span>
                </div>
                <div style={{ fontSize: '0.78rem' }}>
                  <div>
                    <strong>Kỳ vọng:</strong> [{headerMismatch.expected.join(', ')}]
                  </div>
                  <div>
                    <strong>Đang có trên Sheet:</strong> [{headerMismatch.actual.join(', ')}]
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleAppsScriptSync(true)}
                    data-testid="allow-header-mismatch-btn"
                  >
                    Vẫn gửi dữ liệu (bỏ qua lệch tiêu đề)
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary"
              disabled={isSyncing || stats.unsent === 0}
              onClick={() => void handleAppsScriptSync(false)}
              data-testid="sync-unsent-btn"
            >
              <CloudUpload size={16} aria-hidden="true" />
              <span>
                {isSyncing
                  ? 'Đang gửi...'
                  : `Gửi ${stats.unsent} dòng lên Google Sheets`}
              </span>
            </button>

            {hasConfiguredBridgeUrl && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    minHeight: '28px',
                    fontSize: '0.74rem',
                    border: 'none',
                    color: 'var(--text-muted)',
                  }}
                  onClick={() => setShowAdvancedBridge((v) => !v)}
                  data-testid="toggle-apps-script-advanced-btn"
                >
                  {showAdvancedBridge
                    ? 'Ẩn cài đặt cầu nối'
                    : 'Cài đặt nâng cao (đổi URL cầu nối Apps Script)'}
                </button>
              </div>
            )}

            {(!hasConfiguredBridgeUrl || showAdvancedBridge) && (
              <>
                <div className="field-group">
                  <label htmlFor="apps-script-url" className="field-label">
                    Google Apps Script Web App URL
                  </label>
                  <input
                    id="apps-script-url"
                    type="url"
                    className="input input-mono"
                    placeholder="https://script.google.com/macros/s/.../exec"
                    value={syncConfig.appsScript.webAppUrl}
                    onChange={(e) =>
                      onUpdateAppsScriptConfig({ webAppUrl: e.target.value })
                    }
                    data-testid="apps-script-url-input"
                  />
                </div>

                {!isAppsScriptUrlValid && (
                  <div className="notice notice-warning">
                    {isSpreadsheetUrlPastedInAppsScript ? (
                      <>
                        Bạn đang dán nhầm <strong>link Google Sheet</strong> vào ô cầu nối. Hãy dán
                        link Google Sheet vào ô <strong>Link Google Sheets</strong> ở phía trên!
                      </>
                    ) : (
                      <>
                        Hãy nhập URL Apps Script hợp lệ bắt đầu bằng <code>https://</code> (có dạng{' '}
                        <code>https://script.google.com/macros/s/.../exec</code>).
                      </>
                    )}
                  </div>
                )}

                <div
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                    padding: 'var(--space-2) var(--space-3)',
                  }}
                >
                  <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowTemplate((v) => !v)}
                      data-testid="toggle-apps-script-template-btn"
                    >
                      {showTemplate ? (
                        <ChevronUp size={14} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={14} aria-hidden="true" />
                      )}
                      <span>{showTemplate ? 'Ẩn' : 'Xem'} mã Apps Script (.gs)</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleCopyTemplate()}
                      data-testid="copy-apps-script-btn"
                    >
                      {copiedTemplate ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      <span>{copiedTemplate ? 'Đã sao chép!' : 'Copy mã .gs'}</span>
                    </button>
                  </div>

                  {showTemplate && (
                    <pre className="code-block" style={{ marginTop: 'var(--space-2)' }}>
                      {APPS_SCRIPT_TEMPLATE}
                    </pre>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Auto-Sync Immediately on Commit */}
        <label className="quick-chip on" style={{ justifyContent: 'space-between', padding: '8px 12px', borderRadius: 'var(--radius-md)' }}>
          <span>Tự động bắn thẳng lên Google Sheet ngay sau mỗi lần lưu thiết bị</span>
          <input
            type="checkbox"
            checked={autoSyncOnCommit}
            onChange={(e) => onToggleAutoSync(e.target.checked)}
            data-testid="sync-modal-auto-sync-toggle"
          />
        </label>

        {/* Sync Result Banner */}
        {lastSyncResult && (
          <div
            className={`notice ${
              lastSyncResult.failedIds.length === 0 ? 'notice-success' : 'notice-danger'
            }`}
            data-testid="sync-result-banner"
          >
            <div style={{ fontWeight: 700 }}>
              {lastSyncResult.failedIds.length === 0
                ? `Đã gửi thành công ${lastSyncResult.syncedIds.length} thiết bị lên Google Sheets.`
                : `Đã gửi ${lastSyncResult.syncedIds.length}/${lastSyncResult.totalTargeted} thiết bị; còn ${lastSyncResult.failedIds.length} dòng chưa gửi để thử lại.`}
            </div>
            {lastSyncResult.errorMessage && (
              <div>{lastSyncResult.errorMessage}</div>
            )}
          </div>
        )}

        {/* Computer Export Section */}
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 'var(--space-3)',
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
            <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>
              Xuất file về máy tính
            </span>
            <select
              aria-label="Phạm vi dòng xuất file"
              className="select"
              style={{ width: 'auto', minHeight: '36px' }}
              value={exportScope}
              onChange={(e) => setExportScope(e.target.value as 'all' | 'unsent')}
              data-testid="export-scope-select"
            >
              <option value="all">Tất cả ({records.length} dòng)</option>
              <option value="unsent">Chỉ dòng chưa gửi ({unsentRecords.length} dòng)</option>
            </select>
          </div>

          <div className="row-actions">
            <button
              type="button"
              className="btn"
              style={{ flex: '1 1 160px' }}
              disabled={exportRecords.length === 0}
              onClick={() => downloadCsv(exportRecords, columns)}
              data-testid="export-csv-btn"
            >
              <FileText size={16} aria-hidden="true" />
              <span>Tải file CSV ({exportRecords.length})</span>
            </button>

            <button
              type="button"
              className="btn btn-success"
              style={{ flex: '1 1 160px' }}
              disabled={exportRecords.length === 0}
              onClick={() => downloadXlsx(exportRecords, columns)}
              data-testid="export-xlsx-btn"
            >
              <FileSpreadsheet size={16} aria-hidden="true" />
              <span>Tải Excel (.xlsx) ({exportRecords.length})</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

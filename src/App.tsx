import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CloudUpload, List, ScanBarcode, Settings, X } from 'lucide-react';
import { BatchTable, type StatusFilter } from './components/BatchTable';
import { ColumnsModal } from './components/ColumnsModal';
import {
  DraftCard,
  type DraftRecordState,
  type PendingScanConfirmation,
} from './components/DraftCard';
import { HeaderBar } from './components/HeaderBar';
import {
  ScannerPanel,
  type CameraHudNotice,
  type StatusNotice,
  type ViewfinderFlash,
} from './components/ScannerPanel';
import { SettingsModal } from './components/SettingsModal';
import { SyncExportModal } from './components/SyncExportModal';
import { useBatchRecords } from './hooks/useBatchRecords';
import { useColumnConfig } from './hooks/useColumnConfig';
import { useKeyboardWedge } from './hooks/useKeyboardWedge';
import { useSyncConfig } from './hooks/useSyncConfig';
import {
  syncRecordsWithAppsScript,
  validateAppsScriptUrl,
} from './services/appsScriptSync';
import {
  classifyCandidates,
  classifySingleCandidate,
  isCandidateCompatibleWithField,
  normalizeMac,
} from './services/barcodeClassifier';
import { decodeImageFile, type RawDecodedBarcode } from './services/barcodeDecoder';
import { downloadCsv, downloadXlsx } from './services/exportService';
import { syncRecordsWithOAuth } from './services/googleSheetsOAuth';
import { LiveScanGuard } from './services/liveScanGuard';
import {
  playCommitBeep,
  playScanBeep,
  playWarningBeep,
  unlockAudio,
} from './services/soundFeedback';
import { loadScannerPrefs, saveScannerPrefs } from './services/storage';
import type {
  ColumnConfig,
  ColumnKey,
  DecodedCandidate,
  InputChannel,
  ScanMode,
  ScanRecord,
  ScannerPrefs,
} from './types/scan';

const EMPTY_DRAFT: DraftRecordState = {
  sn: '',
  mac: '',
  extras: {},
};

function applyFieldValue(
  draft: DraftRecordState,
  fieldKey: ColumnKey,
  value: string,
): DraftRecordState {
  if (fieldKey === 'sn') {
    return { ...draft, sn: value };
  }
  if (fieldKey === 'mac') {
    return { ...draft, mac: normalizeMac(value) };
  }
  return {
    ...draft,
    extras: {
      ...draft.extras,
      [fieldKey]: value,
    },
  };
}

function getNextScannableKey(
  currentKey: ColumnKey,
  scannableColumns: ColumnConfig[],
): { nextKey: ColumnKey; isLast: boolean } {
  if (scannableColumns.length === 0) {
    return { nextKey: 'sn', isLast: true };
  }
  const idx = scannableColumns.findIndex((c) => c.key === currentKey);
  if (idx >= 0 && idx + 1 < scannableColumns.length) {
    return { nextKey: scannableColumns[idx + 1].key, isLast: false };
  }
  return { nextKey: currentKey, isLast: true };
}

export function App() {
  const {
    records,
    stats,
    snCounts,
    macCounts,
    checkDuplicate,
    addRecord,
    updateRecordField,
    deleteRecord,
    clearSynced,
    clearAll,
    markChunkSynced,
    markRecordsError,
  } = useBatchRecords();

  const {
    columns,
    activeColumns,
    scannableColumns,
    optionalActiveColumns,
    toggleColumn,
    updateColumnLabel,
    updateColumnPattern,
    toggleColumnScannable,
    addCustomColumn,
    removeColumn,
    moveColumn,
    resetColumns,
  } = useColumnConfig();

  const {
    syncConfig,
    accessToken,
    clearAccessToken,
    authStatusMessage,
    isSigningIn,
    signInWithGoogle,
    setSyncMode,
    updateOAuthConfig,
    updateAppsScriptConfig,
  } = useSyncConfig();

  const [prefs, setPrefs] = useState<ScannerPrefs>(() => loadScannerPrefs());
  const [inputChannel, setInputChannel] = useState<InputChannel>('camera');
  const [activeTargetField, setActiveTargetField] = useState<ColumnKey>('sn');
  const [draft, setDraft] = useState<DraftRecordState>(EMPTY_DRAFT);
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingScanConfirmation | null>(null);
  const [readyToAdd, setReadyToAdd] = useState(false);
  const [lastCandidates, setLastCandidates] = useState<DecodedCandidate[]>([]);
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);
  const [cameraHud, setCameraHud] = useState<CameraHudNotice | null>(null);
  const [isDecoding, setIsDecoding] = useState(false);
  const [flashState, setFlashState] = useState<ViewfinderFlash>('idle');
  const [lastSavedId, setLastSavedId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [isColumnsOpen, setIsColumnsOpen] = useState(false);
  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [showInAppBanner, setShowInAppBanner] = useState(() => {
    if (typeof navigator === 'undefined') return false;
    return /Zalo|FBAN|FBAV|Messenger|Instagram|Line\//i.test(navigator.userAgent);
  });

  // Refs for synchronous rapid-burst wedge & camera processing
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const activeTargetRef = useRef(activeTargetField);
  activeTargetRef.current = activeTargetField;
  const pendingRef = useRef(pendingConfirmation);
  pendingRef.current = pendingConfirmation;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const scannableRef = useRef(scannableColumns);
  scannableRef.current = scannableColumns;
  const syncConfigRef = useRef(syncConfig);
  syncConfigRef.current = syncConfig;
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const snCountsRef = useRef(snCounts);
  snCountsRef.current = snCounts;
  const macCountsRef = useRef(macCounts);
  macCountsRef.current = macCounts;
  const liveGuardRef = useRef<LiveScanGuard>(new LiveScanGuard());
  const flashTimerRef = useRef<number | null>(null);
  const hudTimerRef = useRef<number | null>(null);

  const showCameraHud = useCallback(
    (tone: CameraHudNotice['tone'], text: string, durationMs = 2000) => {
      setCameraHud({ tone, text });
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
      }
      hudTimerRef.current = window.setTimeout(() => {
        setCameraHud(null);
        hudTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  const triggerFlash = useCallback((kind: 'success' | 'warning') => {
    setFlashState(kind);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashState('idle');
      flashTimerRef.current = null;
    }, 320);
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
      }
    };
  }, []);

  // Keep activeTargetField valid if columns change
  useEffect(() => {
    if (!scannableColumns.some((c) => c.key === activeTargetField)) {
      const fallback = scannableColumns[0]?.key ?? 'sn';
      activeTargetRef.current = fallback;
      setActiveTargetField(fallback);
    }
  }, [scannableColumns, activeTargetField]);

  const updatePrefs = useCallback((patch: Partial<ScannerPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      prefsRef.current = next;
      saveScannerPrefs(next);
      return next;
    });
  }, []);

  const setDraftSync = useCallback((next: DraftRecordState) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const setTargetSync = useCallback((key: ColumnKey) => {
    activeTargetRef.current = key;
    setActiveTargetField(key);
  }, []);

  const setPendingSync = useCallback((next: PendingScanConfirmation | null) => {
    pendingRef.current = next;
    setPendingConfirmation(next);
  }, []);

  const getFeedbackOpts = useCallback(
    () => ({
      soundEnabled: prefsRef.current.soundEnabled,
      vibrateEnabled: prefsRef.current.vibrateEnabled,
    }),
    [],
  );

  // Optional background auto-sync immediately after committing a device
  const autoPushRecord = useCallback(
    async (savedRecord: ScanRecord) => {
      if (!prefsRef.current.autoSyncOnCommit) return;

      const cfg = syncConfigRef.current;
      const cols = columnsRef.current;

      if (cfg.mode === 'apps_script' && validateAppsScriptUrl(cfg.appsScript.webAppUrl)) {
        const result = await syncRecordsWithAppsScript({
          records: [savedRecord],
          columns: cols,
          config: cfg.appsScript,
          chunkSize: cfg.chunkSize,
          onChunkSynced: markChunkSynced,
        });
        if (result.failedIds.length > 0 && result.errorMessage) {
          await markRecordsError(result.failedIds, result.errorMessage);
        }
        return;
      }

      if (
        cfg.mode === 'oauth' &&
        accessTokenRef.current.trim() &&
        cfg.oauth.spreadsheetId.trim()
      ) {
        const result = await syncRecordsWithOAuth({
          records: [savedRecord],
          columns: cols,
          config: cfg.oauth,
          chunkSize: cfg.chunkSize,
          accessToken: accessTokenRef.current,
          allowHeaderMismatch: false,
          onChunkSynced: markChunkSynced,
        });
        if (result.authExpired) {
          clearAccessToken(result.errorMessage);
        }
        if (result.failedIds.length > 0 && result.errorMessage && !result.headerMismatch) {
          await markRecordsError(result.failedIds, result.errorMessage);
        }
      }
    },
    [clearAccessToken, markChunkSynced, markRecordsError],
  );

  const commitDraftToBatch = useCallback(
    async (
      draftToCommit: DraftRecordState,
      sourceMode: ScanRecord['sourceMode'],
    ) => {
      const sn = draftToCommit.sn.trim();
      const mac = draftToCommit.mac.trim();
      if (!sn && !mac) {
        return;
      }

      const extrasSnapshot = { ...draftToCommit.extras };
      setDraftSync(EMPTY_DRAFT);
      setPendingSync(null);
      setReadyToAdd(false);
      setTargetSync('sn');

      playCommitBeep(getFeedbackOpts());
      triggerFlash('success');
      liveGuardRef.current.notifyDeviceCommitted([sn, mac]);
      showCameraHud('success', '✓ Đã lưu! Đưa sang thiết bị tiếp theo...', 1800);

      const saved = await addRecord({
        sn,
        mac,
        extras: extrasSnapshot,
        sourceMode,
      });
      setLastSavedId(saved.id);
      if (inputChannel !== 'camera') {
        setStatusNotice({
          type: 'success',
          message: `Đã lưu thiết bị: ${saved.sn || '(chưa có SN)'}${saved.mac ? ` / ${saved.mac}` : ''}.`,
        });
      }

      void autoPushRecord(saved);
    },
    [
      addRecord,
      autoPushRecord,
      getFeedbackOpts,
      inputChannel,
      setDraftSync,
      setPendingSync,
      setTargetSync,
      showCameraHud,
      triggerFlash,
    ],
  );

  const isDuplicateInBatch = useCallback(
    (fieldKey: ColumnKey, value: string): boolean => {
      const trimmed = value.trim();
      if (!trimmed) return false;
      if (fieldKey === 'sn') {
        return (snCountsRef.current.get(trimmed.toUpperCase()) ?? 0) > 0;
      }
      if (fieldKey === 'mac') {
        return (macCountsRef.current.get(normalizeMac(trimmed)) ?? 0) > 0;
      }
      return false;
    },
    [],
  );

  const isValueAlreadyInDraft = useCallback((value: string): boolean => {
    const upper = value.trim().toUpperCase();
    if (!upper) return false;
    const d = draftRef.current;
    if (d.sn.trim().toUpperCase() === upper) return true;
    if (d.mac.trim() && normalizeMac(d.mac) === normalizeMac(upper)) return true;
    for (const v of Object.values(d.extras)) {
      if (v.trim().toUpperCase() === upper) return true;
    }
    return false;
  }, []);

  const handleFieldCandidate = useCallback(
    (
      candidate: DecodedCandidate,
      sourceMode: 'field' | 'wedge',
      isLiveCamera = false,
    ): boolean => {
      const currentPrefs = prefsRef.current;
      const scannable = scannableRef.current;
      const activeCol =
        scannable.find((c) => c.key === activeTargetRef.current) ?? scannable[0];

      if (!activeCol) return false;

      // On live camera, silently ignore codes already captured in the current draft
      // (e.g. phone is still hovering over SN right after target switched to MAC)
      if (isLiveCamera && isValueAlreadyInDraft(candidate.normalizedValue)) {
        return false;
      }

      if (
        currentPrefs.filterByFieldType &&
        !isCandidateCompatibleWithField(candidate, activeCol)
      ) {
        const tag =
          candidate.fieldType === 'unknown'
            ? 'mã lạ'
            : candidate.fieldType.toUpperCase();
        if (isLiveCamera) {
          // Calm non-spammy HUD hint inside viewfinder — NO buzzing beep, NO layout jump!
          if (liveGuardRef.current.shouldShowWrongFieldHint(candidate.normalizedValue)) {
            showCameraHud(
              'neutral',
              `Bỏ qua ${tag} — căn mã ${activeCol.label} vào khung`,
              1700,
            );
          }
          return false;
        }
        playWarningBeep(getFeedbackOpts());
        triggerFlash('warning');
        setStatusNotice({
          type: 'warning',
          message: `Đã bỏ qua ${tag}: ${candidate.normalizedValue} khi đang quét ${activeCol.label}`,
        });
        return false;
      }

      const value =
        activeCol.key === 'mac' || activeCol.fieldType === 'mac'
          ? normalizeMac(candidate.normalizedValue)
          : candidate.normalizedValue;

      // Smart duplicate protection on live camera: never spam duplicate rows when hovering on an already-scanned box
      if (
        isLiveCamera &&
        currentPrefs.blockCameraDuplicates &&
        isDuplicateInBatch(activeCol.key, value)
      ) {
        if (liveGuardRef.current.shouldNotifyDuplicate(value)) {
          playWarningBeep(getFeedbackOpts());
          triggerFlash('warning');
          showCameraHud('warning', `Đã quét rồi (${activeCol.label}: ${value})`, 2600);
        }
        return false;
      }

      if (currentPrefs.confirmBeforeCommit) {
        playScanBeep(getFeedbackOpts());
        triggerFlash('success');
        if (isLiveCamera) {
          liveGuardRef.current.notifyFieldCaptured(value);
          showCameraHud('success', `Đã đọc ${activeCol.label}: ${value}`, 1400);
        }
        setPendingSync({
          fieldKey: activeCol.key,
          fieldLabel: activeCol.label,
          value,
          candidate,
          sourceMode,
        });
        if (!isLiveCamera) {
          setStatusNotice({
            type: 'info',
            message: `Đã đọc ${activeCol.label}: ${value}. Bấm Xác nhận để lưu.`,
          });
        }
        return true;
      }

      // Fast Auto-Advance
      const nextDraft = applyFieldValue(draftRef.current, activeCol.key, value);
      const { nextKey, isLast } = getNextScannableKey(activeCol.key, scannable);

      if (
        isLast &&
        currentPrefs.autoCommitOnComplete &&
        nextDraft.sn.trim() &&
        nextDraft.mac.trim()
      ) {
        void commitDraftToBatch(nextDraft, sourceMode);
        return true;
      }

      playScanBeep(getFeedbackOpts());
      triggerFlash('success');
      if (isLiveCamera) {
        liveGuardRef.current.notifyFieldCaptured(value);
      }
      setDraftSync(nextDraft);
      if (!isLast) {
        setTargetSync(nextKey);
        setReadyToAdd(false);
        if (isLiveCamera) {
          const nextLabel =
            scannable.find((c) => c.key === nextKey)?.label ?? String(nextKey);
          showCameraHud(
            'success',
            `✓ Đã nhận ${activeCol.label} — chuyển sang ${nextLabel}`,
            1600,
          );
        }
      } else {
        setReadyToAdd(Boolean(nextDraft.sn.trim() && nextDraft.mac.trim()));
        if (isLiveCamera) {
          showCameraHud('success', `✓ Đã nhận ${activeCol.label}: ${value}`, 1600);
        }
      }

      if (!isLiveCamera) {
        setStatusNotice({
          type: 'success',
          message: `Đã nhận ${activeCol.label}: ${value}`,
        });
      }
      return true;
    },
    [
      commitDraftToBatch,
      getFeedbackOpts,
      isDuplicateInBatch,
      isValueAlreadyInDraft,
      setDraftSync,
      setPendingSync,
      setTargetSync,
      showCameraHud,
      triggerFlash,
    ],
  );

  const handleConfirmPending = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;

    const nextDraft = applyFieldValue(
      draftRef.current,
      pending.fieldKey,
      pending.value,
    );
    setDraftSync(nextDraft);
    setPendingSync(null);

    const scannable = scannableRef.current;
    const { nextKey, isLast } = getNextScannableKey(pending.fieldKey, scannable);
    if (!isLast) {
      setTargetSync(nextKey);
      setReadyToAdd(false);
      const nextLabel =
        scannable.find((c) => c.key === nextKey)?.label ?? String(nextKey);
      setStatusNotice({
        type: 'success',
        message: `Đã xác nhận ${pending.fieldLabel}. Tiếp theo: ${nextLabel}.`,
      });
    } else {
      setReadyToAdd(true);
      setStatusNotice({
        type: 'success',
        message: 'Đã xác nhận đủ các trường. Bấm Lưu thiết bị để thêm vào danh sách.',
      });
    }
  }, [setDraftSync, setPendingSync, setTargetSync]);

  const handleMultiCandidates = useCallback(
    (
      raws: RawDecodedBarcode[],
      sourceMode: 'multi' | 'wedge',
      isLiveCamera = false,
    ) => {
      const currentCols = columnsRef.current;
      const classified = raws.map((r) =>
        classifySingleCandidate(r.rawText, r.symbology, currentCols, {
          bounds: r.bounds,
        }),
      );
      const result = classifyCandidates(classified, currentCols);
      setLastCandidates(result.candidates);

      // Block duplicate live-camera multi-scan when hovering on an already-scanned box
      if (isLiveCamera && prefsRef.current.blockCameraDuplicates) {
        const dupSn =
          result.assigned.sn &&
          isDuplicateInBatch('sn', result.assigned.sn.normalizedValue)
            ? result.assigned.sn.normalizedValue
            : '';
        const dupMac =
          result.assigned.mac &&
          isDuplicateInBatch('mac', result.assigned.mac.normalizedValue)
            ? normalizeMac(result.assigned.mac.normalizedValue)
            : '';
        const dupVal = dupSn || dupMac;
        if (dupVal) {
          if (liveGuardRef.current.shouldNotifyDuplicate(dupVal)) {
            playWarningBeep(getFeedbackOpts());
            triggerFlash('warning');
            showCameraHud('warning', `Đã quét rồi (${dupVal}) — chuyển sang máy mới`, 2600);
          }
          return;
        }
      }

      const nextDraft: DraftRecordState = {
        sn: draftRef.current.sn,
        mac: draftRef.current.mac,
        extras: { ...draftRef.current.extras },
      };

      const populated: string[] = [];
      let changed = false;
      if (result.assigned.sn && result.assigned.sn.normalizedValue !== nextDraft.sn) {
        nextDraft.sn = result.assigned.sn.normalizedValue;
        populated.push(`SN=${nextDraft.sn}`);
        changed = true;
      }
      if (result.assigned.mac) {
        const normMac = normalizeMac(result.assigned.mac.normalizedValue);
        if (normMac !== nextDraft.mac) {
          nextDraft.mac = normMac;
          populated.push(`MAC=${nextDraft.mac}`);
          changed = true;
        }
      }
      for (const [key, cand] of Object.entries(result.assigned.extras)) {
        if (cand.normalizedValue !== nextDraft.extras[key]) {
          nextDraft.extras[key] = cand.normalizedValue;
          const label = currentCols.find((c) => c.key === key)?.label ?? key;
          populated.push(`${label}=${cand.normalizedValue}`);
          changed = true;
        }
      }

      if (isLiveCamera && !changed) {
        return;
      }

      if (
        prefsRef.current.autoCommitOnComplete &&
        nextDraft.sn.trim() &&
        nextDraft.mac.trim()
      ) {
        void commitDraftToBatch(nextDraft, sourceMode);
        return;
      }

      setDraftSync(nextDraft);
      setReadyToAdd(Boolean(nextDraft.sn.trim() && nextDraft.mac.trim()));

      if (populated.length > 0) {
        playScanBeep(getFeedbackOpts());
        triggerFlash('success');
        if (isLiveCamera) {
          liveGuardRef.current.notifyFieldCaptured(populated.join('|'));
          showCameraHud('success', `✓ Đã nhận ${populated.join(', ')}`, 1600);
        } else {
          const ignoredNote =
            result.ignored.length > 0
              ? ` (bỏ qua ${result.ignored.map((c) => c.fieldType.toUpperCase()).join(', ')})`
              : '';
          setStatusNotice({
            type: 'success',
            message: `Đã tự điền ${populated.join(', ')}${ignoredNote}.`,
          });
        }
      } else if (result.ignored.length > 0 && !isLiveCamera) {
        playWarningBeep(getFeedbackOpts());
        triggerFlash('warning');
        const first = result.ignored[0];
        setStatusNotice({
          type: 'warning',
          message: `Đã bỏ qua ${first.fieldType.toUpperCase()}: ${first.normalizedValue} (chạm thẻ bên dưới để gán thủ công).`,
        });
      }
    },
    [
      commitDraftToBatch,
      getFeedbackOpts,
      isDuplicateInBatch,
      setDraftSync,
      showCameraHud,
      triggerFlash,
    ],
  );

  const handleImageUpload = useCallback(
    async (file: File) => {
      setIsDecoding(true);
      setPendingSync(null);
      setStatusNotice(null);

      try {
        const raws = await decodeImageFile(file, { mode: 'multi' });
        if (raws.length === 0) {
          setLastCandidates([]);
          playWarningBeep(getFeedbackOpts());
          setStatusNotice({
            type: 'warning',
            message: 'Không tìm thấy mã vạch trong ảnh. Hãy chụp rõ nét hơn hoặc nhập tay.',
          });
          return;
        }

        if (prefsRef.current.scanMode === 'multi') {
          handleMultiCandidates(raws, 'multi');
          return;
        }

        const currentCols = columnsRef.current;
        const classified = raws.map((r) =>
          classifySingleCandidate(r.rawText, r.symbology, currentCols, {
            bounds: r.bounds,
            targetField: activeTargetRef.current,
          }),
        );
        const result = classifyCandidates(classified, currentCols);
        setLastCandidates(result.candidates);

        const activeCol =
          scannableRef.current.find((c) => c.key === activeTargetRef.current) ??
          scannableRef.current[0];

        if (!activeCol) return;

        const match = prefsRef.current.filterByFieldType
          ? result.candidates.find((c) => isCandidateCompatibleWithField(c, activeCol))
          : result.candidates[0];

        if (match) {
          handleFieldCandidate(match, 'field');
        } else if (result.candidates[0]) {
          handleFieldCandidate(result.candidates[0], 'field');
        }
      } catch (err) {
        playWarningBeep(getFeedbackOpts());
        setStatusNotice({
          type: 'danger',
          message:
            err instanceof Error
              ? `Giải mã ảnh thất bại: ${err.message}`
              : 'Không thể giải mã ảnh vừa tải lên.',
        });
      } finally {
        setIsDecoding(false);
      }
    },
    [getFeedbackOpts, handleFieldCandidate, handleMultiCandidates, setPendingSync],
  );

  const handleVideoFrameCandidates = useCallback(
    (raws: RawDecodedBarcode[]) => {
      if (raws.length === 0) return;

      const sig = raws
        .map((r) => r.rawText.trim().toUpperCase())
        .sort()
        .join('|');

      const decision = liveGuardRef.current.evaluateFrame(sig);
      if (decision.action !== 'accept') {
        return;
      }

      if (prefsRef.current.scanMode === 'multi') {
        handleMultiCandidates(raws, 'multi', true);
        return;
      }

      if (pendingRef.current) {
        return;
      }

      const currentCols = columnsRef.current;
      const cand = classifySingleCandidate(
        raws[0].rawText,
        raws[0].symbology,
        currentCols,
        {
          bounds: raws[0].bounds,
          targetField: activeTargetRef.current,
        },
      );
      setLastCandidates([cand]);
      handleFieldCandidate(cand, 'field', true);
    },
    [handleFieldCandidate, handleMultiCandidates],
  );

  const handleWedgeScan = useCallback(
    (rawText: string) => {
      const currentCols = columnsRef.current;
      const currentMode = prefsRef.current.scanMode;

      if (currentMode === 'multi') {
        handleMultiCandidates(
          [{ rawText, symbology: 'UNKNOWN' }],
          'wedge',
        );
        return;
      }

      const cand = classifySingleCandidate(rawText, 'UNKNOWN', currentCols, {
        targetField: activeTargetRef.current,
      });
      setLastCandidates([cand]);
      handleFieldCandidate(cand, 'wedge');
    },
    [handleFieldCandidate, handleMultiCandidates],
  );

  const { handleInputKeyDown, lastBurstAt } = useKeyboardWedge({
    enabled: !isColumnsOpen && !isSyncOpen && !isSettingsOpen,
    onScan: handleWedgeScan,
  });

  const handleAssignCandidate = useCallback(
    (candidate: DecodedCandidate) => {
      const currentCols = columnsRef.current;
      let targetKey: ColumnKey = activeTargetRef.current;

      if (candidate.fieldType === 'sn') {
        targetKey = 'sn';
      } else if (candidate.fieldType === 'mac') {
        targetKey = 'mac';
      } else if (
        candidate.matchedColumnKey &&
        currentCols.some((c) => c.enabled && c.key === candidate.matchedColumnKey)
      ) {
        targetKey = candidate.matchedColumnKey;
      } else {
        const byType = currentCols.find(
          (c) =>
            c.enabled &&
            c.key !== 'sn' &&
            c.key !== 'mac' &&
            c.key !== 'scannedAt' &&
            c.fieldType === candidate.fieldType,
        );
        if (byType) {
          targetKey = byType.key;
        }
      }

      const value =
        targetKey === 'mac'
          ? normalizeMac(candidate.normalizedValue)
          : candidate.normalizedValue;

      const nextDraft = applyFieldValue(draftRef.current, targetKey, value);
      playScanBeep(getFeedbackOpts());
      setDraftSync(nextDraft);
      setPendingSync(null);
      setReadyToAdd(Boolean(nextDraft.sn.trim() && nextDraft.mac.trim()));
      const targetLabel =
        currentCols.find((c) => c.key === targetKey)?.label ?? String(targetKey);
      setStatusNotice({
        type: 'info',
        message: `Đã gán ${value} vào ${targetLabel}.`,
      });
    },
    [getFeedbackOpts, setDraftSync, setPendingSync],
  );

  const handleDraftChange = useCallback(
    (key: ColumnKey, value: string) => {
      if (key === 'sn') {
        setDraftSync({ ...draftRef.current, sn: value });
      } else if (key === 'mac') {
        setDraftSync({ ...draftRef.current, mac: value });
      } else if (key !== 'scannedAt') {
        setDraftSync({
          ...draftRef.current,
          extras: {
            ...draftRef.current.extras,
            [key]: value,
          },
        });
      }
    },
    [setDraftSync],
  );

  const handleAddToBatch = useCallback(() => {
    unlockAudio();
    const current = draftRef.current;
    if (!current.sn.trim() && !current.mac.trim()) return;
    const sourceMode: ScanRecord['sourceMode'] =
      inputChannel === 'wedge'
        ? 'wedge'
        : prefsRef.current.scanMode === 'multi'
          ? 'multi'
          : 'field';
    void commitDraftToBatch(current, sourceMode);
  }, [commitDraftToBatch, inputChannel]);

  const handleClearDraft = useCallback(() => {
    setDraftSync(EMPTY_DRAFT);
    setPendingSync(null);
    setReadyToAdd(false);
    setLastCandidates([]);
    setTargetSync('sn');
    setStatusNotice(null);
    liveGuardRef.current.reset();
  }, [setDraftSync, setPendingSync, setTargetSync]);

  const handleScanModeChange = useCallback(
    (mode: ScanMode) => {
      updatePrefs({ scanMode: mode });
      setPendingSync(null);
      setStatusNotice(null);
      liveGuardRef.current.reset();
    },
    [updatePrefs, setPendingSync],
  );

  const duplicateInfo = useMemo(
    () => checkDuplicate(draft.sn, draft.mac),
    [checkDuplicate, draft.sn, draft.mac],
  );

  const activeColumn = useMemo(
    () =>
      scannableColumns.find((c) => c.key === activeTargetField) ??
      scannableColumns[0],
    [scannableColumns, activeTargetField],
  );

  const lastSavedRecord = useMemo(
    () => (lastSavedId ? records.find((r) => r.id === lastSavedId) ?? null : null),
    [lastSavedId, records],
  );

  const isSheetConfigured = useMemo(() => {
    if (syncConfig.mode === 'apps_script') {
      return Boolean(
        validateAppsScriptUrl(syncConfig.appsScript.webAppUrl) &&
          (syncConfig.appsScript.spreadsheetId?.trim() ||
            syncConfig.appsScript.spreadsheetInput?.trim()),
      );
    }
    return Boolean(accessToken.trim() && syncConfig.oauth.spreadsheetId.trim());
  }, [accessToken, syncConfig]);

  const sheetSummary = useMemo(() => {
    if (syncConfig.mode === 'apps_script') {
      if (
        validateAppsScriptUrl(syncConfig.appsScript.webAppUrl) &&
        (syncConfig.appsScript.spreadsheetId?.trim() ||
          syncConfig.appsScript.spreadsheetInput?.trim())
      ) {
        return `Dán link Sheet · ${
          syncConfig.appsScript.spreadsheetTitle ||
          syncConfig.appsScript.spreadsheetId ||
          'Đã gắn link'
        } (${syncConfig.appsScript.sheetName || 'Trang tính1'})`;
      }
      return 'Chưa dán link Google Sheet đích.';
    }
    if (accessToken.trim() && syncConfig.oauth.spreadsheetId.trim()) {
      return `Đăng nhập Google · ${syncConfig.oauth.spreadsheetTitle || syncConfig.oauth.spreadsheetId} (${syncConfig.oauth.sheetName})`;
    }
    return 'Chưa đăng nhập Google hoặc chưa chọn Spreadsheet.';
  }, [accessToken, syncConfig]);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="app-shell">
      {showInAppBanner && (
        <div className="inapp-browser-banner" role="alert">
          <span>
            Đang mở trong trình duyệt <strong>Zalo / Messenger</strong> — hãy bấm dấu{' '}
            <strong>⋯</strong> chọn <strong>Mở bằng Safari / Chrome</strong> để dùng Camera và
            Đăng nhập Google mượt nhất.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            style={{ minWidth: '28px', width: '28px', height: '28px', minHeight: '28px' }}
            onClick={() => setShowInAppBanner(false)}
            aria-label="Đóng thông báo"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <HeaderBar
        stats={stats}
        soundEnabled={prefs.soundEnabled}
        isSheetConfigured={isSheetConfigured}
        onToggleSound={() => {
          unlockAudio();
          updatePrefs({ soundEnabled: !prefs.soundEnabled });
        }}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenColumns={() => setIsColumnsOpen(true)}
        onOpenSync={() => setIsSyncOpen(true)}
      />

      <main className="app-workspace">
        <div className="workspace-left">
          <ScannerPanel
            scanMode={prefs.scanMode}
            inputChannel={inputChannel}
            activeColumn={activeColumn}
            isDecoding={isDecoding}
            statusNotice={statusNotice}
            cameraHud={cameraHud}
            lastCandidates={lastCandidates}
            lastBurstAt={lastBurstAt}
            flashState={flashState}
            onScanModeChange={handleScanModeChange}
            onInputChannelChange={setInputChannel}
            onImageUpload={(file) => void handleImageUpload(file)}
            onVideoFrameCandidates={handleVideoFrameCandidates}
            onCameraSessionReset={() => liveGuardRef.current.reset()}
            onWedgeKeyDown={handleInputKeyDown}
          />

          <DraftCard
            draft={draft}
            scanMode={prefs.scanMode}
            prefs={prefs}
            activeTargetField={activeTargetField}
            scannableColumns={scannableColumns}
            optionalActiveColumns={optionalActiveColumns}
            pendingConfirmation={pendingConfirmation}
            lastCandidates={lastCandidates}
            duplicateInfo={duplicateInfo}
            readyToAdd={readyToAdd}
            lastSavedRecord={lastSavedRecord}
            onSelectTargetField={setTargetSync}
            onDraftChange={handleDraftChange}
            onUpdatePrefs={updatePrefs}
            onConfirmPending={handleConfirmPending}
            onDiscardPending={() => setPendingSync(null)}
            onAssignCandidate={handleAssignCandidate}
            onAddToBatch={handleAddToBatch}
            onClearDraft={handleClearDraft}
            onWedgeKeyDown={handleInputKeyDown}
          />
        </div>

        <div className="workspace-right">
          <BatchTable
            records={records}
            activeColumns={activeColumns}
            stats={stats}
            snCounts={snCounts}
            macCounts={macCounts}
            searchQuery={searchQuery}
            statusFilter={statusFilter}
            onSearchChange={setSearchQuery}
            onStatusFilterChange={setStatusFilter}
            onUpdateField={(id, key, value) => void updateRecordField(id, key, value)}
            onDeleteRecord={(id) => void deleteRecord(id)}
            onClearSynced={() => void clearSynced()}
            onClearAll={() => void clearAll()}
            onOpenSync={() => setIsSyncOpen(true)}
          />
        </div>
      </main>

      {/* Mobile Bottom Thumb Navigation */}
      <nav className="mobile-bottom-nav" aria-label="Điều hướng nhanh">
        <button
          type="button"
          className="mobile-nav-btn primary"
          onClick={() => scrollToSection('scanner-section')}
        >
          <span className="mobile-nav-icon-wrap">
            <ScanBarcode size={19} aria-hidden="true" />
          </span>
          <span>Quét mã</span>
        </button>

        <button
          type="button"
          className="mobile-nav-btn"
          onClick={() => scrollToSection('batch-section')}
        >
          <span className="mobile-nav-icon-wrap">
            <List size={19} aria-hidden="true" />
            {stats.total > 0 && (
              <span className="mobile-nav-badge">{stats.total}</span>
            )}
          </span>
          <span>Danh sách</span>
        </button>

        <button
          type="button"
          className="mobile-nav-btn"
          onClick={() => setIsSyncOpen(true)}
        >
          <span className="mobile-nav-icon-wrap">
            <CloudUpload size={19} aria-hidden="true" />
            {stats.unsent > 0 && (
              <span className="mobile-nav-badge">{stats.unsent}</span>
            )}
          </span>
          <span>Gửi Sheet</span>
        </button>

        <button
          type="button"
          className="mobile-nav-btn"
          onClick={() => setIsSettingsOpen(true)}
        >
          <span className="mobile-nav-icon-wrap">
            <Settings size={19} aria-hidden="true" />
          </span>
          <span>Cài đặt</span>
        </button>
      </nav>

      <SettingsModal
        isOpen={isSettingsOpen}
        prefs={prefs}
        columns={columns}
        isSheetConfigured={isSheetConfigured}
        sheetSummary={sheetSummary}
        recordCount={records.length}
        onClose={() => setIsSettingsOpen(false)}
        onUpdatePrefs={updatePrefs}
        onToggleColumn={toggleColumn}
        onOpenColumns={() => setIsColumnsOpen(true)}
        onOpenSync={() => setIsSyncOpen(true)}
        onExportCsv={() => downloadCsv(records, columns)}
        onExportXlsx={() => downloadXlsx(records, columns)}
      />

      <ColumnsModal
        isOpen={isColumnsOpen}
        columns={columns}
        onClose={() => setIsColumnsOpen(false)}
        onToggleColumn={toggleColumn}
        onUpdateLabel={updateColumnLabel}
        onUpdatePattern={updateColumnPattern}
        onToggleScannable={toggleColumnScannable}
        onAddCustomColumn={addCustomColumn}
        onRemoveColumn={removeColumn}
        onMoveColumn={moveColumn}
        onResetColumns={resetColumns}
      />

      <SyncExportModal
        isOpen={isSyncOpen}
        records={records}
        columns={columns}
        stats={stats}
        syncConfig={syncConfig}
        accessToken={accessToken}
        authStatusMessage={authStatusMessage}
        isSigningIn={isSigningIn}
        autoSyncOnCommit={prefs.autoSyncOnCommit}
        onClose={() => setIsSyncOpen(false)}
        onSetSyncMode={setSyncMode}
        onUpdateOAuthConfig={updateOAuthConfig}
        onUpdateAppsScriptConfig={updateAppsScriptConfig}
        onToggleAutoSync={(enabled) => updatePrefs({ autoSyncOnCommit: enabled })}
        onSignInGoogle={signInWithGoogle}
        onClearAccessToken={clearAccessToken}
        onChunkSynced={markChunkSynced}
        onRecordsError={markRecordsError}
      />
    </div>
  );
}

export default App;

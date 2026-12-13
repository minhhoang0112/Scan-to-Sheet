import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Camera,
  Flashlight,
  ImageUp,
  Keyboard,
  Layers,
  Pause,
  Play,
  RefreshCw,
  ScanLine,
  Square,
  Video,
} from 'lucide-react';
import { decodeVideoFrame, type RawDecodedBarcode } from '../services/barcodeDecoder';
import { unlockAudio } from '../services/soundFeedback';
import type {
  ColumnConfig,
  DecodedCandidate,
  InputChannel,
  ScanMode,
} from '../types/scan';

export interface StatusNotice {
  type: 'info' | 'warning' | 'success' | 'danger';
  message: string;
}

export type ViewfinderFlash = 'idle' | 'success' | 'warning';

export interface CameraHudNotice {
  tone: 'neutral' | 'success' | 'warning';
  text: string;
}

export interface ScannerPanelProps {
  scanMode: ScanMode;
  inputChannel: InputChannel;
  activeColumn: ColumnConfig | undefined;
  isDecoding: boolean;
  statusNotice: StatusNotice | null;
  cameraHud: CameraHudNotice | null;
  lastCandidates: DecodedCandidate[];
  lastBurstAt: number | null;
  flashState: ViewfinderFlash;
  onScanModeChange: (mode: ScanMode) => void;
  onInputChannelChange: (channel: InputChannel) => void;
  onImageUpload: (file: File) => void;
  onVideoFrameCandidates: (raws: RawDecodedBarcode[]) => void;
  onCameraSessionReset?: () => void;
  onWedgeKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}

function drawCandidateBoxes(
  canvas: HTMLCanvasElement | null,
  width: number,
  height: number,
  candidates: DecodedCandidate[],
) {
  if (!canvas || width <= 0 || height <= 0) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);

  for (const cand of candidates) {
    if (!cand.bounds) continue;
    const x = cand.bounds.x * width;
    const y = cand.bounds.y * height;
    const w = Math.max(12, cand.bounds.width * width);
    const h = Math.max(10, cand.bounds.height * height);

    const isIgnored =
      cand.fieldType === 'upc' ||
      cand.fieldType === 'unknown' ||
      cand.confidence === 'low';
    const stroke = isIgnored ? '#94a3b8' : '#22c55e';
    const fill = isIgnored
      ? 'rgba(148, 163, 184, 0.16)'
      : 'rgba(34, 197, 94, 0.18)';

    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.strokeRect(x, y, w, h);

    const tag = cand.fieldType === 'unknown' ? 'MÃ' : cand.fieldType.toUpperCase();
    const label = `${tag}: ${cand.normalizedValue}`;
    ctx.font = 'bold 12px Inter, sans-serif';
    const textWidth = ctx.measureText(label).width;
    const labelY = y > 20 ? y - 18 : y + h + 2;
    ctx.fillStyle = stroke;
    ctx.fillRect(x, labelY, Math.min(width - x, textWidth + 10), 18);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x + 5, labelY + 13);
  }
}

const LIVE_LOOP_DELAY_MS = 140;

export function ScannerPanel({
  scanMode,
  inputChannel,
  activeColumn,
  isDecoding,
  statusNotice,
  cameraHud,
  lastCandidates,
  lastBurstAt,
  flashState,
  onScanModeChange,
  onInputChannelChange,
  onImageUpload,
  onVideoFrameCandidates,
  onCameraSessionReset,
  onWedgeKeyDown,
}: ScannerPanelProps) {
  const isCameraSupported =
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext) &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string>('');
  const [imageSize, setImageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [wedgeInputValue, setWedgeInputValue] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanModeRef = useRef(scanMode);
  scanModeRef.current = scanMode;
  const onVideoFrameRef = useRef(onVideoFrameCandidates);
  onVideoFrameRef.current = onVideoFrameCandidates;
  const onCameraResetRef = useRef(onCameraSessionReset);
  onCameraResetRef.current = onCameraSessionReset;

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setCameraPaused(false);
    setCameraActive(false);
    onCameraResetRef.current?.();
  }, []);

  useEffect(() => {
    if (inputChannel !== 'camera') {
      stopCamera();
    }
  }, [inputChannel, stopCamera]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  // Ensure iOS WebKit sees playsinline / webkit-playsinline attributes from initial mount
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.playsInline = true;
    video.controls = false;
    video.setAttribute('playsinline', 'true');
    video.setAttribute('webkit-playsinline', 'true');
    video.setAttribute('muted', 'true');

    const handleBeginFullscreen = () => {
      const webkitVideo = video as HTMLVideoElement & {
        webkitExitFullscreen?: () => void;
      };
      try {
        webkitVideo.webkitExitFullscreen?.();
      } catch {
        // Ignore if not supported
      }
    };
    video.addEventListener('webkitbeginfullscreen', handleBeginFullscreen);
    return () => {
      video.removeEventListener('webkitbeginfullscreen', handleBeginFullscreen);
    };
  }, [inputChannel]);

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

  useEffect(() => {
    if (inputChannel !== 'camera' || !isCameraSupported) {
      return;
    }
    let cancelled = false;
    if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
      navigator.mediaDevices
        .enumerateDevices()
        .then((list) => {
          if (!cancelled) {
            setDevices(list.filter((d) => d.kind === 'videoinput'));
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [inputChannel, isCameraSupported]);

  const startCameraWithDevice = useCallback(
    async (deviceIdOverride?: string) => {
      if (!isCameraSupported) return;
      unlockAudio();
      setCameraError('');
      stopCamera();

      const targetDeviceId =
        deviceIdOverride !== undefined ? deviceIdOverride : selectedDeviceId;

      try {
        const constraints: MediaStreamConstraints = {
          video: targetDeviceId
            ? {
                deviceId: { exact: targetDeviceId },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              }
            : {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
          audio: false,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        streamRef.current = stream;

        // Detect torch/flashlight support on rear mobile cameras
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          setTorchSupported(Boolean(caps?.torch));
        }

        if (videoRef.current) {
          const video = videoRef.current;
          // Enforce inline playback on iOS Safari / WebKit & in-app browsers (prevents native fullscreen takeover)
          video.muted = true;
          video.playsInline = true;
          video.controls = false;
          video.setAttribute('playsinline', 'true');
          video.setAttribute('webkit-playsinline', 'true');
          video.setAttribute('muted', 'true');
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }

        setCameraActive(true);

        if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
          navigator.mediaDevices
            .enumerateDevices()
            .then((list) => {
              setDevices(list.filter((d) => d.kind === 'videoinput'));
            })
            .catch(() => undefined);
        }
      } catch (err) {
        stopCamera();
        setCameraError(
          err instanceof Error
            ? `Không thể bật camera: ${err.message}`
            : 'Không thể truy cập camera. Kiểm tra quyền trình duyệt hoặc dùng Tải ảnh.',
        );
      }
    },
    [isCameraSupported, selectedDeviceId, stopCamera],
  );

  const handleToggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  }, [torchOn]);

  const handleCycleCamera = useCallback(() => {
    if (devices.length <= 1) return;
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const nextDevice = devices[(idx + 1) % devices.length];
    const nextId = nextDevice?.deviceId ?? '';
    setSelectedDeviceId(nextId);
    if (cameraActive) {
      void startCameraWithDevice(nextId);
    }
  }, [cameraActive, devices, selectedDeviceId, startCameraWithDevice]);

  // Low-latency non-overlapping camera decode loop (delegates stability & cooldown to LiveScanGuard)
  useEffect(() => {
    if (!cameraActive || cameraPaused || inputChannel !== 'camera') {
      return;
    }

    let cancelled = false;
    let timerId = 0;

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;

      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const results = await decodeVideoFrame(video, {
            mode: scanModeRef.current,
            fastLive: true,
          });
          if (!cancelled && results.length > 0) {
            onVideoFrameRef.current(results);
          }
        } catch {
          // Ignore transient decode frame errors
        }
      }

      if (!cancelled) {
        timerId = window.setTimeout(() => {
          void tick();
        }, LIVE_LOOP_DELAY_MS);
      }
    };

    timerId = window.setTimeout(() => {
      void tick();
    }, LIVE_LOOP_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [cameraActive, cameraPaused, inputChannel]);

  useEffect(() => {
    if (inputChannel !== 'camera') return;
    const video = videoRef.current;
    const width = video?.videoWidth || 640;
    const height = video?.videoHeight || 480;
    if (scanMode === 'multi') {
      drawCandidateBoxes(videoCanvasRef.current, width, height, lastCandidates);
    } else if (videoCanvasRef.current) {
      const ctx = videoCanvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, videoCanvasRef.current.width, videoCanvasRef.current.height);
    }
  }, [inputChannel, scanMode, lastCandidates]);

  useEffect(() => {
    if (inputChannel !== 'image' || imageSize.w <= 0 || imageSize.h <= 0) return;
    drawCandidateBoxes(imageCanvasRef.current, imageSize.w, imageSize.h, lastCandidates);
  }, [inputChannel, imageSize, lastCandidates]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    unlockAudio();

    const nextUrl = URL.createObjectURL(file);
    setImagePreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
    onImageUpload(file);
  };

  const handleLocalWedgeKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const hasValue = e.currentTarget.value.trim().length > 0;
    onWedgeKeyDown(e);
    if ((e.key === 'Enter' || e.key === 'Tab') && hasValue) {
      setWedgeInputValue('');
    }
  };

  const flashClass =
    flashState === 'success'
      ? 'flash-success'
      : flashState === 'warning'
        ? 'flash-warning'
        : '';

  return (
    <section className="card" aria-label="Bộ quét mã vạch" id="scanner-section">
      {/* Compact Top Row: Mode Switcher */}
      <div className="segmented-group" role="tablist" aria-label="Chế độ quét">
        <button
          type="button"
          role="tab"
          aria-selected={scanMode === 'field'}
          className={`segmented-btn ${scanMode === 'field' ? 'active' : ''}`}
          data-testid="mode-field"
          onClick={() => onScanModeChange('field')}
        >
          <ScanLine size={14} aria-hidden="true" />
          <span>Quét từng mã</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={scanMode === 'multi'}
          className={`segmented-btn ${scanMode === 'multi' ? 'active' : ''}`}
          data-testid="mode-multi"
          onClick={() => onScanModeChange('multi')}
        >
          <Layers size={14} aria-hidden="true" />
          <span>Tách nhiều mã</span>
        </button>
      </div>

      {/* Input Source Tabs */}
      <div className="segmented-group" role="tablist" aria-label="Nguồn quét">
        <button
          type="button"
          role="tab"
          aria-selected={inputChannel === 'camera'}
          className={`segmented-btn ${inputChannel === 'camera' ? 'active' : ''}`}
          data-testid="input-tab-camera"
          onClick={() => onInputChannelChange('camera')}
        >
          <Camera size={14} aria-hidden="true" />
          <span>Camera</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={inputChannel === 'image'}
          className={`segmented-btn ${inputChannel === 'image' ? 'active' : ''}`}
          data-testid="input-tab-image"
          onClick={() => onInputChannelChange('image')}
        >
          <ImageUp size={14} aria-hidden="true" />
          <span>Tải ảnh</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={inputChannel === 'wedge'}
          className={`segmented-btn ${inputChannel === 'wedge' ? 'active' : ''}`}
          data-testid="input-tab-wedge"
          onClick={() => onInputChannelChange('wedge')}
        >
          <Keyboard size={14} aria-hidden="true" />
          <span>Máy quét</span>
        </button>
      </div>

      {/* Camera Viewfinder */}
      {inputChannel === 'camera' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {!isCameraSupported ? (
            <div className="notice notice-info" data-testid="camera-insecure-notice">
              Camera cần kết nối HTTPS hoặc localhost. Hãy dùng <strong>Tải ảnh</strong> hoặc{' '}
              <strong>Máy quét</strong>.
            </div>
          ) : (
            <>
              <div className={`viewfinder-frame ${flashClass}`}>
                <video
                  ref={videoRef}
                  className="viewfinder-video"
                  playsInline
                  muted
                  autoPlay
                  controls={false}
                  disablePictureInPicture
                  disableRemotePlayback
                />
                <canvas ref={videoCanvasRef} className="viewfinder-overlay" />

                {cameraActive && (
                  <div className="viewfinder-controls-overlay">
                    {torchSupported && (
                      <button
                        type="button"
                        className={`viewfinder-icon-btn ${torchOn ? 'active' : ''}`}
                        onClick={() => void handleToggleTorch()}
                        title={torchOn ? 'Tắt đèn Flash' : 'Bật đèn Flash'}
                        aria-label={torchOn ? 'Tắt đèn Flash' : 'Bật đèn Flash'}
                        data-testid="toggle-torch-btn"
                      >
                        <Flashlight size={16} aria-hidden="true" />
                      </button>
                    )}
                    {devices.length > 1 && (
                      <button
                        type="button"
                        className="viewfinder-icon-btn"
                        onClick={handleCycleCamera}
                        title="Đổi camera"
                        aria-label="Đổi camera"
                        data-testid="switch-camera-btn"
                      >
                        <RefreshCw size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}

                {scanMode === 'field' && (
                  <div className="viewfinder-roi-band" aria-hidden="true">
                    <span className="viewfinder-roi-label">
                      Đưa mã {activeColumn?.label ?? 'SN'} vào khung
                    </span>
                    {cameraActive && !cameraPaused && (
                      <div className="viewfinder-laser" />
                    )}
                  </div>
                )}

                {cameraActive && (cameraPaused || cameraHud) && (
                  <div
                    className={`viewfinder-hud viewfinder-hud-${
                      cameraPaused ? 'neutral' : cameraHud?.tone ?? 'neutral'
                    }`}
                    data-testid="camera-hud-notice"
                  >
                    {cameraPaused
                      ? 'Đang tạm dừng quét — bấm Quét tiếp để tiếp tục'
                      : cameraHud?.text}
                  </div>
                )}

                {!cameraActive && (
                  <div
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      color: '#cbd5e1',
                      textAlign: 'center',
                      padding: 'var(--space-3)',
                    }}
                  >
                    <Video size={28} style={{ marginBottom: '4px', opacity: 0.8 }} />
                    <div style={{ fontSize: '0.82rem' }}>
                      Bấm <strong>Bật Camera</strong> để quét mã vạch
                    </div>
                  </div>
                )}
              </div>

              {cameraError && (
                <div className="notice notice-warning">{cameraError}</div>
              )}

              <div className="row-actions">
                {!cameraActive ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: '1 1 auto' }}
                    onClick={() => void startCameraWithDevice()}
                    data-testid="start-camera-btn"
                  >
                    <Video size={16} aria-hidden="true" />
                    <span>Bật Camera</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`btn ${cameraPaused ? 'btn-primary' : ''}`}
                      style={{ flex: '1 1 130px' }}
                      onClick={() => {
                        setCameraPaused((prev) => {
                          const next = !prev;
                          if (!next) {
                            onCameraResetRef.current?.();
                          }
                          return next;
                        });
                      }}
                      data-testid="pause-camera-btn"
                    >
                      {cameraPaused ? (
                        <>
                          <Play size={15} aria-hidden="true" />
                          <span>Quét tiếp</span>
                        </>
                      ) : (
                        <>
                          <Pause size={15} aria-hidden="true" />
                          <span>Tạm dừng</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ flex: '1 1 120px' }}
                      onClick={stopCamera}
                      data-testid="stop-camera-btn"
                    >
                      <Square size={15} aria-hidden="true" />
                      <span>Tắt Camera</span>
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Image Upload */}
      {inputChannel === 'image' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <label className="dropzone">
            <ImageUp size={22} color="var(--color-primary)" aria-hidden="true" />
            <span style={{ fontWeight: 700, fontSize: '0.85rem' }}>
              {isDecoding
                ? 'Đang giải mã ảnh...'
                : 'Chụp ảnh hoặc chọn ảnh tem thiết bị'}
            </span>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {scanMode === 'multi'
                ? 'Tự tách SN, MAC, P/N, M/N & bỏ qua mã UPC'
                : `Đang quét mục: ${activeColumn?.label ?? 'SN'}`}
            </span>
            <input
              type="file"
              accept="image/*"
              data-testid="image-upload-input"
              onChange={handleFileChange}
              style={{
                fontSize: '0.78rem',
                maxWidth: '100%',
              }}
            />
          </label>

          {imagePreviewUrl && (
            <div
              className={`viewfinder-frame ${flashClass}`}
              style={{ aspectRatio: 'auto', minHeight: '140px', maxHeight: '260px' }}
            >
              <img
                src={imagePreviewUrl}
                alt="Xem trước ảnh tem mã vạch"
                style={{
                  width: '100%',
                  height: '100%',
                  maxHeight: '260px',
                  objectFit: 'contain',
                  display: 'block',
                }}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  setImageSize({
                    w: img.naturalWidth || img.width || 640,
                    h: img.naturalHeight || img.height || 480,
                  });
                }}
              />
              <canvas
                ref={imageCanvasRef}
                className="viewfinder-overlay"
                style={{ objectFit: 'contain' }}
              />
            </div>
          )}
        </div>
      )}

      {/* Hardware Keyboard-Wedge Scanner */}
      {inputChannel === 'wedge' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <div className="field-group">
            <label htmlFor="wedge-scanner-input" className="field-label">
              <span>Đầu vào máy quét cầm tay (USB / Bluetooth)</span>
              {lastBurstAt && (
                <span className="badge badge-synced">Đang hoạt động</span>
              )}
            </label>
            <input
              id="wedge-scanner-input"
              type="text"
              className="input input-mono"
              placeholder={
                scanMode === 'multi'
                  ? 'Bắn mã bất kỳ (Enter/Tab tự phân loại)...'
                  : `Bắn ${activeColumn?.label ?? 'SN'} rồi nhấn Enter/Tab...`
              }
              value={wedgeInputValue}
              onChange={(e) => setWedgeInputValue(e.target.value)}
              onKeyDown={handleLocalWedgeKeyDown}
              data-testid="wedge-input"
              autoComplete="off"
            />
          </div>
        </div>
      )}

      {/* Non-blocking status notice */}
      {statusNotice && (
        <div
          className={`notice notice-${statusNotice.type}`}
          role="status"
          data-testid="scanner-status-notice"
        >
          {statusNotice.message}
        </div>
      )}
    </section>
  );
}

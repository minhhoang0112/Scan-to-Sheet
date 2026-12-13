import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveScanGuard } from '../../src/services/liveScanGuard';
import * as barcodeDecoder from '../../src/services/barcodeDecoder';
import * as soundFeedback from '../../src/services/soundFeedback';
import App from '../../src/App';

describe('LiveScanGuard — Anti-Jitter, Transition Pause & Anti-Duplicate Logic', () => {
  it('requires 2 consecutive matching frames within window before accepting (rejects 1-frame sweeps)', () => {
    let clock = 1000;
    const guard = new LiveScanGuard({ now: () => clock });

    // Single stray sweep across P/N then M/N -> neither accepted
    expect(guard.evaluateFrame('A90-84400').action).toBe('stabilizing');
    clock += 140;
    expect(guard.evaluateFrame('MT11-HW').action).toBe('stabilizing');
    clock += 140;
    expect(guard.evaluateFrame('A90-84400').action).toBe('stabilizing');

    // Holding steady on SN for 2 consecutive frames -> accepted!
    clock += 140;
    expect(guard.evaluateFrame('Q3CE-C2GD-FJKB').action).toBe('stabilizing');
    clock += 140;
    expect(guard.evaluateFrame('Q3CE-C2GD-FJKB').action).toBe('accept');

    // Immediately seeing the same code again is suppressed by cooldown
    clock += 140;
    expect(guard.evaluateFrame('Q3CE-C2GD-FJKB').action).toBe('cooldown');
  });

  it('enforces transition pauses after field capture (750ms) and device commit (1800ms)', () => {
    let clock = 5000;
    const guard = new LiveScanGuard({ now: () => clock });

    guard.notifyFieldCaptured('WBCG01LC75TC');
    clock += 300;
    expect(guard.evaluateFrame('906D627532F9').action).toBe('paused');

    clock += 500; // 800ms elapsed > 750ms
    expect(guard.evaluateFrame('906D627532F9').action).toBe('stabilizing');
    clock += 140;
    expect(guard.evaluateFrame('906D627532F9').action).toBe('accept');

    // Full device committed -> 1800ms pause so operator can switch boxes calmly
    guard.notifyDeviceCommitted(['WBCG01LC75TC', '906D627532F9']);
    clock += 1000;
    expect(guard.evaluateFrame('WBCG01LC0002').action).toBe('paused');

    clock += 900; // 1900ms elapsed > 1800ms
    expect(guard.evaluateFrame('WBCG01LC0002').action).toBe('stabilizing');
    clock += 140;
    expect(guard.evaluateFrame('WBCG01LC0002').action).toBe('accept');
  });

  it('throttles duplicate alerts and wrong-field hints across alternating codes without spamming', () => {
    let clock = 10_000;
    const guard = new LiveScanGuard({ now: () => clock });

    let dupNotifies = 0;
    let hintCount = 0;

    // Simulate 8 seconds (56 frames) of hovering over an already-scanned box & adjacent P/N, M/N
    for (let i = 0; i < 56; i++) {
      if (guard.shouldNotifyDuplicate('WBCG01LC75TC')) dupNotifies += 1;
      const noise = i % 2 === 0 ? 'A90-84400' : 'MT11-HW';
      if (guard.shouldShowWrongFieldHint(noise)) hintCount += 1;
      clock += 140;
    }

    // Over 7.8s with 4s cooldown: at most 2 duplicate alerts total (NOT 56!)
    expect(dupNotifies).toBeLessThanOrEqual(2);
    // Over 7.8s with 2.5s per-code cooldown for 2 codes: at most 8 calm hints (NOT 56!)
    expect(hintCount).toBeLessThanOrEqual(8);
  });
});

describe('App Live Camera End-to-End Anti-Spam & Anti-Duplicate Simulation', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('silently ignores wrong-field noise & same-draft SN, saves 1 device cleanly, and blocks camera duplicate spam', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    // Simulate secure context + camera stream
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    });

    const mockTrack = {
      stop: vi.fn(),
      getCapabilities: () => ({ torch: true }),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    };
    const mockStream = {
      getTracks: () => [mockTrack],
      getVideoTracks: () => [mockTrack],
    };

    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam-rear', label: 'Rear Camera' },
        ]),
      },
      configurable: true,
    });

    // Make HTMLVideoElement appear ready with valid dimensions in jsdom
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', {
      get: () => 4,
      configurable: true,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
      get: () => 1280,
      configurable: true,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
      get: () => 720,
      configurable: true,
    });

    const warnBeepSpy = vi.spyOn(soundFeedback, 'playWarningBeep');
    const scanBeepSpy = vi.spyOn(soundFeedback, 'playScanBeep');
    const commitBeepSpy = vi.spyOn(soundFeedback, 'playCommitBeep');

    // Scripted realistic live camera feed:
    // 1) Stray P/N + M/N noise -> should NOT buzz or fill SN
    // 2) Steady SN (2 frames) -> captures SN, advances to MAC
    // 3) Operator still hovers over SN + adjacent P/N while aiming for MAC -> silently ignored, ZERO warning beeps!
    // 4) Steady MAC (2 frames) -> saves device #1!
    // 5) Operator stays over Box #1 (SN again) for 20+ frames -> blocked as duplicate, ZERO duplicate rows, max 1 gentle warning beep!
    let currentFramePayload: barcodeDecoder.RawDecodedBarcode[] = [];
    vi.spyOn(barcodeDecoder, 'decodeVideoFrame').mockImplementation(async () => currentFramePayload);

    render(React.createElement(App));

    await act(async () => {
      fireEvent.click(screen.getByTestId('start-camera-btn'));
      await Promise.resolve();
    });

    // Phase 1: Alternating P/N & M/N noise while targeting SN
    for (let i = 0; i < 6; i++) {
      currentFramePayload = [
        {
          rawText: i % 2 === 0 ? 'A90-84400' : 'MT11-HW',
          symbology: 'CODE_128',
        },
      ];
      await act(async () => {
        vi.advanceTimersByTime(150);
        await Promise.resolve();
      });
    }
    expect(screen.getByTestId('draft-sn-input')).toHaveValue('');
    expect(warnBeepSpy).not.toHaveBeenCalled();

    // Phase 2: Steady SN for 2 frames -> accepted + 1 scan beep
    currentFramePayload = [{ rawText: 'WBCG01LC75TC', symbology: 'CODE_128' }];
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      vi.advanceTimersByTime(150);
      await Promise.resolve();
    });

    expect(screen.getByTestId('draft-sn-input')).toHaveValue('WBCG01LC75TC');
    expect(screen.getByTestId('target-pill-mac')).toHaveClass('active');
    expect(scanBeepSpy).toHaveBeenCalledTimes(1);

    // Phase 3: Still hovering on same SN & grazing UPC after 750ms pause -> ZERO warning beeps, draft stays clean
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });
    currentFramePayload = [{ rawText: '810979018193', symbology: 'UPC_A' }];
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      vi.advanceTimersByTime(150);
      await Promise.resolve();
    });
    expect(warnBeepSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('draft-mac-input')).toHaveValue('');

    // Phase 4: Aim at MAC for 2 stable frames -> auto-commits device #1 with double-beep!
    currentFramePayload = [{ rawText: '906D627532F9', symbology: 'CODE_128' }];
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      vi.advanceTimersByTime(150);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('batch-counter')).toHaveTextContent('1 thiết bị');
    });
    expect(commitBeepSpy).toHaveBeenCalledTimes(1);

    // Phase 5: Operator lingers on the SAME Box #1 for 6 seconds -> MUST stay at 1 device, NO duplicate rows, max 1 gentle warning beep!
    currentFramePayload = [{ rawText: 'WBCG01LC75TC', symbology: 'CODE_128' }];
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        vi.advanceTimersByTime(150);
        await Promise.resolve();
      });
    }

    expect(screen.getByTestId('batch-counter')).toHaveTextContent('1 thiết bị');
    expect(screen.getByTestId('draft-sn-input')).toHaveValue('');
    expect(warnBeepSpy.mock.calls.length).toBeLessThanOrEqual(1);

    // Phase 6: Pause button pauses camera scanning cleanly
    await act(async () => {
      fireEvent.click(screen.getByTestId('pause-camera-btn'));
    });
    expect(screen.getByTestId('camera-hud-notice')).toHaveTextContent(/tạm dừng/i);

    // Stop camera cleanly
    await act(async () => {
      fireEvent.click(screen.getByTestId('stop-camera-btn'));
    });
    vi.useRealTimers();
  });
});

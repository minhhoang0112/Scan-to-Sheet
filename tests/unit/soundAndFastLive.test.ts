import { describe, expect, it, vi } from 'vitest';
import { decodeImagePixels } from '../../src/services/barcodeDecoder';
import {
  playCommitBeep,
  playScanBeep,
  playWarningBeep,
  unlockAudio,
} from '../../src/services/soundFeedback';

describe('Sound Feedback & Fast Live Decode Performance', () => {
  it('triggers vibration when enabled and stays silent when disabled', () => {
    const vibrateMock = vi.fn(() => true);
    vi.stubGlobal('navigator', { ...navigator, vibrate: vibrateMock });

    playScanBeep({ soundEnabled: false, vibrateEnabled: false });
    expect(vibrateMock).not.toHaveBeenCalled();

    playScanBeep({ soundEnabled: true, vibrateEnabled: true });
    expect(vibrateMock).toHaveBeenCalledWith(40);

    playCommitBeep({ soundEnabled: true, vibrateEnabled: true });
    expect(vibrateMock).toHaveBeenCalledWith([35, 30, 55]);

    playWarningBeep({ soundEnabled: true, vibrateEnabled: true });
    expect(vibrateMock).toHaveBeenCalledWith([70, 40, 70]);

    expect(() => unlockAudio()).not.toThrow();
    vi.unstubAllGlobals();
  });

  it('decodes empty live camera frames in fastLive mode without stalling', async () => {
    const width = 720;
    const height = 240;
    const emptyFrame = new Uint8ClampedArray(width * height * 4);
    emptyFrame.fill(180);

    const start = performance.now();
    const resField = await decodeImagePixels(emptyFrame, width, height, {
      mode: 'field',
      useNativeDetector: false,
      fastLive: true,
    });
    const resMulti = await decodeImagePixels(emptyFrame, width, height, {
      mode: 'multi',
      useNativeDetector: false,
      fastLive: true,
    });
    const elapsedMs = performance.now() - start;

    expect(resField).toEqual([]);
    expect(resMulti).toEqual([]);
    // Previously took 3,000-10,000ms on an empty frame; fastLive should be well under 500ms
    expect(elapsedMs).toBeLessThan(500);
  });
});

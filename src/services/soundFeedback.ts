/**
 * Zero-dependency Web Audio API scanner beep + haptic vibration feedback.
 * Safe in headless/jsdom environments where AudioContext or navigator.vibrate may not exist.
 */

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof Ctor !== 'function') return null;

  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }

  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

/**
 * Call inside any user gesture (e.g., tapping Start Camera or a button) so iOS Safari
 * unlocks Web Audio playback for subsequent async camera scan beeps.
 */
export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.01);
  } catch {
    // Ignore audio unlock errors
  }
}

function playTone(
  frequency: number,
  durationSec: number,
  volume: number,
  startOffsetSec = 0,
  type: OscillatorType = 'sine',
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const start = ctx.currentTime + startOffsetSec;
    const end = start + durationSec;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(end + 0.01);
  } catch {
    // Ignore audio playback errors
  }
}

export function triggerVibration(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore vibration errors
  }
}

export interface FeedbackOptions {
  soundEnabled: boolean;
  vibrateEnabled: boolean;
}

/** Crisp single scanner beep when a barcode field (SN / MAC / P/N...) is captured */
export function playScanBeep(opts: FeedbackOptions): void {
  if (opts.soundEnabled) {
    playTone(1880, 0.085, 0.22, 0, 'sine');
  }
  if (opts.vibrateEnabled) {
    triggerVibration(40);
  }
}

/** Ascending double-chirp chime when a full device record is saved to the batch */
export function playCommitBeep(opts: FeedbackOptions): void {
  if (opts.soundEnabled) {
    playTone(1480, 0.075, 0.2, 0, 'sine');
    playTone(2220, 0.11, 0.24, 0.085, 'sine');
  }
  if (opts.vibrateEnabled) {
    triggerVibration([35, 30, 55]);
  }
}

/** Short low buzz when a code is ignored (wrong field format) or duplicate is detected */
export function playWarningBeep(opts: FeedbackOptions): void {
  if (opts.soundEnabled) {
    playTone(320, 0.14, 0.18, 0, 'triangle');
  }
  if (opts.vibrateEnabled) {
    triggerVibration([70, 40, 70]);
  }
}

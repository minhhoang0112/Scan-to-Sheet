/**
 * Stateful real-time camera scan guard to eliminate jitter, wrong-field warning spam,
 * and accidental duplicate rows while scanning 100+ devices with a mobile camera.
 *
 * Design principles (inspired by industrial handheld scanners / Orca Scan):
 * 1. Multi-frame stability: require 2 consistent reads within 650ms before accepting a code
 *    (eliminates accidental 1-frame sweeps while moving the phone).
 * 2. Transition pause: brief cool-down after capturing a field (750ms) and after saving a
 *    full device (1800ms) so the operator can move to the next barcode/box calmly.
 * 3. Per-code cooldown map (NOT just 1 last signature): prevents A <-> B alternating codes
 *    from breaking cooldown and spamming notifications/beeps.
 * 4. Silent ignore for codes already sitting in the current draft (e.g. still pointing at SN
 *    after advancing to MAC).
 * 5. Calm duplicate throttle: if camera stays aimed at an already-scanned box in the batch,
 *    block creating duplicate rows and emit at most 1 gentle alert per 4 seconds.
 */

export interface LiveScanGuardConfig {
  /** Number of matching frames needed before accepting a live camera read (default: 2) */
  requiredStableFrames?: number;
  /** Max time window between consecutive stability frames in ms (default: 650) */
  stabilityWindowMs?: number;
  /** Pause after capturing 1 field (e.g. SN -> MAC) in ms (default: 750) */
  fieldTransitionPauseMs?: number;
  /** Pause after saving a full device to batch in ms (default: 1800) */
  commitTransitionPauseMs?: number;
  /** Minimum interval before the same accepted/rejected code can re-notify in ms (default: 2500) */
  sameCodeCooldownMs?: number;
  /** Minimum interval between duplicate-in-batch alerts for the same code in ms (default: 4000) */
  duplicateNoticeCooldownMs?: number;
  /** Injectable clock for deterministic testing */
  now?: () => number;
}

export type LiveFrameDecision =
  | { action: 'paused'; remainingMs: number }
  | { action: 'stabilizing'; signature: string; seenCount: number }
  | { action: 'cooldown'; signature: string }
  | { action: 'accept'; signature: string };

export class LiveScanGuard {
  private readonly requiredStableFrames: number;
  private readonly stabilityWindowMs: number;
  private readonly fieldTransitionPauseMs: number;
  private readonly commitTransitionPauseMs: number;
  private readonly sameCodeCooldownMs: number;
  private readonly duplicateNoticeCooldownMs: number;
  private readonly now: () => number;

  private pausedUntil = 0;
  private pendingSig = '';
  private pendingCount = 0;
  private pendingLastAt = 0;

  private readonly codeCooldowns = new Map<string, number>();
  private readonly duplicateAlertCooldowns = new Map<string, number>();
  private readonly wrongFieldHintCooldowns = new Map<string, number>();

  constructor(config: LiveScanGuardConfig = {}) {
    this.requiredStableFrames = config.requiredStableFrames ?? 2;
    this.stabilityWindowMs = config.stabilityWindowMs ?? 650;
    this.fieldTransitionPauseMs = config.fieldTransitionPauseMs ?? 750;
    this.commitTransitionPauseMs = config.commitTransitionPauseMs ?? 1800;
    this.sameCodeCooldownMs = config.sameCodeCooldownMs ?? 2500;
    this.duplicateNoticeCooldownMs = config.duplicateNoticeCooldownMs ?? 4000;
    this.now = config.now ?? (() => Date.now());
  }

  /** Reset transient stability & pauses (e.g. when switching mode, stopping camera, or clearing draft) */
  reset(): void {
    this.pausedUntil = 0;
    this.pendingSig = '';
    this.pendingCount = 0;
    this.pendingLastAt = 0;
    this.codeCooldowns.clear();
    this.duplicateAlertCooldowns.clear();
    this.wrongFieldHintCooldowns.clear();
  }

  /** Check whether camera is currently in a post-capture or post-commit transition pause */
  getPauseRemainingMs(): number {
    return Math.max(0, this.pausedUntil - this.now());
  }

  /**
   * Evaluate a raw decoded live frame signature.
   * Only returns `{ action: 'accept' }` once the signature is stable across N frames
   * and outside any transition pause or per-code cooldown.
   */
  evaluateFrame(signature: string): LiveFrameDecision {
    const t = this.now();

    if (t < this.pausedUntil) {
      this.pendingSig = '';
      this.pendingCount = 0;
      return { action: 'paused', remainingMs: this.pausedUntil - t };
    }

    const cooldownUntil = this.codeCooldowns.get(signature) ?? 0;
    if (t < cooldownUntil) {
      return { action: 'cooldown', signature };
    }

    // Multi-frame stability confirmation
    if (
      signature === this.pendingSig &&
      t - this.pendingLastAt <= this.stabilityWindowMs
    ) {
      this.pendingCount += 1;
      this.pendingLastAt = t;
    } else {
      this.pendingSig = signature;
      this.pendingCount = 1;
      this.pendingLastAt = t;
    }

    if (this.pendingCount < this.requiredStableFrames) {
      return {
        action: 'stabilizing',
        signature,
        seenCount: this.pendingCount,
      };
    }

    // Accepted — reset stability buffer and apply per-signature cooldown
    this.pendingSig = '';
    this.pendingCount = 0;
    this.codeCooldowns.set(signature, t + this.sameCodeCooldownMs);
    this.pruneMap(this.codeCooldowns, t);
    return { action: 'accept', signature };
  }

  /** Call after a single field (SN, MAC, P/N...) is accepted so user can move to the next barcode */
  notifyFieldCaptured(normalizedValue?: string): void {
    const t = this.now();
    this.pausedUntil = Math.max(this.pausedUntil, t + this.fieldTransitionPauseMs);
    this.pendingSig = '';
    this.pendingCount = 0;
    if (normalizedValue) {
      this.codeCooldowns.set(
        normalizedValue.trim().toUpperCase(),
        t + this.sameCodeCooldownMs,
      );
    }
  }

  /** Call after a full device record is committed to batch so user has time to switch boxes */
  notifyDeviceCommitted(normalizedValues: string[] = []): void {
    const t = this.now();
    this.pausedUntil = Math.max(this.pausedUntil, t + this.commitTransitionPauseMs);
    this.pendingSig = '';
    this.pendingCount = 0;
    for (const val of normalizedValues) {
      const key = val.trim().toUpperCase();
      if (key) {
        this.codeCooldowns.set(key, t + this.duplicateNoticeCooldownMs);
      }
    }
  }

  /**
   * Throttle duplicate-in-batch notification + beep so holding camera on an already-scanned box
   * notifies gently at most once every 4 seconds (never spams!).
   */
  shouldNotifyDuplicate(normalizedValue: string): boolean {
    const key = normalizedValue.trim().toUpperCase();
    const t = this.now();
    const until = this.duplicateAlertCooldowns.get(key) ?? 0;
    if (t < until) {
      return false;
    }
    this.duplicateAlertCooldowns.set(key, t + this.duplicateNoticeCooldownMs);
    this.pruneMap(this.duplicateAlertCooldowns, t);
    return true;
  }

  /**
   * Throttle calm HUD hint for adjacent wrong-field barcodes (P/N, M/N, UPC)
   * without triggering layout jumps or buzzing beeps.
   */
  shouldShowWrongFieldHint(normalizedValue: string): boolean {
    const key = normalizedValue.trim().toUpperCase();
    const t = this.now();
    const until = this.wrongFieldHintCooldowns.get(key) ?? 0;
    if (t < until) {
      return false;
    }
    this.wrongFieldHintCooldowns.set(key, t + this.sameCodeCooldownMs);
    this.pruneMap(this.wrongFieldHintCooldowns, t);
    return true;
  }

  private pruneMap(map: Map<string, number>, nowMs: number): void {
    if (map.size <= 40) return;
    for (const [k, exp] of map.entries()) {
      if (exp <= nowMs) {
        map.delete(k);
      }
    }
  }
}

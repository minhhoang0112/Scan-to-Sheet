import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

export interface UseKeyboardWedgeOptions {
  enabled: boolean;
  burstThresholdMs?: number;
  minLength?: number;
  onScan: (rawText: string) => void;
}

const DEFAULT_BURST_THRESHOLD_MS = 120;
const DEFAULT_MIN_LENGTH = 4;

const IGNORED_MODIFIER_KEYS = new Set([
  'Shift',
  'CapsLock',
  'Control',
  'Alt',
  'Meta',
  'NumLock',
  'ScrollLock',
]);

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }

  const element = target as HTMLElement;
  const tagName = element.tagName?.toUpperCase();
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }

  if (element.isContentEditable) {
    return true;
  }

  if (typeof element.getAttribute === 'function') {
    const contentEditable = element.getAttribute('contenteditable');
    if (
      contentEditable === '' ||
      contentEditable === 'true' ||
      contentEditable === 'plaintext-only'
    ) {
      return true;
    }
  }

  return false;
}

export function useKeyboardWedge(options: UseKeyboardWedgeOptions): {
  handleInputKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  lastBurstAt: number | null;
} {
  const {
    enabled,
    burstThresholdMs = DEFAULT_BURST_THRESHOLD_MS,
    minLength = DEFAULT_MIN_LENGTH,
    onScan,
  } = options;

  const [lastBurstAt, setLastBurstAt] = useState<number | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const handleInputKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter' && e.key !== 'Tab') {
        return;
      }

      const trimmed = e.currentTarget.value.trim();
      if (!trimmed) {
        return;
      }

      e.preventDefault();
      setLastBurstAt(Date.now());
      onScanRef.current(trimmed);
    },
    [],
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    let buffer = '';
    let lastKeyAt = 0;

    const resetBuffer = () => {
      buffer = '';
      lastKeyAt = 0;
    };

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      if (
        isEditableElement(document.activeElement) ||
        isEditableElement(e.target)
      ) {
        resetBuffer();
        return;
      }

      if (IGNORED_MODIFIER_KEYS.has(e.key)) {
        return;
      }

      const now = Date.now();

      if (e.key === 'Enter' || e.key === 'Tab') {
        if (
          buffer.length > 0 &&
          now - lastKeyAt <= burstThresholdMs
        ) {
          const scanned = buffer.trim();
          resetBuffer();
          if (scanned.length >= minLength) {
            e.preventDefault();
            setLastBurstAt(now);
            onScanRef.current(scanned);
          }
          return;
        }
        resetBuffer();
        return;
      }

      if (e.key.length === 1) {
        if (buffer.length > 0 && now - lastKeyAt > burstThresholdMs) {
          buffer = e.key;
        } else {
          buffer += e.key;
        }
        lastKeyAt = now;
        return;
      }

      resetBuffer();
    };

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown);
      resetBuffer();
    };
  }, [enabled, burstThresholdMs, minLength]);

  return {
    handleInputKeyDown,
    lastBurstAt,
  };
}

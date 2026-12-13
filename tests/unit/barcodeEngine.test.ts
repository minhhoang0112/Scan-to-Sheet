import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyCandidates,
  classifySingleCandidate,
  isCandidateCompatibleWithField,
  isValidGtinCheckDigit,
  normalizeMac,
} from '../../src/services/barcodeClassifier';
import { decodeImagePixels } from '../../src/services/barcodeDecoder';
import { useKeyboardWedge } from '../../src/hooks/useKeyboardWedge';
import { DEFAULT_COLUMNS, type ColumnConfig } from '../../src/types/scan';
import {
  generateReferenceLabel1,
  generateReferenceLabel2,
} from '../fixtures/barcodeFixtures';

function getColumnsWithOptionalEnabled(): ColumnConfig[] {
  return DEFAULT_COLUMNS.map((col) =>
    col.key === 'pn' || col.key === 'mn' || col.key === 'notes'
      ? { ...col, enabled: true }
      : { ...col },
  );
}

describe('M2 Barcode Classifier', () => {
  it('normalizes MAC addresses and validates GTIN check digits', () => {
    expect(normalizeMac('90:6d:62:75:32:f9')).toBe('906D627532F9');
    expect(normalizeMac('90-6D-62-75-32-F9')).toBe('906D627532F9');
    expect(normalizeMac('906d.6275.32f9')).toBe('906D627532F9');
    expect(normalizeMac('906D627532F9')).toBe('906D627532F9');

    expect(isValidGtinCheckDigit('810979018193')).toBe(true);
    expect(isValidGtinCheckDigit('001122334455')).toBe(true);
    expect(isValidGtinCheckDigit('001122334457')).toBe(false);
    expect(isValidGtinCheckDigit('12345')).toBe(false);
  });

  it('classifies Reference Label 1 accurately with P/N & M/N disabled and enabled', () => {
    const label1Inputs = [
      { rawText: 'Q3CE-C2GD-FJKB', symbology: 'CODE_128' as const, y: 0.15 },
      { rawText: 'A90-84400', symbology: 'CODE_128' as const, y: 0.35 },
      { rawText: 'MT11-HW', symbology: 'CODE_128' as const, y: 0.55 },
      { rawText: '810979018193', symbology: 'UPC_A' as const, y: 0.8 },
    ];

    // Case 1: Default columns (P/N and M/N disabled) -> P/N, M/N, UPC must go to ignored, never SN/MAC
    const disabledCandidates = label1Inputs.map((item) =>
      classifySingleCandidate(item.rawText, item.symbology, DEFAULT_COLUMNS, {
        bounds: { x: 0.1, y: item.y, width: 0.8, height: 0.15 },
      }),
    );
    const disabledResult = classifyCandidates(disabledCandidates, DEFAULT_COLUMNS);

    expect(disabledResult.assigned.sn?.normalizedValue).toBe('Q3CE-C2GD-FJKB');
    expect(disabledResult.assigned.mac).toBeUndefined();
    expect(Object.keys(disabledResult.assigned.extras)).toHaveLength(0);
    expect(disabledResult.ignored.map((c) => c.normalizedValue)).toEqual(
      expect.arrayContaining(['A90-84400', 'MT11-HW', '810979018193']),
    );
    expect(
      disabledResult.ignored.find((c) => c.normalizedValue === '810979018193')?.fieldType,
    ).toBe('upc');

    // Case 2: P/N & M/N enabled -> assigned to extras, UPC stays ignored
    const enabledCols = getColumnsWithOptionalEnabled();
    const enabledCandidates = label1Inputs.map((item) =>
      classifySingleCandidate(item.rawText, item.symbology, enabledCols, {
        bounds: { x: 0.1, y: item.y, width: 0.8, height: 0.15 },
      }),
    );
    const enabledResult = classifyCandidates(enabledCandidates, enabledCols);

    expect(enabledResult.assigned.sn?.normalizedValue).toBe('Q3CE-C2GD-FJKB');
    expect(enabledResult.assigned.mac).toBeUndefined();
    expect(enabledResult.assigned.extras.pn?.normalizedValue).toBe('A90-84400');
    expect(enabledResult.assigned.extras.mn?.normalizedValue).toBe('MT11-HW');
    expect(enabledResult.ignored.map((c) => c.normalizedValue)).toEqual(['810979018193']);
  });

  it('classifies Reference Label 2 (WBCG01LC75TC + 906D627532F9) without swapping', () => {
    const candidates = [
      classifySingleCandidate('WBCG01LC75TC', 'CODE_128', DEFAULT_COLUMNS, {
        bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.25 },
      }),
      classifySingleCandidate('906D627532F9', 'CODE_128', DEFAULT_COLUMNS, {
        bounds: { x: 0.1, y: 0.65, width: 0.8, height: 0.25 },
      }),
    ];

    const result = classifyCandidates(candidates, DEFAULT_COLUMNS);
    expect(result.assigned.sn?.normalizedValue).toBe('WBCG01LC75TC');
    expect(result.assigned.mac?.normalizedValue).toBe('906D627532F9');
    expect(result.ignored).toHaveLength(0);
  });

  it('applies symbology gating for 12-digit all-numeric barcodes', () => {
    // 001122334455 has a valid GTIN check digit:
    // - Encoded as CODE_128 -> treated as medium-confidence MAC (never misclassified as UPC)
    // - Untyped UNKNOWN (keyboard wedge) -> treated as high-confidence UPC
    const code128Numeric = classifySingleCandidate(
      '001122334455',
      'CODE_128',
      DEFAULT_COLUMNS,
    );
    expect(code128Numeric.fieldType).toBe('mac');
    expect(code128Numeric.confidence).toBe('medium');

    const unknownGtin = classifySingleCandidate(
      '001122334455',
      'UNKNOWN',
      DEFAULT_COLUMNS,
    );
    expect(unknownGtin.fieldType).toBe('upc');
    expect(unknownGtin.confidence).toBe('high');

    // 001122334457 fails GTIN check digit:
    // - UNKNOWN without targetField -> mac low confidence (stays in ignored, never SN)
    // - UNKNOWN targeting MAC -> mac medium confidence
    const unknownNonGtin = classifySingleCandidate(
      '001122334457',
      'UNKNOWN',
      DEFAULT_COLUMNS,
    );
    expect(unknownNonGtin.fieldType).toBe('mac');
    expect(unknownNonGtin.confidence).toBe('low');

    const unknownNonGtinTargeted = classifySingleCandidate(
      '001122334457',
      'UNKNOWN',
      DEFAULT_COLUMNS,
      { targetField: 'mac' },
    );
    expect(unknownNonGtinTargeted.fieldType).toBe('mac');
    expect(unknownNonGtinTargeted.confidence).toBe('medium');

    const multiRes = classifyCandidates([unknownNonGtin], DEFAULT_COLUMNS);
    expect(multiRes.assigned.sn).toBeUndefined();
    expect(multiRes.assigned.mac).toBeUndefined();
    expect(multiRes.ignored).toHaveLength(1);
  });

  it('strips Step 1 prefixes and normalizes values', () => {
    const cols = getColumnsWithOptionalEnabled();

    expect(classifySingleCandidate('S/N (N/S): Q3CE-C2GD-FJKB', 'QR_CODE', cols)).toMatchObject({
      fieldType: 'sn',
      normalizedValue: 'Q3CE-C2GD-FJKB',
      confidence: 'high',
    });
    expect(classifySingleCandidate('Serial No(MSN): WBCG01LC75TC', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'sn',
      normalizedValue: 'WBCG01LC75TC',
      confidence: 'high',
    });
    expect(classifySingleCandidate('MAC(ESN): 90:6D:62:75:32:F9', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'mac',
      normalizedValue: '906D627532F9',
      confidence: 'high',
    });
    expect(classifySingleCandidate('P/N: A90-84400', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'pn',
      normalizedValue: 'A90-84400',
      confidence: 'high',
      matchedColumnKey: 'pn',
    });
    expect(classifySingleCandidate('M/N: MT11-HW', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'mn',
      normalizedValue: 'MT11-HW',
      confidence: 'high',
      matchedColumnKey: 'mn',
    });
    expect(classifySingleCandidate('UPC: 8 10979 01819 3', 'UNKNOWN', cols)).toMatchObject({
      fieldType: 'upc',
      normalizedValue: '810979018193',
      confidence: 'high',
    });
  });

  it('enforces Field-by-Field compatibility filtering', () => {
    const cols = getColumnsWithOptionalEnabled();
    const snCol = cols.find((c) => c.key === 'sn')!;
    const macCol = cols.find((c) => c.key === 'mac')!;
    const pnCol = cols.find((c) => c.key === 'pn')!;
    const mnCol = cols.find((c) => c.key === 'mn')!;

    const snCand = classifySingleCandidate('Q3CE-C2GD-FJKB', 'CODE_128', cols);
    const macCand = classifySingleCandidate('906D627532F9', 'CODE_128', cols);
    const pnCand = classifySingleCandidate('A90-84400', 'CODE_128', cols);
    const mnCand = classifySingleCandidate('MT11-HW', 'CODE_128', cols);
    const upcCand = classifySingleCandidate('810979018193', 'UPC_A', cols);

    expect(isCandidateCompatibleWithField(snCand, snCol)).toBe(true);
    expect(isCandidateCompatibleWithField(pnCand, snCol)).toBe(false);
    expect(isCandidateCompatibleWithField(mnCand, snCol)).toBe(false);
    expect(isCandidateCompatibleWithField(upcCand, snCol)).toBe(false);
    expect(isCandidateCompatibleWithField(macCand, snCol)).toBe(false);

    expect(isCandidateCompatibleWithField(macCand, macCol)).toBe(true);
    expect(isCandidateCompatibleWithField(snCand, macCol)).toBe(false);
    expect(isCandidateCompatibleWithField(pnCand, macCol)).toBe(false);
    expect(isCandidateCompatibleWithField(mnCand, macCol)).toBe(false);
    expect(isCandidateCompatibleWithField(upcCand, macCol)).toBe(false);

    expect(isCandidateCompatibleWithField(pnCand, pnCol)).toBe(true);
    expect(isCandidateCompatibleWithField(snCand, pnCol)).toBe(false);
    expect(isCandidateCompatibleWithField(mnCand, mnCol)).toBe(true);
    expect(isCandidateCompatibleWithField(upcCand, mnCol)).toBe(false);
  });
});

describe('M2 Barcode Decoder (bwip-js RGBA stacked label fixtures)', () => {
  it('decodes all 4 barcodes from Reference Label 1 and classifies SN/PN/MN/UPC accurately', async () => {
    const label1 = await generateReferenceLabel1();
    const decoded = await decodeImagePixels(label1.rgba, label1.width, label1.height, {
      mode: 'multi',
      useNativeDetector: false,
    });

    const texts = decoded.map((d) => d.rawText);
    expect(texts).toEqual(
      expect.arrayContaining(['Q3CE-C2GD-FJKB', 'A90-84400', 'MT11-HW', '810979018193']),
    );

    const enabledCols = getColumnsWithOptionalEnabled();
    const candidates = decoded.map((raw) =>
      classifySingleCandidate(raw.rawText, raw.symbology, enabledCols, {
        bounds: raw.bounds,
      }),
    );
    const classified = classifyCandidates(candidates, enabledCols);

    expect(classified.assigned.sn?.normalizedValue).toBe('Q3CE-C2GD-FJKB');
    expect(classified.assigned.mac).toBeUndefined();
    expect(classified.assigned.extras.pn?.normalizedValue).toBe('A90-84400');
    expect(classified.assigned.extras.mn?.normalizedValue).toBe('MT11-HW');
    expect(classified.ignored.map((c) => c.normalizedValue)).toContain('810979018193');
  }, 20000);

  it('decodes stacked Reference Label 2 and isolates top vs bottom barcodes via Field ROI', async () => {
    const label2 = await generateReferenceLabel2();

    // Auto Multi-Barcode mode
    const multiDecoded = await decodeImagePixels(label2.rgba, label2.width, label2.height, {
      mode: 'multi',
      useNativeDetector: false,
    });
    expect(multiDecoded.map((d) => d.rawText)).toEqual(
      expect.arrayContaining(['WBCG01LC75TC', '906D627532F9']),
    );

    const candidates = multiDecoded.map((raw) =>
      classifySingleCandidate(raw.rawText, raw.symbology, DEFAULT_COLUMNS, {
        bounds: raw.bounds,
      }),
    );
    const classified = classifyCandidates(candidates, DEFAULT_COLUMNS);
    expect(classified.assigned.sn?.normalizedValue).toBe('WBCG01LC75TC');
    expect(classified.assigned.mac?.normalizedValue).toBe('906D627532F9');

    // Field-by-Field ROI cropping: top half vs bottom half
    const topRoi = await decodeImagePixels(label2.rgba, label2.width, label2.height, {
      mode: 'field',
      roi: { x: 0, y: 0, width: 1, height: 0.48 },
      useNativeDetector: false,
    });
    expect(topRoi).toHaveLength(1);
    expect(topRoi[0].rawText).toBe('WBCG01LC75TC');

    const bottomRoi = await decodeImagePixels(label2.rgba, label2.width, label2.height, {
      mode: 'field',
      roi: { x: 0, y: 0.52, width: 1, height: 0.48 },
      useNativeDetector: false,
    });
    expect(bottomRoi).toHaveLength(1);
    expect(bottomRoi[0].rawText).toBe('906D627532F9');
  }, 20000);
});

describe('M2 Hardware Keyboard Wedge Hook (useKeyboardWedge)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('submits focused input on Enter and Tab when non-empty, leaving empty Tab unobstructed', () => {
    const onScan = vi.fn();

    function WedgeHarness() {
      const { handleInputKeyDown } = useKeyboardWedge({
        enabled: true,
        onScan,
      });
      return React.createElement('input', {
        'data-testid': 'wedge-test-input',
        onKeyDown: handleInputKeyDown,
      });
    }

    render(React.createElement(WedgeHarness));
    const input = screen.getByTestId('wedge-test-input') as HTMLInputElement;

    // Empty Tab should not trigger onScan or preventDefault
    const emptyTabPrevented = !fireEvent.keyDown(input, { key: 'Tab' });
    expect(emptyTabPrevented).toBe(false);
    expect(onScan).not.toHaveBeenCalled();

    // Non-empty Enter triggers onScan and prevents default
    input.value = '  Q3CE-C2GD-FJKB  ';
    const enterPrevented = !fireEvent.keyDown(input, { key: 'Enter' });
    expect(enterPrevented).toBe(true);
    expect(onScan).toHaveBeenCalledWith('Q3CE-C2GD-FJKB');

    // Non-empty Tab triggers onScan and prevents default
    input.value = '906D627532F9';
    const tabPrevented = !fireEvent.keyDown(input, { key: 'Tab' });
    expect(tabPrevented).toBe(true);
    expect(onScan).toHaveBeenCalledWith('906D627532F9');
    expect(onScan).toHaveBeenCalledTimes(2);
  });

  it('captures global rapid bursts (< 120ms) terminated by Enter or Tab and ignores slow typing or focused inputs', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T16:00:00.000Z'));

    const onScan = vi.fn();
    const { result } = renderHook(() =>
      useKeyboardWedge({
        enabled: true,
        burstThresholdMs: 120,
        minLength: 4,
        onScan,
      }),
    );

    const dispatchBurst = (text: string, terminator: 'Enter' | 'Tab', intervalMs: number) => {
      for (const ch of text) {
        act(() => {
          vi.advanceTimersByTime(intervalMs);
          window.dispatchEvent(new KeyboardEvent('keydown', { key: ch, cancelable: true }));
        });
      }
      act(() => {
        vi.advanceTimersByTime(intervalMs);
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: terminator, cancelable: true }),
        );
      });
    };

    // Rapid Enter burst
    dispatchBurst('WBCG01LC75TC', 'Enter', 12);
    expect(onScan).toHaveBeenCalledWith('WBCG01LC75TC');
    expect(result.current.lastBurstAt).not.toBeNull();

    // Rapid Tab burst
    dispatchBurst('906D627532F9', 'Tab', 15);
    expect(onScan).toHaveBeenCalledWith('906D627532F9');
    expect(onScan).toHaveBeenCalledTimes(2);

    // Slow typing (> 120ms per keystroke) must be ignored
    dispatchBurst('SLOW1234', 'Enter', 200);
    expect(onScan).toHaveBeenCalledTimes(2);

    // Focused <input> must not trigger global burst capture
    const externalInput = document.createElement('input');
    document.body.appendChild(externalInput);
    externalInput.focus();

    for (const ch of 'IGNORED123') {
      act(() => {
        vi.advanceTimersByTime(10);
        externalInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }),
        );
      });
    }
    act(() => {
      vi.advanceTimersByTime(10);
      externalInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });

    expect(onScan).toHaveBeenCalledTimes(2);
    document.body.removeChild(externalInput);
  });
});

import type {
  BarcodeSymbology,
  BoundingBox,
  ColumnConfig,
  ColumnKey,
  DecodedCandidate,
  ScanClassificationResult,
  ScanFieldType,
} from '../types/scan';

const SN_PREFIX_RE =
  /^(?:S\/N(?:\s*\(N\/S\))?|SN|Serial\s*No(?:\s*\(MSN\))?|MSN)\s*[:=]\s*(.+)$/i;
const MAC_PREFIX_RE =
  /^(?:MAC(?:\s*\(ESN\))?|ESN|ETH\s*MAC|WLAN\s*MAC)\s*[:=]\s*(.+)$/i;
const PN_PREFIX_RE = /^(?:P\/N|PN|Part\s*No)\s*[:=]\s*(.+)$/i;
const MN_PREFIX_RE =
  /^(?:M\/N(?:\s*\(N\/M\))?|MN|Model(?:\s*No)?)\s*[:=]\s*(.+)$/i;
const UPC_PREFIX_RE = /^(?:UPC|EAN|GTIN)\s*[:=]\s*(.+)$/i;

const SEPARATED_MAC_COLON_DASH_RE = /^(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;
const SEPARATED_MAC_DOT_RE = /^(?:[0-9A-Fa-f]{4}\.){2}[0-9A-Fa-f]{4}$/;
const CONTINUOUS_12_HEX_RE = /^[0-9A-Fa-f]{12}$/;
const HEX_LETTER_RE = /[A-Fa-f]/;
const ALL_12_DIGITS_RE = /^\d{12}$/;
const GTIN_LENGTH_RE = /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/;

const MN_HW_SUFFIX_RE = /^[A-Z0-9][A-Z0-9-]{1,10}-HW$/i;
const MN_SHORT_RE = /^[A-Z]{2,4}\d{1,4}(?:-[A-Z0-9]{1,4})?$/i;

const PN_STRICT_RE = /^[A-Z]\d{2}-\d{4,6}$/i;
const PN_COMMON_RE = /^(?:[A-Z]{1,3}\d{2,4}-[A-Z0-9]{3,6}|MA-[A-Z0-9-]+)$/i;

const SN_HYPHENATED_RE = /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2,}$/i;
const SN_CONTINUOUS_RE = /^[A-Z0-9]{10,24}$/i;
const SN_GENERAL_RE = /^[A-Z0-9][A-Z0-9-]{7,25}[A-Z0-9]$/i;
const NON_HEX_LETTER_RE = /[G-Zg-z]/;

const RETAIL_UPC_SYMBOLOGIES = new Set<BarcodeSymbology>([
  'UPC_A',
  'UPC_E',
  'EAN_13',
  'EAN_8',
]);

const CONFIDENCE_RANK: Record<DecodedCandidate['confidence'], number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function normalizeMac(value: string): string {
  const compact = value.replace(/[:\-.\s]/g, '').toUpperCase();
  if (CONTINUOUS_12_HEX_RE.test(compact)) {
    return compact;
  }
  return value.trim().toUpperCase();
}

export function isValidGtinCheckDigit(digits: string): boolean {
  if (!GTIN_LENGTH_RE.test(digits)) {
    return false;
  }

  const payload = digits.slice(0, -1);
  const checkDigit = Number(digits[digits.length - 1]);
  let sum = 0;

  for (let i = payload.length - 1, posFromRight = 1; i >= 0; i--, posFromRight++) {
    const digit = Number(payload[i]);
    sum += posFromRight % 2 === 1 ? digit * 3 : digit;
  }

  const expected = (10 - (sum % 10)) % 10;
  return expected === checkDigit;
}

function findEnabledColumnKey(
  columns: ColumnConfig[],
  fieldType: ScanFieldType,
): ColumnKey | undefined {
  const match = columns
    .filter((col) => col.enabled && col.fieldType === fieldType)
    .sort((a, b) => a.order - b.order)[0];
  return match?.key;
}

function makeCandidate(
  rawText: string,
  normalizedValue: string,
  symbology: BarcodeSymbology,
  fieldType: ScanFieldType,
  confidence: DecodedCandidate['confidence'],
  reason: string,
  bounds?: BoundingBox,
  matchedColumnKey?: ColumnKey,
): DecodedCandidate {
  return {
    rawText,
    normalizedValue,
    symbology,
    fieldType,
    confidence,
    reason,
    ...(bounds ? { bounds } : {}),
    ...(matchedColumnKey !== undefined ? { matchedColumnKey } : {}),
  };
}

export function classifySingleCandidate(
  rawText: string,
  symbology: BarcodeSymbology,
  columns: ColumnConfig[],
  options?: { bounds?: BoundingBox; targetField?: ColumnKey },
): DecodedCandidate {
  const trimmed = rawText.trim();
  const bounds = options?.bounds;

  if (!trimmed) {
    return makeCandidate(
      rawText,
      '',
      symbology,
      'unknown',
      'low',
      'Empty barcode value',
      bounds,
    );
  }

  // Step 1: Prefix Stripping & Normalization
  const snMatch = trimmed.match(SN_PREFIX_RE);
  if (snMatch) {
    const stripped = snMatch[1].trim();
    if (stripped) {
      return makeCandidate(
        rawText,
        stripped,
        symbology,
        'sn',
        'high',
        'Matched SN prefix',
        bounds,
        'sn',
      );
    }
  }

  const macMatch = trimmed.match(MAC_PREFIX_RE);
  if (macMatch) {
    const stripped = macMatch[1].trim();
    if (stripped) {
      return makeCandidate(
        rawText,
        normalizeMac(stripped),
        symbology,
        'mac',
        'high',
        'Matched MAC prefix',
        bounds,
        'mac',
      );
    }
  }

  const pnMatch = trimmed.match(PN_PREFIX_RE);
  if (pnMatch) {
    const stripped = pnMatch[1].trim();
    if (stripped) {
      return makeCandidate(
        rawText,
        stripped,
        symbology,
        'pn',
        'high',
        'Matched P/N prefix',
        bounds,
        findEnabledColumnKey(columns, 'pn'),
      );
    }
  }

  const mnMatch = trimmed.match(MN_PREFIX_RE);
  if (mnMatch) {
    const stripped = mnMatch[1].trim();
    if (stripped) {
      return makeCandidate(
        rawText,
        stripped,
        symbology,
        'mn',
        'high',
        'Matched M/N prefix',
        bounds,
        findEnabledColumnKey(columns, 'mn'),
      );
    }
  }

  const upcMatch = trimmed.match(UPC_PREFIX_RE);
  if (upcMatch) {
    const stripped = upcMatch[1].trim();
    if (stripped) {
      const compact = stripped.replace(/[\s-]/g, '');
      const normalized = /^\d+$/.test(compact) ? compact : stripped;
      return makeCandidate(
        rawText,
        normalized,
        symbology,
        'upc',
        'high',
        'Matched UPC/EAN/GTIN prefix',
        bounds,
      );
    }
  }

  // Step 2: Unprefixed Classification Precedence
  // 1. Retail GTIN / UPC / EAN (checked BEFORE MAC and SN)
  if (RETAIL_UPC_SYMBOLOGIES.has(symbology)) {
    const compact = trimmed.replace(/[\s-]/g, '');
    return makeCandidate(
      rawText,
      /^\d+$/.test(compact) ? compact : trimmed,
      symbology,
      'upc',
      'high',
      `Retail ${symbology} symbology`,
      bounds,
    );
  }

  if (symbology === 'UNKNOWN') {
    const compactDigits = trimmed.replace(/[\s-]/g, '');
    if (isValidGtinCheckDigit(compactDigits)) {
      return makeCandidate(
        rawText,
        compactDigits,
        symbology,
        'upc',
        'high',
        'Valid GTIN/UPC check digit',
        bounds,
      );
    }
  }

  // 2. MAC Address
  if (
    SEPARATED_MAC_COLON_DASH_RE.test(trimmed) ||
    SEPARATED_MAC_DOT_RE.test(trimmed)
  ) {
    return makeCandidate(
      rawText,
      normalizeMac(trimmed),
      symbology,
      'mac',
      'high',
      'Separated 12-hex MAC address',
      bounds,
      'mac',
    );
  }

  if (CONTINUOUS_12_HEX_RE.test(trimmed)) {
    if (HEX_LETTER_RE.test(trimmed)) {
      return makeCandidate(
        rawText,
        normalizeMac(trimmed),
        symbology,
        'mac',
        'high',
        '12-hex MAC address',
        bounds,
        'mac',
      );
    }

    if (ALL_12_DIGITS_RE.test(trimmed)) {
      if (symbology === 'CODE_128') {
        return makeCandidate(
          rawText,
          normalizeMac(trimmed),
          symbology,
          'mac',
          'medium',
          '12-digit Code 128 candidate MAC',
          bounds,
          'mac',
        );
      }

      if (symbology === 'UNKNOWN') {
        return makeCandidate(
          rawText,
          normalizeMac(trimmed),
          symbology,
          'mac',
          options?.targetField === 'mac' ? 'medium' : 'low',
          '12-digit numeric candidate MAC',
          bounds,
          'mac',
        );
      }
    }
  }

  // 3. Model Number (M/N) - always evaluated regardless of whether mn is enabled
  if (MN_HW_SUFFIX_RE.test(trimmed)) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'mn',
      'high',
      'Hardware model number (-HW)',
      bounds,
      findEnabledColumnKey(columns, 'mn'),
    );
  }

  if (MN_SHORT_RE.test(trimmed) && trimmed.length <= 9) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'mn',
      'medium',
      'Short model number pattern',
      bounds,
      findEnabledColumnKey(columns, 'mn'),
    );
  }

  // 4. Part Number (P/N) - always evaluated regardless of whether pn is enabled
  if (PN_STRICT_RE.test(trimmed)) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'pn',
      'high',
      'Part number pattern',
      bounds,
      findEnabledColumnKey(columns, 'pn'),
    );
  }

  if (PN_COMMON_RE.test(trimmed)) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'pn',
      'medium',
      'Common part number pattern',
      bounds,
      findEnabledColumnKey(columns, 'pn'),
    );
  }

  // 5. Custom Enabled Column Patterns
  const customColumns = columns
    .filter((col) => col.enabled && Boolean(col.customPattern?.trim()))
    .sort((a, b) => a.order - b.order);

  for (const col of customColumns) {
    const pattern = col.customPattern?.trim();
    if (!pattern) continue;
    try {
      const re = new RegExp(pattern, 'i');
      if (re.test(trimmed)) {
        const normalizedValue =
          col.fieldType === 'mac' ? normalizeMac(trimmed) : trimmed;
        return makeCandidate(
          rawText,
          normalizedValue,
          symbology,
          col.fieldType,
          'high',
          `Matched custom pattern for ${col.label}`,
          bounds,
          col.key,
        );
      }
    } catch {
      // Ignore malformed user regex
    }
  }

  // 6. Serial Number (SN)
  if (SN_HYPHENATED_RE.test(trimmed)) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'sn',
      'high',
      'Hyphenated serial number',
      bounds,
      'sn',
    );
  }

  if (
    SN_CONTINUOUS_RE.test(trimmed) &&
    (NON_HEX_LETTER_RE.test(trimmed) || trimmed.length !== 12)
  ) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'sn',
      'high',
      'Alphanumeric serial number',
      bounds,
      'sn',
    );
  }

  if (SN_GENERAL_RE.test(trimmed) && !ALL_12_DIGITS_RE.test(trimmed)) {
    return makeCandidate(
      rawText,
      trimmed,
      symbology,
      'sn',
      'medium',
      'General serial number pattern',
      bounds,
      'sn',
    );
  }

  // 7. Fallback
  return makeCandidate(
    rawText,
    trimmed,
    symbology,
    'unknown',
    'low',
    'Unclassified barcode value',
    bounds,
  );
}

export function classifyCandidates(
  candidates: DecodedCandidate[],
  columns: ColumnConfig[],
): ScanClassificationResult {
  // Deduplicate identical (normalizedValue, symbology) pairs
  const dedupedMap = new Map<string, DecodedCandidate>();
  for (const candidate of candidates) {
    const dedupKey = `${candidate.normalizedValue}::${candidate.symbology}`;
    const existing = dedupedMap.get(dedupKey);
    if (!existing) {
      dedupedMap.set(dedupKey, candidate);
      continue;
    }

    const existingRank = CONFIDENCE_RANK[existing.confidence];
    const nextRank = CONFIDENCE_RANK[candidate.confidence];
    if (nextRank > existingRank) {
      dedupedMap.set(dedupKey, {
        ...candidate,
        bounds: candidate.bounds ?? existing.bounds,
      });
    } else if (!existing.bounds && candidate.bounds) {
      dedupedMap.set(dedupKey, {
        ...existing,
        bounds: candidate.bounds,
      });
    }
  }

  // Sort by confidence (high > medium > low), then spatial y (top-to-bottom)
  const sorted = Array.from(dedupedMap.values()).sort((a, b) => {
    const confDiff = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
    if (confDiff !== 0) {
      return confDiff;
    }
    const ay = a.bounds?.y ?? 0.5;
    const by = b.bounds?.y ?? 0.5;
    return ay - by;
  });

  const enabledColumns = columns
    .filter((col) => col.enabled)
    .sort((a, b) => a.order - b.order);
  const enabledByKey = new Map<ColumnKey, ColumnConfig>();
  for (const col of enabledColumns) {
    enabledByKey.set(col.key, col);
  }

  const assigned: ScanClassificationResult['assigned'] = {
    extras: {},
  };
  const ignored: DecodedCandidate[] = [];

  for (const candidate of sorted) {
    // Low-confidence candidates (e.g., unknown or 12-digit numeric UNKNOWN MAC)
    // remain in ignored/selectable chips rather than auto-populating fields.
    if (candidate.confidence === 'low') {
      ignored.push(candidate);
      continue;
    }

    if (candidate.fieldType === 'sn') {
      if (!assigned.sn) {
        assigned.sn = candidate;
      } else {
        ignored.push(candidate);
      }
      continue;
    }

    if (candidate.fieldType === 'mac') {
      if (!assigned.mac) {
        assigned.mac = candidate;
      } else {
        ignored.push(candidate);
      }
      continue;
    }

    if (candidate.fieldType === 'upc') {
      // Check if an enabled custom column explicitly matched this candidate
      if (
        candidate.matchedColumnKey &&
        enabledByKey.has(candidate.matchedColumnKey) &&
        candidate.matchedColumnKey !== 'sn' &&
        candidate.matchedColumnKey !== 'mac' &&
        candidate.matchedColumnKey !== 'scannedAt' &&
        !assigned.extras[candidate.matchedColumnKey]
      ) {
        assigned.extras[candidate.matchedColumnKey] = candidate;
      } else {
        ignored.push(candidate);
      }
      continue;
    }

    // Map pn / mn / custom fieldType to matching enabled ColumnConfig keys
    let targetCol: ColumnConfig | undefined;
    if (candidate.matchedColumnKey && enabledByKey.has(candidate.matchedColumnKey)) {
      targetCol = enabledByKey.get(candidate.matchedColumnKey);
    } else {
      targetCol = enabledColumns.find(
        (col) =>
          col.key !== 'sn' &&
          col.key !== 'mac' &&
          col.key !== 'scannedAt' &&
          col.fieldType === candidate.fieldType,
      );
    }

    if (
      targetCol &&
      targetCol.key !== 'sn' &&
      targetCol.key !== 'mac' &&
      targetCol.key !== 'scannedAt' &&
      !assigned.extras[targetCol.key]
    ) {
      assigned.extras[targetCol.key] = {
        ...candidate,
        matchedColumnKey: targetCol.key,
      };
    } else {
      ignored.push(candidate);
    }
  }

  return {
    candidates: sorted,
    assigned,
    ignored,
  };
}

export function isCandidateCompatibleWithField(
  candidate: DecodedCandidate,
  targetColumn: ColumnConfig,
): boolean {
  if (targetColumn.key === 'sn' || targetColumn.fieldType === 'sn') {
    return candidate.fieldType === 'sn' || candidate.matchedColumnKey === targetColumn.key;
  }

  if (targetColumn.key === 'mac' || targetColumn.fieldType === 'mac') {
    return candidate.fieldType === 'mac' || candidate.matchedColumnKey === targetColumn.key;
  }

  if (targetColumn.fieldType === 'pn' || targetColumn.fieldType === 'mn') {
    return (
      candidate.fieldType === targetColumn.fieldType ||
      candidate.matchedColumnKey === targetColumn.key
    );
  }

  if (targetColumn.fieldType === 'upc') {
    return candidate.fieldType === 'upc' || candidate.matchedColumnKey === targetColumn.key;
  }

  // Custom / notes scannable column
  if (targetColumn.customPattern?.trim()) {
    if (candidate.matchedColumnKey === targetColumn.key) {
      return true;
    }
    try {
      const re = new RegExp(targetColumn.customPattern.trim(), 'i');
      return re.test(candidate.rawText) || re.test(candidate.normalizedValue);
    } catch {
      return false;
    }
  }

  return candidate.fieldType !== 'upc';
}

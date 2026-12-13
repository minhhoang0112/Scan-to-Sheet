import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  LuminanceSource,
  MultiFormatReader,
  ReaderException,
  Result,
  RGBLuminanceSource,
} from '@zxing/library';
import type { BarcodeSymbology, BoundingBox, ScanMode } from '../types/scan';

export interface DecodeOptions {
  mode: ScanMode;
  roi?: BoundingBox;
  useNativeDetector?: boolean;
  /** Ultra-fast low-latency mode for live camera frames (avoids blocking main thread) */
  fastLive?: boolean;
}

export interface RawDecodedBarcode {
  rawText: string;
  symbology: BarcodeSymbology;
  bounds?: BoundingBox;
}

interface NativeDetectedBarcode {
  rawValue?: string;
  format?: string;
  boundingBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface NativeBarcodeDetector {
  detect(source: unknown): Promise<NativeDetectedBarcode[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
}

const DEFAULT_FIELD_VIDEO_ROI: BoundingBox = {
  x: 0.07,
  y: 0.36,
  width: 0.86,
  height: 0.28,
};

const ONE_D_ZXING_FORMATS: BarcodeFormat[] = [
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
];

const SUPPORTED_ZXING_FORMATS: BarcodeFormat[] = [
  ...ONE_D_ZXING_FORMATS,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
];

const NATIVE_DETECTOR_FORMATS = [
  'code_128',
  'code_39',
  'code_93',
  'upc_a',
  'upc_e',
  'ean_13',
  'ean_8',
  'qr_code',
  'data_matrix',
];

const MAX_RECURSION_DEPTH = 4;
const MIN_RECURSION_WIDTH = 40;
const MIN_RECURSION_HEIGHT = 18;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mapZXingFormat(format: BarcodeFormat): BarcodeSymbology {
  switch (format) {
    case BarcodeFormat.CODE_128:
      return 'CODE_128';
    case BarcodeFormat.CODE_39:
      return 'CODE_39';
    case BarcodeFormat.CODE_93:
      return 'CODE_93';
    case BarcodeFormat.UPC_A:
      return 'UPC_A';
    case BarcodeFormat.UPC_E:
      return 'UPC_E';
    case BarcodeFormat.EAN_13:
      return 'EAN_13';
    case BarcodeFormat.EAN_8:
      return 'EAN_8';
    case BarcodeFormat.QR_CODE:
      return 'QR_CODE';
    case BarcodeFormat.DATA_MATRIX:
      return 'DATA_MATRIX';
    default:
      return 'UNKNOWN';
  }
}

function mapNativeFormat(format: string | undefined): BarcodeSymbology {
  switch ((format ?? '').toLowerCase()) {
    case 'code_128':
      return 'CODE_128';
    case 'code_39':
      return 'CODE_39';
    case 'code_93':
      return 'CODE_93';
    case 'upc_a':
      return 'UPC_A';
    case 'upc_e':
      return 'UPC_E';
    case 'ean_13':
      return 'EAN_13';
    case 'ean_8':
      return 'EAN_8';
    case 'qr_code':
      return 'QR_CODE';
    case 'data_matrix':
      return 'DATA_MATRIX';
    default:
      return 'UNKNOWN';
  }
}

interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function resolveRoiRect(
  frameWidth: number,
  frameHeight: number,
  roi?: BoundingBox,
): PixelRect {
  if (!roi) {
    return { x: 0, y: 0, width: frameWidth, height: frameHeight };
  }

  const nx = clamp(roi.x, 0, 0.99);
  const ny = clamp(roi.y, 0, 0.99);
  const nw = clamp(roi.width, 0.01, 1 - nx);
  const nh = clamp(roi.height, 0.01, 1 - ny);

  const x = clamp(Math.floor(nx * frameWidth), 0, frameWidth - 1);
  const y = clamp(Math.floor(ny * frameHeight), 0, frameHeight - 1);
  const width = clamp(Math.round(nw * frameWidth), 1, frameWidth - x);
  const height = clamp(Math.round(nh * frameHeight), 1, frameHeight - y);

  return { x, y, width, height };
}

function mapCropBoundsToFullFrame(
  cropBounds: BoundingBox | undefined,
  roiRect: PixelRect,
  fullWidth: number,
  fullHeight: number,
): BoundingBox | undefined {
  if (!cropBounds) {
    return undefined;
  }

  const x = clamp((roiRect.x + cropBounds.x * roiRect.width) / fullWidth, 0, 1);
  const y = clamp((roiRect.y + cropBounds.y * roiRect.height) / fullHeight, 0, 1);
  const width = clamp((cropBounds.width * roiRect.width) / fullWidth, 0, 1 - x);
  const height = clamp((cropBounds.height * roiRect.height) / fullHeight, 0, 1 - y);

  return { x, y, width, height };
}

function cropRgbaBuffer(
  rgba: Uint8ClampedArray,
  fullWidth: number,
  rect: PixelRect,
): Uint8ClampedArray {
  if (rect.x === 0 && rect.y === 0 && rect.width === fullWidth) {
    const needed = rect.width * rect.height * 4;
    if (rgba.length === needed) {
      return rgba;
    }
  }

  const out = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row++) {
    const srcStart = ((rect.y + row) * fullWidth + rect.x) * 4;
    const srcEnd = srcStart + rect.width * 4;
    out.set(rgba.subarray(srcStart, srcEnd), row * rect.width * 4);
  }
  return out;
}

/**
 * Convert RGBA pixel data (4 bytes/pixel) to 1-byte-per-pixel grayscale luminance
 * for @zxing/library RGBLuminanceSource, compositing transparent pixels over white.
 */
function rgbaToGrayscaleLuminance(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const pixelCount = width * height;
  const luminance = new Uint8ClampedArray(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];
    const a = rgba[offset + 3];
    const gray = (77 * r + 150 * g + 29 * b) >> 8;
    luminance[i] =
      a === 255 ? gray : ((gray * a + 255 * (255 - a)) / 255) | 0;
  }

  return luminance;
}

function createReader(
  formats: BarcodeFormat[] = SUPPORTED_ZXING_FORMATS,
  tryHarder = true,
): MultiFormatReader {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, formats);
  if (tryHarder) {
    hints.set(DecodeHintType.TRY_HARDER, true);
  }

  const reader = new MultiFormatReader();
  reader.setHints(hints);
  return reader;
}

interface CachedReaders {
  fullReader: MultiFormatReader;
  fastFullReader: MultiFormatReader;
  oneDHarderReader: MultiFormatReader;
  bandReader: MultiFormatReader;
}

let cachedReaders: CachedReaders | null = null;
function getCachedReaders(): CachedReaders {
  if (!cachedReaders) {
    cachedReaders = {
      fullReader: createReader(SUPPORTED_ZXING_FORMATS, true),
      fastFullReader: createReader(SUPPORTED_ZXING_FORMATS, false),
      oneDHarderReader: createReader(ONE_D_ZXING_FORMATS, true),
      bandReader: createReader(ONE_D_ZXING_FORMATS, false),
    };
  }
  return cachedReaders;
}

const LIVE_MULTI_BAND_SPECS: Array<{ yRatio: number; hRatio: number }> = [
  { yRatio: 0.05, hRatio: 0.24 },
  { yRatio: 0.22, hRatio: 0.24 },
  { yRatio: 0.39, hRatio: 0.24 },
  { yRatio: 0.56, hRatio: 0.24 },
  { yRatio: 0.73, hRatio: 0.24 },
];

let cachedVideoCanvas: HTMLCanvasElement | null = null;
let cachedNativeDetectorCtor: NativeBarcodeDetectorConstructor | null = null;
let cachedNativeDetector: NativeBarcodeDetector | null = null;

function cropLuminance(
  luminance: Uint8ClampedArray,
  fullWidth: number,
  rect: PixelRect,
): Uint8ClampedArray {
  if (rect.x === 0 && rect.y === 0 && rect.width === fullWidth) {
    const needed = rect.width * rect.height;
    if (luminance.length === needed) {
      return luminance;
    }
  }

  const out = new Uint8ClampedArray(rect.width * rect.height);
  for (let row = 0; row < rect.height; row++) {
    const srcStart = (rect.y + row) * fullWidth + rect.x;
    out.set(luminance.subarray(srcStart, srcStart + rect.width), row * rect.width);
  }
  return out;
}

/**
 * Tile-based local contrast normalization (stretches low-contrast regions like
 * cardboard labels and shadowed areas to [0..255] without letting distant bright/dark
 * clutter corrupt local binarization).
 */
function localContrastNormalize(
  luminance: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  if (width < 16 || height < 16) {
    return luminance;
  }

  const tileW = clamp(Math.round(width / 12), 16, 48);
  const tileH = clamp(Math.round(height / 12), 16, 48);
  const cols = Math.max(1, Math.ceil(width / tileW));
  const rows = Math.max(1, Math.ceil(height / tileH));
  const totalTiles = cols * rows;

  const tileLo = new Float32Array(totalTiles);
  const tileHi = new Float32Array(totalTiles);
  const tileValid = new Uint8Array(totalTiles);

  const MIN_TILE_RANGE = 18;

  for (let ty = 0; ty < rows; ty++) {
    const y0 = ty * tileH;
    const y1 = Math.min(height, y0 + tileH);
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tileW;
      const x1 = Math.min(width, x0 + tileW);
      let min = 255;
      let max = 0;
      for (let y = y0; y < y1; y++) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x++) {
          const v = luminance[rowOffset + x];
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      const idx = ty * cols + tx;
      if (max - min >= MIN_TILE_RANGE) {
        tileLo[idx] = min;
        tileHi[idx] = max;
        tileValid[idx] = 1;
      } else {
        tileLo[idx] = min;
        tileHi[idx] = max;
      }
    }
  }

  // Propagate valid lo/hi bounds into flat quiet-zone tiles
  const filledLo = new Float32Array(tileLo);
  const filledHi = new Float32Array(tileHi);
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const idx = ty * cols + tx;
      if (tileValid[idx]) continue;

      let found = false;
      for (let radius = 1; radius <= 4 && !found; radius++) {
        let sumLo = 0;
        let sumHi = 0;
        let count = 0;
        const yStart = Math.max(0, ty - radius);
        const yEnd = Math.min(rows - 1, ty + radius);
        const xStart = Math.max(0, tx - radius);
        const xEnd = Math.min(cols - 1, tx + radius);
        for (let ny = yStart; ny <= yEnd; ny++) {
          for (let nx = xStart; nx <= xEnd; nx++) {
            const nIdx = ny * cols + nx;
            if (tileValid[nIdx]) {
              sumLo += tileLo[nIdx];
              sumHi += tileHi[nIdx];
              count++;
            }
          }
        }
        if (count > 0) {
          filledLo[idx] = sumLo / count;
          filledHi[idx] = sumHi / count;
          found = true;
        }
      }

      if (!found) {
        filledLo[idx] = 0;
        filledHi[idx] = 255;
      }
    }
  }

  // Bilinearly interpolate tile bounds per pixel
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) / tileH - 0.5;
    const ty0 = clamp(Math.floor(gy), 0, rows - 1);
    const ty1 = clamp(ty0 + 1, 0, rows - 1);
    const fy = clamp(gy - ty0, 0, 1);

    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) / tileW - 0.5;
      const tx0 = clamp(Math.floor(gx), 0, cols - 1);
      const tx1 = clamp(tx0 + 1, 0, cols - 1);
      const fx = clamp(gx - tx0, 0, 1);

      const i00 = ty0 * cols + tx0;
      const i10 = ty0 * cols + tx1;
      const i01 = ty1 * cols + tx0;
      const i11 = ty1 * cols + tx1;

      const lo0 = filledLo[i00] * (1 - fx) + filledLo[i10] * fx;
      const lo1 = filledLo[i01] * (1 - fx) + filledLo[i11] * fx;
      const lo = lo0 * (1 - fy) + lo1 * fy;

      const hi0 = filledHi[i00] * (1 - fx) + filledHi[i10] * fx;
      const hi1 = filledHi[i01] * (1 - fx) + filledHi[i11] * fx;
      const hi = hi0 * (1 - fy) + hi1 * fy;

      const range = Math.max(MIN_TILE_RANGE, hi - lo);
      const stretched = ((luminance[rowOffset + x] - lo) * 255) / range;
      out[rowOffset + x] = clamp(Math.round(stretched), 0, 255);
    }
  }

  return out;
}

function rotateLuminance(
  luminance: Uint8ClampedArray,
  width: number,
  height: number,
  angleDeg: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height);
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const fx = clamp(dx * cos + dy * sin + cx, 0, width - 1);
      const fy = clamp(-dx * sin + dy * cos + cy, 0, height - 1);

      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(width - 1, x0 + 1);
      const y1 = Math.min(height - 1, y0 + 1);
      const wx = fx - x0;
      const wy = fy - y0;

      const v00 = luminance[y0 * width + x0];
      const v10 = luminance[y0 * width + x1];
      const v01 = luminance[y1 * width + x0];
      const v11 = luminance[y1 * width + x1];

      const top = v00 * (1 - wx) + v10 * wx;
      const bot = v01 * (1 - wx) + v11 * wx;
      out[rowOffset + x] = Math.round(top * (1 - wy) + bot * wy);
    }
  }

  return out;
}

function unrotateBounds(
  bounds: BoundingBox | undefined,
  angleDeg: number,
): BoundingBox | undefined {
  if (!bounds) {
    return undefined;
  }

  const rad = (-angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = bounds.x + bounds.width / 2 - 0.5;
  const cy = bounds.y + bounds.height / 2 - 0.5;
  const rcx = cx * cos + cy * sin + 0.5;
  const rcy = -cx * sin + cy * cos + 0.5;

  const x = clamp(rcx - bounds.width / 2, 0, 1);
  const y = clamp(rcy - bounds.height / 2, 0, 1);
  return {
    x,
    y,
    width: clamp(bounds.width, 0, 1 - x),
    height: clamp(bounds.height, 0, 1 - y),
  };
}

function tryDecodeSource(
  reader: MultiFormatReader,
  source: LuminanceSource,
  tryGlobalFallback: boolean,
): Result | null {
  try {
    reader.reset();
    return reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source)));
  } catch (err) {
    if (!(err instanceof ReaderException)) {
      return null;
    }
  }

  if (tryGlobalFallback) {
    try {
      reader.reset();
      return reader.decodeWithState(
        new BinaryBitmap(new GlobalHistogramBinarizer(source)),
      );
    } catch {
      return null;
    }
  }

  return null;
}

function extractResultPixelBox(
  result: Result,
  regionLeft: number,
  regionTop: number,
  regionWidth: number,
  regionHeight: number,
): PixelRect {
  const points = result.getResultPoints();
  if (!points || points.length === 0) {
    return {
      x: regionLeft,
      y: regionTop,
      width: regionWidth,
      height: regionHeight,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of points) {
    if (!pt) continue;
    const px = pt.getX();
    const py = pt.getY();
    if (Number.isFinite(px) && Number.isFinite(py)) {
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return {
      x: regionLeft,
      y: regionTop,
      width: regionWidth,
      height: regionHeight,
    };
  }

  const boxX = clamp(Math.floor(regionLeft + minX), 0, regionLeft + regionWidth - 1);
  const boxRight = clamp(Math.ceil(regionLeft + maxX), boxX + 1, regionLeft + regionWidth);
  const rawSpanY = Math.ceil(maxY - minY);
  const minDisplayH = Math.max(4, Math.round(regionHeight * 0.04));
  const boxHeight = Math.max(rawSpanY, minDisplayH);
  const centerY = regionTop + (minY + maxY) / 2;
  const boxY = clamp(
    Math.round(centerY - boxHeight / 2),
    regionTop,
    regionTop + regionHeight - 1,
  );

  return {
    x: boxX,
    y: boxY,
    width: Math.max(1, boxRight - boxX),
    height: Math.min(boxHeight, regionTop + regionHeight - boxY),
  };
}

function decodeRecursive(
  reader: MultiFormatReader,
  baseSource: LuminanceSource,
  regionLeft: number,
  regionTop: number,
  regionWidth: number,
  regionHeight: number,
  cropWidth: number,
  cropHeight: number,
  depth: number,
  mode: ScanMode,
  collector: RawDecodedBarcode[],
): void {
  if (
    depth > MAX_RECURSION_DEPTH ||
    regionWidth < MIN_RECURSION_WIDTH ||
    regionHeight < MIN_RECURSION_HEIGHT
  ) {
    return;
  }

  const subSource =
    regionLeft === 0 &&
    regionTop === 0 &&
    regionWidth === cropWidth &&
    regionHeight === cropHeight
      ? baseSource
      : baseSource.crop(regionLeft, regionTop, regionWidth, regionHeight);

  const result = tryDecodeSource(reader, subSource, depth === 0);
  if (!result) {
    return;
  }

  const rawText = result.getText();
  if (!rawText) {
    return;
  }

  const symbology = mapZXingFormat(result.getBarcodeFormat());
  const pixelBox = extractResultPixelBox(
    result,
    regionLeft,
    regionTop,
    regionWidth,
    regionHeight,
  );

  collector.push({
    rawText,
    symbology,
    bounds: {
      x: clamp(pixelBox.x / cropWidth, 0, 1),
      y: clamp(pixelBox.y / cropHeight, 0, 1),
      width: clamp(pixelBox.width / cropWidth, 0, 1),
      height: clamp(pixelBox.height / cropHeight, 0, 1),
    },
  });

  if (mode === 'field') {
    return;
  }

  const padX = Math.max(6, Math.round(regionWidth * 0.02));
  const padY = Math.max(10, Math.round(regionHeight * 0.05));

  const splitLeft = clamp(pixelBox.x - padX, regionLeft, regionLeft + regionWidth);
  const splitRight = clamp(
    pixelBox.x + pixelBox.width + padX,
    regionLeft,
    regionLeft + regionWidth,
  );
  const splitTop = clamp(pixelBox.y - padY, regionTop, regionTop + regionHeight);
  const splitBottom = clamp(
    pixelBox.y + pixelBox.height + padY,
    regionTop,
    regionTop + regionHeight,
  );

  // Above
  if (splitTop - regionTop >= MIN_RECURSION_HEIGHT) {
    decodeRecursive(
      reader,
      baseSource,
      regionLeft,
      regionTop,
      regionWidth,
      splitTop - regionTop,
      cropWidth,
      cropHeight,
      depth + 1,
      mode,
      collector,
    );
  }

  // Below
  if (regionTop + regionHeight - splitBottom >= MIN_RECURSION_HEIGHT) {
    decodeRecursive(
      reader,
      baseSource,
      regionLeft,
      splitBottom,
      regionWidth,
      regionTop + regionHeight - splitBottom,
      cropWidth,
      cropHeight,
      depth + 1,
      mode,
      collector,
    );
  }

  // Left
  if (splitLeft - regionLeft >= MIN_RECURSION_WIDTH) {
    decodeRecursive(
      reader,
      baseSource,
      regionLeft,
      regionTop,
      splitLeft - regionLeft,
      regionHeight,
      cropWidth,
      cropHeight,
      depth + 1,
      mode,
      collector,
    );
  }

  // Right
  if (regionLeft + regionWidth - splitRight >= MIN_RECURSION_WIDTH) {
    decodeRecursive(
      reader,
      baseSource,
      splitRight,
      regionTop,
      regionLeft + regionWidth - splitRight,
      regionHeight,
      cropWidth,
      cropHeight,
      depth + 1,
      mode,
      collector,
    );
  }
}

const STANDARD_BAND_SPECS: Array<{ yRatio: number; hRatio: number }> = [
  { yRatio: 0.0, hRatio: 0.22 },
  { yRatio: 0.0975, hRatio: 0.22 },
  { yRatio: 0.195, hRatio: 0.22 },
  { yRatio: 0.2925, hRatio: 0.22 },
  { yRatio: 0.39, hRatio: 0.22 },
  { yRatio: 0.4875, hRatio: 0.22 },
  { yRatio: 0.585, hRatio: 0.22 },
  { yRatio: 0.6825, hRatio: 0.22 },
  { yRatio: 0.78, hRatio: 0.22 },
  { yRatio: 0.0, hRatio: 0.42 },
  { yRatio: 0.29, hRatio: 0.42 },
  { yRatio: 0.58, hRatio: 0.42 },
];

const FINE_BAND_SPECS: Array<{ yRatio: number; hRatio: number }> = [
  ...STANDARD_BAND_SPECS,
  { yRatio: 0.12, hRatio: 0.14 },
  { yRatio: 0.24, hRatio: 0.14 },
  { yRatio: 0.36, hRatio: 0.14 },
  { yRatio: 0.48, hRatio: 0.14 },
  { yRatio: 0.6, hRatio: 0.14 },
  { yRatio: 0.72, hRatio: 0.14 },
];

function decodeHorizontalBands(
  oneDReader: MultiFormatReader,
  baseSource: LuminanceSource,
  cropWidth: number,
  cropHeight: number,
  collector: RawDecodedBarcode[],
  useFineBands = false,
  customBands?: Array<{ yRatio: number; hRatio: number }>,
): void {
  if (cropWidth < MIN_RECURSION_WIDTH || cropHeight < MIN_RECURSION_HEIGHT) {
    return;
  }

  const bandSpecs =
    customBands ?? (useFineBands ? FINE_BAND_SPECS : STANDARD_BAND_SPECS);

  for (const spec of bandSpecs) {
    const bandTop = clamp(Math.floor(spec.yRatio * cropHeight), 0, cropHeight - 1);
    const bandHeight = clamp(
      Math.round(spec.hRatio * cropHeight),
      1,
      cropHeight - bandTop,
    );
    if (bandHeight < MIN_RECURSION_HEIGHT) {
      continue;
    }

    const bandSource = baseSource.crop(0, bandTop, cropWidth, bandHeight);
    const result = tryDecodeSource(oneDReader, bandSource, false);
    if (!result) {
      continue;
    }

    const rawText = result.getText();
    if (!rawText) {
      continue;
    }

    const symbology = mapZXingFormat(result.getBarcodeFormat());
    const pixelBox = extractResultPixelBox(
      result,
      0,
      bandTop,
      cropWidth,
      bandHeight,
    );

    collector.push({
      rawText,
      symbology,
      bounds: {
        x: clamp(pixelBox.x / cropWidth, 0, 1),
        y: clamp(pixelBox.y / cropHeight, 0, 1),
        width: clamp(pixelBox.width / cropWidth, 0, 1),
        height: clamp(pixelBox.height / cropHeight, 0, 1),
      },
    });

    // If the barcode only occupied part of the band width, check left/right siblings
    const padX = Math.max(6, Math.round(cropWidth * 0.02));
    if (pixelBox.x - padX >= MIN_RECURSION_WIDTH) {
      decodeRecursive(
        oneDReader,
        baseSource,
        0,
        bandTop,
        pixelBox.x - padX,
        bandHeight,
        cropWidth,
        cropHeight,
        MAX_RECURSION_DEPTH,
        'multi',
        collector,
      );
    }
    const rightStart = pixelBox.x + pixelBox.width + padX;
    if (cropWidth - rightStart >= MIN_RECURSION_WIDTH) {
      decodeRecursive(
        oneDReader,
        baseSource,
        rightStart,
        bandTop,
        cropWidth - rightStart,
        bandHeight,
        cropWidth,
        cropHeight,
        MAX_RECURSION_DEPTH,
        'multi',
        collector,
      );
    }
  }
}

function countDistinctCodes(results: RawDecodedBarcode[]): number {
  const keys = new Set<string>();
  for (const item of results) {
    keys.add(`${item.rawText}::${item.symbology}`);
  }
  return keys.size;
}

function runLuminancePass(
  fullReader: MultiFormatReader,
  oneDReader: MultiFormatReader,
  source: LuminanceSource,
  width: number,
  height: number,
  mode: ScanMode,
  useFineBands: boolean,
  collector: RawDecodedBarcode[],
): void {
  decodeRecursive(
    fullReader,
    source,
    0,
    0,
    width,
    height,
    width,
    height,
    0,
    mode,
    collector,
  );

  if (mode === 'multi') {
    decodeHorizontalBands(
      oneDReader,
      source,
      width,
      height,
      collector,
      useFineBands,
    );
  }
}

function decodeCenterWindows(
  fullReader: MultiFormatReader,
  bandReader: MultiFormatReader,
  rawLuminance: Uint8ClampedArray,
  width: number,
  height: number,
  mode: ScanMode,
  collector: RawDecodedBarcode[],
): void {
  const centerWindows: BoundingBox[] = [
    { x: 0.22, y: 0.18, width: 0.56, height: 0.64 },
    { x: 0.14, y: 0.08, width: 0.72, height: 0.84 },
    { x: 0.12, y: 0.24, width: 0.76, height: 0.52 },
  ];

  for (let i = 0; i < centerWindows.length; i++) {
    const winRoi = centerWindows[i];
    const winRect = resolveRoiRect(width, height, winRoi);
    if (
      winRect.width < MIN_RECURSION_WIDTH ||
      winRect.height < MIN_RECURSION_HEIGHT
    ) {
      continue;
    }

    const winRaw = cropLuminance(rawLuminance, width, winRect);
    const winNorm = localContrastNormalize(winRaw, winRect.width, winRect.height);
    const winSource = new RGBLuminanceSource(
      winNorm,
      winRect.width,
      winRect.height,
    );

    const winResults: RawDecodedBarcode[] = [];
    runLuminancePass(
      fullReader,
      bandReader,
      winSource,
      winRect.width,
      winRect.height,
      mode,
      true,
      winResults,
    );

    for (const item of winResults) {
      collector.push({
        ...item,
        bounds: mapCropBoundsToFullFrame(item.bounds, winRect, width, height),
      });
    }

    if (mode === 'field' && countDistinctCodes(collector) > 0) {
      return;
    }
    if (mode === 'multi' && countDistinctCodes(collector) >= 4) {
      return;
    }
  }
}

function decodeWithZXing(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: ScanMode,
  fastLive = false,
): RawDecodedBarcode[] {
  const rawLuminance = rgbaToGrayscaleLuminance(rgba, width, height);
  const baseSource = new RGBLuminanceSource(rawLuminance, width, height);
  const { fullReader, fastFullReader, oneDHarderReader, bandReader } =
    getCachedReaders();
  const rawResults: RawDecodedBarcode[] = [];

  // Ultra-fast single-stage path for live camera video frames (< 35ms, never freezes UI)
  if (fastLive) {
    decodeRecursive(
      fastFullReader,
      baseSource,
      0,
      0,
      width,
      height,
      width,
      height,
      0,
      mode,
      rawResults,
    );

    if (mode === 'field') {
      if (rawResults.length === 0) {
        const res = tryDecodeSource(oneDHarderReader, baseSource, true);
        if (res && res.getText()) {
          const pixelBox = extractResultPixelBox(res, 0, 0, width, height);
          rawResults.push({
            rawText: res.getText(),
            symbology: mapZXingFormat(res.getBarcodeFormat()),
            bounds: {
              x: clamp(pixelBox.x / width, 0, 1),
              y: clamp(pixelBox.y / height, 0, 1),
              width: clamp(pixelBox.width / width, 0, 1),
              height: clamp(pixelBox.height / height, 0, 1),
            },
          });
        }
      }
      return rawResults;
    }

    // Live multi-barcode: run lightweight 5-band sweep only
    decodeHorizontalBands(
      bandReader,
      baseSource,
      width,
      height,
      rawResults,
      false,
      LIVE_MULTI_BAND_SPECS,
    );
    return rawResults;
  }

  // Stage 1: Fast path on raw grayscale (Pass A recursive + Pass B horizontal bands)
  runLuminancePass(
    fullReader,
    bandReader,
    baseSource,
    width,
    height,
    mode,
    false,
    rawResults,
  );

  if (mode === 'field' && countDistinctCodes(rawResults) > 0) {
    return rawResults;
  }

  // Stage 2: Local contrast normalization for cardboard / shadowed / low-contrast frames
  let normLuminance: Uint8ClampedArray | null = null;
  const getNormLuminance = (): Uint8ClampedArray => {
    if (!normLuminance) {
      normLuminance = localContrastNormalize(rawLuminance, width, height);
    }
    return normLuminance;
  };

  const countAfterStage1 = countDistinctCodes(rawResults);
  if (countAfterStage1 === 0 || (mode === 'multi' && countAfterStage1 < 2)) {
    const normSource = new RGBLuminanceSource(getNormLuminance(), width, height);
    runLuminancePass(
      fullReader,
      bandReader,
      normSource,
      width,
      height,
      mode,
      true,
      rawResults,
    );

    if (mode === 'field' && countDistinctCodes(rawResults) > 0) {
      return rawResults;
    }
  }

  // Stage 3: Center-X cropped windows with local normalization to isolate label from outer clutter
  const countAfterStage2 = countDistinctCodes(rawResults);
  if (
    countAfterStage2 === 0 ||
    (mode === 'multi' &&
      (countAfterStage2 < 2 ||
        (countAfterStage2 < 4 && (width >= 500 || height >= 500))))
  ) {
    decodeCenterWindows(
      fullReader,
      bandReader,
      rawLuminance,
      width,
      height,
      mode,
      rawResults,
    );

    if (mode === 'field' && countDistinctCodes(rawResults) > 0) {
      return rawResults;
    }
  }

  // Stage 4: Slight rotation fallback (-2°, +2°, then -4°, +4°) for tilted captures
  const minWanted = mode === 'field' ? 1 : 2;
  if (countDistinctCodes(rawResults) < minWanted) {
    const norm = getNormLuminance();
    const angleGroups: number[][] = [
      [-2, 2],
      [-4, 4],
    ];

    for (const angles of angleGroups) {
      for (const angleDeg of angles) {
        const rotated = rotateLuminance(norm, width, height, angleDeg);
        const rotSource = new RGBLuminanceSource(rotated, width, height);
        const rotResults: RawDecodedBarcode[] = [];

        runLuminancePass(
          fullReader,
          oneDHarderReader,
          rotSource,
          width,
          height,
          mode,
          true,
          rotResults,
        );

        for (const item of rotResults) {
          rawResults.push({
            ...item,
            bounds: unrotateBounds(item.bounds, angleDeg),
          });
        }

        if (countDistinctCodes(rawResults) >= minWanted) {
          break;
        }
      }

      if (countDistinctCodes(rawResults) >= minWanted) {
        break;
      }
    }

    // If still 0 barcodes found on a cluttered tilted frame, also try +-2 deg on center crop
    if (countDistinctCodes(rawResults) === 0) {
      const centerRect = resolveRoiRect(width, height, {
        x: 0.14,
        y: 0.08,
        width: 0.72,
        height: 0.84,
      });
      if (
        centerRect.width >= MIN_RECURSION_WIDTH &&
        centerRect.height >= MIN_RECURSION_HEIGHT
      ) {
        const centerNorm = localContrastNormalize(
          cropLuminance(rawLuminance, width, centerRect),
          centerRect.width,
          centerRect.height,
        );
        for (const angleDeg of [-2, 2]) {
          const rotated = rotateLuminance(
            centerNorm,
            centerRect.width,
            centerRect.height,
            angleDeg,
          );
          const rotSource = new RGBLuminanceSource(
            rotated,
            centerRect.width,
            centerRect.height,
          );
          const rotResults: RawDecodedBarcode[] = [];
          runLuminancePass(
            fullReader,
            oneDHarderReader,
            rotSource,
            centerRect.width,
            centerRect.height,
            mode,
            true,
            rotResults,
          );
          for (const item of rotResults) {
            rawResults.push({
              ...item,
              bounds: mapCropBoundsToFullFrame(
                unrotateBounds(item.bounds, angleDeg),
                centerRect,
                width,
                height,
              ),
            });
          }
          if (countDistinctCodes(rawResults) >= minWanted) {
            break;
          }
        }
      }
    }
  }

  // Stage 5: Inverted fallback for light-on-dark barcodes
  if (countDistinctCodes(rawResults) === 0) {
    const invertedBase = baseSource.invert();
    runLuminancePass(
      fullReader,
      oneDHarderReader,
      invertedBase,
      width,
      height,
      mode,
      false,
      rawResults,
    );

    if (countDistinctCodes(rawResults) === 0) {
      const invertedNorm = new RGBLuminanceSource(
        getNormLuminance(),
        width,
        height,
      ).invert();
      runLuminancePass(
        fullReader,
        oneDHarderReader,
        invertedNorm,
        width,
        height,
        mode,
        true,
        rawResults,
      );
    }
  }

  return rawResults;
}

async function detectWithNativeDetector(
  source: unknown,
  sourceWidth: number,
  sourceHeight: number,
): Promise<RawDecodedBarcode[] | null> {
  const DetectorCtor = (
    globalThis as unknown as {
      BarcodeDetector?: NativeBarcodeDetectorConstructor;
    }
  ).BarcodeDetector;

  if (typeof DetectorCtor !== 'function') {
    return null;
  }

  try {
    if (cachedNativeDetectorCtor !== DetectorCtor || !cachedNativeDetector) {
      cachedNativeDetectorCtor = DetectorCtor;
      cachedNativeDetector = new DetectorCtor({ formats: NATIVE_DETECTOR_FORMATS });
    }
    const detected = await cachedNativeDetector.detect(source);
    if (!Array.isArray(detected)) {
      return [];
    }

    const mapped: RawDecodedBarcode[] = [];
    for (const item of detected) {
      const rawText = typeof item.rawValue === 'string' ? item.rawValue : '';
      if (!rawText) continue;

      const symbology = mapNativeFormat(item.format);
      let bounds: BoundingBox | undefined;
      if (item.boundingBox && sourceWidth > 0 && sourceHeight > 0) {
        const bx = clamp(item.boundingBox.x / sourceWidth, 0, 1);
        const by = clamp(item.boundingBox.y / sourceHeight, 0, 1);
        const bw = clamp(item.boundingBox.width / sourceWidth, 0, 1 - bx);
        const bh = clamp(item.boundingBox.height / sourceHeight, 0, 1 - by);
        bounds = { x: bx, y: by, width: bw, height: bh };
      }

      mapped.push({ rawText, symbology, ...(bounds ? { bounds } : {}) });
    }
    return mapped;
  } catch {
    return null;
  }
}

function deduplicateAndSort(
  results: RawDecodedBarcode[],
  mode: ScanMode,
): RawDecodedBarcode[] {
  const seen = new Map<string, RawDecodedBarcode>();
  for (const item of results) {
    const key = `${item.rawText}::${item.symbology}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, item);
    } else if (!existing.bounds && item.bounds) {
      seen.set(key, item);
    }
  }

  const deduped = Array.from(seen.values()).sort((a, b) => {
    const ay = a.bounds?.y ?? 0.5;
    const by = b.bounds?.y ?? 0.5;
    if (ay !== by) return ay - by;
    return (a.bounds?.x ?? 0.5) - (b.bounds?.x ?? 0.5);
  });

  if (mode === 'field' && deduped.length > 1) {
    return [deduped[0]];
  }
  return deduped;
}

export async function decodeImagePixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: DecodeOptions = { mode: 'multi' },
): Promise<RawDecodedBarcode[]> {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return [];
  }

  const mode = options.mode ?? 'multi';
  const roiRect = resolveRoiRect(width, height, options.roi);
  const croppedRgba = cropRgbaBuffer(rgba, width, roiRect);

  const combined: RawDecodedBarcode[] = [];

  if (options.useNativeDetector !== false && typeof ImageData === 'function') {
    const imgData = new ImageData(
      new Uint8ClampedArray(croppedRgba),
      roiRect.width,
      roiRect.height,
    );
    const nativeResults = await detectWithNativeDetector(
      imgData,
      roiRect.width,
      roiRect.height,
    );
    if (nativeResults && nativeResults.length > 0) {
      for (const item of nativeResults) {
        combined.push({
          ...item,
          bounds: mapCropBoundsToFullFrame(item.bounds, roiRect, width, height),
        });
      }

      if (mode === 'field' || combined.length >= 2) {
        return deduplicateAndSort(combined, mode);
      }
    }
  }

  const zxingResults = decodeWithZXing(
    croppedRgba,
    roiRect.width,
    roiRect.height,
    mode,
    Boolean(options.fastLive),
  );
  for (const item of zxingResults) {
    combined.push({
      ...item,
      bounds: mapCropBoundsToFullFrame(item.bounds, roiRect, width, height),
    });
  }

  return deduplicateAndSort(combined, mode);
}

export async function decodeCanvas(
  canvas: HTMLCanvasElement,
  options: DecodeOptions = { mode: 'multi' },
): Promise<RawDecodedBarcode[]> {
  const width = canvas.width;
  const height = canvas.height;
  if (width <= 0 || height <= 0) {
    return [];
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return [];
  }

  const mode = options.mode ?? 'multi';
  const roiRect = resolveRoiRect(width, height, options.roi);

  if (options.useNativeDetector !== false) {
    // If ROI is the full canvas, pass canvas directly; otherwise pass cropped ImageData
    const imageDataForNative =
      roiRect.x === 0 &&
      roiRect.y === 0 &&
      roiRect.width === width &&
      roiRect.height === height
        ? canvas
        : ctx.getImageData(roiRect.x, roiRect.y, roiRect.width, roiRect.height);

    const nativeResults = await detectWithNativeDetector(
      imageDataForNative,
      roiRect.width,
      roiRect.height,
    );
    if (nativeResults && nativeResults.length > 0) {
      const mapped = nativeResults.map((item) => ({
        ...item,
        bounds: mapCropBoundsToFullFrame(item.bounds, roiRect, width, height),
      }));
      if (mode === 'field' || mapped.length >= 2) {
        return deduplicateAndSort(mapped, mode);
      }

      const imageData = ctx.getImageData(
        roiRect.x,
        roiRect.y,
        roiRect.width,
        roiRect.height,
      );
      const zxingResults = decodeWithZXing(
        imageData.data,
        roiRect.width,
        roiRect.height,
        mode,
        Boolean(options.fastLive),
      ).map((item) => ({
        ...item,
        bounds: mapCropBoundsToFullFrame(item.bounds, roiRect, width, height),
      }));
      return deduplicateAndSort([...mapped, ...zxingResults], mode);
    }
  }

  const imageData = ctx.getImageData(
    roiRect.x,
    roiRect.y,
    roiRect.width,
    roiRect.height,
  );
  const zxingResults = decodeWithZXing(
    imageData.data,
    roiRect.width,
    roiRect.height,
    mode,
    Boolean(options.fastLive),
  ).map((item) => ({
    ...item,
    bounds: mapCropBoundsToFullFrame(item.bounds, roiRect, width, height),
  }));

  return deduplicateAndSort(zxingResults, mode);
}

export async function decodeVideoFrame(
  video: HTMLVideoElement,
  options: DecodeOptions = { mode: 'field' },
): Promise<RawDecodedBarcode[]> {
  const videoWidth = video.videoWidth;
  const videoHeight = video.videoHeight;
  if (videoWidth <= 0 || videoHeight <= 0 || video.readyState < 2) {
    return [];
  }

  const mode = options.mode ?? 'field';
  const effectiveRoi =
    options.roi ?? (mode === 'field' ? DEFAULT_FIELD_VIDEO_ROI : undefined);
  const roiRect = resolveRoiRect(videoWidth, videoHeight, effectiveRoi);

  // Downscale live camera frames so decoding takes ~10-35ms instead of freezing mobile CPUs
  const maxLiveWidth = mode === 'field' ? 720 : 800;
  const scale = roiRect.width > maxLiveWidth ? maxLiveWidth / roiRect.width : 1;
  const targetW = Math.max(1, Math.round(roiRect.width * scale));
  const targetH = Math.max(1, Math.round(roiRect.height * scale));

  if (!cachedVideoCanvas) {
    cachedVideoCanvas = document.createElement('canvas');
  }
  const canvas = cachedVideoCanvas;
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return [];
  }

  ctx.drawImage(
    video,
    roiRect.x,
    roiRect.y,
    roiRect.width,
    roiRect.height,
    0,
    0,
    targetW,
    targetH,
  );

  const croppedResults = await decodeCanvas(canvas, {
    mode,
    useNativeDetector: options.useNativeDetector,
    fastLive: options.fastLive ?? true,
  });

  return croppedResults.map((item) => ({
    ...item,
    bounds: mapCropBoundsToFullFrame(
      item.bounds,
      roiRect,
      videoWidth,
      videoHeight,
    ),
  }));
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image for decoding'));
    img.src = src;
  });
}

const MAX_UPLOAD_DIMENSION = 1400;

function computeScaledSize(w: number, h: number): { width: number; height: number } {
  const longest = Math.max(w, h);
  if (longest <= MAX_UPLOAD_DIMENSION) {
    return { width: w, height: h };
  }
  const ratio = MAX_UPLOAD_DIMENSION / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  };
}

export async function decodeImageFile(
  file: Blob,
  options: DecodeOptions = { mode: 'multi' },
): Promise<RawDecodedBarcode[]> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable');
  }

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const scaled = computeScaledSize(bitmap.width, bitmap.height);
      canvas.width = scaled.width;
      canvas.height = scaled.height;
      ctx.drawImage(bitmap, 0, 0, scaled.width, scaled.height);
      return await decodeCanvas(canvas, options);
    } finally {
      bitmap?.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const scaled = computeScaledSize(srcW, srcH);
    canvas.width = scaled.width;
    canvas.height = scaled.height;
    ctx.drawImage(img, 0, 0, scaled.width, scaled.height);
    return await decodeCanvas(canvas, options);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

import bwipjs from 'bwip-js/node';
import { PNG } from 'pngjs';

export interface BarcodeSpec {
  bcid: 'code128' | 'code39' | 'upca' | 'ean13' | 'qrcode';
  text: string;
  scale?: number;
  height?: number;
  includetext?: boolean;
}

export interface RenderedBarcodeImage {
  pngBuffer: Buffer;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface StackedLabelOptions {
  gapY?: number;
  marginX?: number;
  marginY?: number;
  align?: 'left' | 'center';
}

export async function renderSingleBarcodePng(spec: BarcodeSpec): Promise<Buffer> {
  return bwipjs.toBuffer({
    bcid: spec.bcid,
    text: spec.text,
    scale: spec.scale ?? 3,
    height: spec.height ?? 14,
    includetext: spec.includetext ?? true,
    textxalign: 'center',
    backgroundcolor: 'ffffff',
    paddingwidth: 12,
    paddingheight: 6,
  });
}

export function decodePngToRgba(pngBuffer: Buffer): {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
} {
  const png = PNG.sync.read(pngBuffer);
  const rgba = new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength);
  return {
    rgba: new Uint8ClampedArray(rgba),
    width: png.width,
    height: png.height,
  };
}

export async function generateStackedBarcodeLabel(
  specs: BarcodeSpec[],
  options: StackedLabelOptions = {},
): Promise<RenderedBarcodeImage> {
  const gapY = options.gapY ?? 22;
  const marginX = options.marginX ?? 28;
  const marginY = options.marginY ?? 24;
  const align = options.align ?? 'left';

  const decodedParts = await Promise.all(
    specs.map(async (spec) => {
      const buf = await renderSingleBarcodePng(spec);
      return PNG.sync.read(buf);
    }),
  );

  const maxPartWidth = decodedParts.reduce((max, part) => Math.max(max, part.width), 0);
  const totalPartsHeight = decodedParts.reduce((sum, part) => sum + part.height, 0);
  const width = maxPartWidth + marginX * 2;
  const height =
    totalPartsHeight + marginY * 2 + Math.max(0, decodedParts.length - 1) * gapY;

  const canvas = new PNG({ width, height });
  // Fill pure white background (RGBA: 255, 255, 255, 255)
  canvas.data.fill(255);

  let currentY = marginY;
  for (const part of decodedParts) {
    const offsetX =
      align === 'center' ? Math.floor((width - part.width) / 2) : marginX;
    PNG.bitblt(part, canvas, 0, 0, part.width, part.height, offsetX, currentY);
    currentY += part.height + gapY;
  }

  const pngBuffer = PNG.sync.write(canvas);
  const rgba = new Uint8ClampedArray(canvas.data);

  return {
    pngBuffer,
    rgba,
    width,
    height,
  };
}

/**
 * Reference Label 1:
 * Stacked Code 128 (S/N Q3CE-C2GD-FJKB), Code 128 (P/N A90-84400),
 * Code 128 (M/N MT11-HW), and UPC-A (810979018193).
 */
export async function generateReferenceLabel1(
  options?: StackedLabelOptions,
): Promise<RenderedBarcodeImage> {
  return generateStackedBarcodeLabel(
    [
      { bcid: 'code128', text: 'Q3CE-C2GD-FJKB', scale: 3, height: 12 },
      { bcid: 'code128', text: 'A90-84400', scale: 3, height: 12 },
      { bcid: 'code128', text: 'MT11-HW', scale: 3, height: 12 },
      { bcid: 'upca', text: '810979018193', scale: 3, height: 14 },
    ],
    options,
  );
}

/**
 * Reference Label 2:
 * Stacked Code 128 (Serial No(MSN): WBCG01LC75TC) above Code 128 (MAC(ESN): 906D627532F9).
 */
export async function generateReferenceLabel2(
  options?: StackedLabelOptions,
): Promise<RenderedBarcodeImage> {
  return generateStackedBarcodeLabel(
    [
      { bcid: 'code128', text: 'WBCG01LC75TC', scale: 3, height: 14 },
      { bcid: 'code128', text: '906D627532F9', scale: 3, height: 14 },
    ],
    options,
  );
}

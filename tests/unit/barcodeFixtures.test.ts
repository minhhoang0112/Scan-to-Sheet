import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodePngToRgba,
  generateReferenceLabel1,
  generateReferenceLabel2,
} from '../fixtures/barcodeFixtures';

describe('Barcode Test Fixtures (bwip-js + pngjs)', () => {
  it('generates Reference Label 1 PNG + RGBA buffer and persists static E2E PNG', async () => {
    const label1 = await generateReferenceLabel1();
    expect(label1.width).toBeGreaterThan(200);
    expect(label1.height).toBeGreaterThan(150);
    expect(label1.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(label1.rgba.length).toBe(label1.width * label1.height * 4);

    const decoded = decodePngToRgba(label1.pngBuffer);
    expect(decoded.width).toBe(label1.width);
    expect(decoded.height).toBe(label1.height);

    const outPath = path.resolve(__dirname, '../fixtures/reference-label-1.png');
    fs.writeFileSync(outPath, label1.pngBuffer);
    expect(fs.existsSync(outPath)).toBe(true);
  });

  it('generates Reference Label 2 PNG + RGBA buffer and persists static E2E PNG', async () => {
    const label2 = await generateReferenceLabel2();
    expect(label2.width).toBeGreaterThan(200);
    expect(label2.height).toBeGreaterThan(100);
    expect(label2.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(label2.rgba.length).toBe(label2.width * label2.height * 4);

    const decoded = decodePngToRgba(label2.pngBuffer);
    expect(decoded.width).toBe(label2.width);
    expect(decoded.height).toBe(label2.height);

    const outPath = path.resolve(__dirname, '../fixtures/reference-label-2.png');
    fs.writeFileSync(outPath, label2.pngBuffer);
    expect(fs.existsSync(outPath)).toBe(true);
  });
});

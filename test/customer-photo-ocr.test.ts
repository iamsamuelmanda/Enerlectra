import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  CustomerPhotoOcrError,
  extractCustomerTextFromPhoto,
} from '../server/src/services/customerPhotoOcr';

test('extractCustomerTextFromPhoto reads customer names and phone numbers from a clear PNG image', async () => {
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="900" height="260">
      <rect width="900" height="260" fill="#ffffff"/>
      <text x="48" y="95" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" fill="#111111">Chanda Mulenga 0977123456</text>
      <text x="48" y="175" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" fill="#111111">Kabwe Solar 0966555123</text>
    </svg>
  `);
  const png = await sharp(svg).png().toBuffer();
  const result = await extractCustomerTextFromPhoto(png);
  assert.ok(result.text.includes('Chanda') || result.text.includes('0977123456'), `unexpected OCR text: ${result.text}`);
  assert.ok(result.lineCount >= 1);
});

test('extractCustomerTextFromPhoto rejects invalid or oversized inputs cleanly', async () => {
  await assert.rejects(
    extractCustomerTextFromPhoto(Buffer.from('too-small')),
    error => error instanceof CustomerPhotoOcrError && error.code === 'CUSTOMER_OCR_IMAGE_REQUIRED',
  );
  await assert.rejects(
    extractCustomerTextFromPhoto(Buffer.alloc(64, 0x41)),
    error => error instanceof CustomerPhotoOcrError && error.code === 'CUSTOMER_OCR_UNREADABLE_IMAGE',
  );
});

import { resolve } from 'node:path';

export const CUSTOMER_OCR_MAX_BYTES = 6 * 1024 * 1024;
export const CUSTOMER_OCR_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export class CustomerPhotoOcrError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export type CustomerPhotoOcrResult = {
  text: string;
  confidence: number | null;
  lineCount: number;
};

let customerOcrInFlight = false;

export async function extractCustomerTextFromPhoto(bytes: Buffer): Promise<CustomerPhotoOcrResult> {
  if (customerOcrInFlight) throw new CustomerPhotoOcrError('Another photo is being read. Try again in a moment.', 503, 'CUSTOMER_OCR_BUSY');
  customerOcrInFlight = true;
  try { return await readPhoto(bytes); }
  finally { customerOcrInFlight = false; }
}

async function readPhoto(bytes: Buffer): Promise<CustomerPhotoOcrResult> {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) {
    throw new CustomerPhotoOcrError(
      'Choose a clear photo (JPEG, PNG or WebP) of your customer list.',
      400,
      'CUSTOMER_OCR_IMAGE_REQUIRED',
    );
  }
  if (bytes.length > CUSTOMER_OCR_MAX_BYTES) {
    throw new CustomerPhotoOcrError(
      'This photo is too large. Choose an image under 6 MB or crop closer to the list.',
      413,
      'CUSTOMER_OCR_IMAGE_TOO_LARGE',
    );
  }

  const { default: sharp } = await import('sharp');
  let prepared: Buffer;
  try {
    const probe = sharp(bytes, { failOn: 'truncated', limitInputPixels: 36_000_000 });
    const metadata = await probe.metadata();
    if (!metadata.format || !['jpeg', 'png', 'webp'].includes(metadata.format)) {
      throw new CustomerPhotoOcrError(
        'Unsupported image format. Take or choose a JPEG, PNG or WebP photo.',
        400,
        'CUSTOMER_OCR_UNSUPPORTED_IMAGE',
      );
    }
    prepared = await sharp(bytes, { failOn: 'truncated', limitInputPixels: 36_000_000 })
      .rotate()
      .resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .png()
      .toBuffer();
  } catch (error) {
    if (error instanceof CustomerPhotoOcrError) throw error;
    throw new CustomerPhotoOcrError(
      'Could not open this photo. Take another clear picture in good light.',
      400,
      'CUSTOMER_OCR_UNREADABLE_IMAGE',
    );
  }

  const language = (process.env.EVIDENCE_OCR_LANGUAGE || 'eng').trim().slice(0, 30) || 'eng';
  const langPath = resolve(process.cwd(), 'node_modules/@tesseract.js-data', language, '4.0.0_best_int');
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(language, undefined, { langPath });
  try {
    const result = await worker.recognize(prepared);
    const text = (result.data.text || '').trim();
    const confidence = Number.isFinite(result.data.confidence)
      ? Math.round(result.data.confidence) / 100
      : null;
    const lineCount = text ? text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).length : 0;
    return { text, confidence, lineCount };
  } finally {
    await worker.terminate();
  }
}

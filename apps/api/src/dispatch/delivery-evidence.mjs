import { createHash } from 'node:crypto';
import { DispatchError } from './rules.mjs';

export const evidenceKinds = ['photo', 'signed-slip'];
export const maxEvidenceBytes = 3 * 1024 * 1024;
export const evidenceExtensions = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
const pdf = Buffer.from('%PDF-');

export function checkEvidenceSize(size) {
  if (size > maxEvidenceBytes) {
    throw new DispatchError(413, 'DELIVERY_FILE_TOO_LARGE', 'Each delivery file must be 3 MB or smaller.');
  }
  if (size === 0) throw new DispatchError(422, 'EMPTY_DELIVERY_FILE', 'Choose a file with content.');
}

// Verify the file signature without trusting the name or browser-supplied MIME type.
export function validateEvidence(files = {}) {
  const evidence = [];
  for (const kind of evidenceKinds) {
    const bytes = files[kind];
    if (bytes === undefined) continue;
    checkEvidenceSize(bytes.length);
    const mediaType = bytes.subarray(0, png.length).equals(png) ? 'image/png'
      : bytes.subarray(0, jpeg.length).equals(jpeg) ? 'image/jpeg'
        : kind === 'signed-slip' && bytes.subarray(0, pdf.length).equals(pdf) ? 'application/pdf' : null;
    if (!mediaType) {
      const message = kind === 'photo' ? 'Choose a JPEG or PNG delivery photo.'
        : 'Choose a PDF, JPEG or PNG signed delivery slip.';
      throw new DispatchError(422, 'INVALID_DELIVERY_FILE', message);
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    evidence.push({ kind, mediaType, bytes, digest });
  }
  return evidence;
}

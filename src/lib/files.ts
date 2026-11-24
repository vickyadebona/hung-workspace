import crypto from 'node:crypto';
import type { PageStore } from './storage.ts';
import { HttpError } from './access.ts';

/** Images people can put in pages. SVG is left out on purpose: it can carry scripts. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // stays under the host's request size limit

/** The real type of an image from its first bytes (a browser's or caller's claim is not trusted). */
export function sniffImage(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Save an image for someone and return the address to use in a page, e.g. ![](/api/files/<id>). */
export async function saveImage(store: PageStore, owner: string, data: Buffer): Promise<{ id: string; url: string; mime: string }> {
  if (data.length === 0) throw new HttpError(400, 'The image is empty');
  if (data.length > MAX_IMAGE_BYTES) throw new HttpError(413, `Images can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  const mime = sniffImage(data);
  if (!mime) throw new HttpError(415, 'Only PNG, JPEG, GIF and WebP images can be uploaded');
  const id = crypto.randomBytes(16).toString('hex');
  await store.saveFile({ id, mime, owner, data });
  return { id, url: `/api/files/${id}`, mime };
}

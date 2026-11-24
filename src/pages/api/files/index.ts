import type { APIRoute } from 'astro';
import { saveImage, MAX_IMAGE_BYTES } from '../../../lib/files';
import { getStore } from '../../../lib/store';
import { fail, json } from '../../../lib/http';

/** Upload one image: send the file's bytes as the request body. Returns { url } to put in a page. */
export const POST: APIRoute = async ({ locals, request }) => {
  try {
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_IMAGE_BYTES) return json({ error: 'Images can be up to 4 MB' }, 413);
    const { url } = await saveImage(getStore(), locals.user.email, Buffer.from(await request.arrayBuffer()));
    return json({ url }, 201);
  } catch (e) {
    return fail(e);
  }
};

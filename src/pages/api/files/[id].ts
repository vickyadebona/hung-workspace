import type { APIRoute } from 'astro';
import { getStore } from '../../../lib/store';

/** Show an uploaded image. Needs a sign-in (the middleware), and the address itself is unguessable. */
export const GET: APIRoute = async ({ params }) => {
  const file = await getStore().getFile(params.id ?? '');
  if (!file) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: {
      'content-type': file.mime,
      'content-length': String(file.data.length),
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
};

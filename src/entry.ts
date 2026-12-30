// Vercel Function entry (Node signature, bundled to api/mcp.js as CommonJS).
// All behaviour lives in src/hosted.ts so the Netlify entry shares it.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORS, handleFetch, preflight } from './hosted.ts';

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  if (chunks.length) return Buffer.concat(chunks);
  // Vercel's Node runtime may pre-parse a JSON body onto req.body
  const body = (req as unknown as { body?: unknown }).body;
  if (body === undefined || body === null) return undefined;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body);
  return Buffer.from(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  try {
    if (method === 'OPTIONS') {
      const p = preflight();
      res.statusCode = p.status;
      for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
      res.end();
      return;
    }
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? 'dea-mcp-hosted.netlify.app');
    const proto = String(req.headers['x-forwarded-proto'] ?? 'https');
    const incoming = new URL(req.url ?? '/', `${proto}://${host}`);

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) headers.append(k, String(item));
      else headers.set(k, String(v));
    }
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    const request = new Request(incoming.toString(), { method, headers, body: body ? new Uint8Array(body) : undefined });
    const response = await handleFetch(request);

    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
      if (key === 'content-encoding' || key === 'content-length' || key === 'transfer-encoding' || key === 'connection' || key === 'keep-alive') return;
      res.setHeader(key, value);
    });
    const out = Buffer.from(await response.arrayBuffer());
    res.setHeader('content-length', String(out.length));
    res.end(out);
  } catch (err) {
    console.error('dea-mcp-hosted error:', err);
    if (!res.headersSent) {
      const payload = Buffer.from(`${JSON.stringify({ error: 'internal_error', message: (err as Error)?.message ?? String(err) })}\n`);
      res.statusCode = 500;
      for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('content-length', String(payload.length));
      res.end(payload);
    } else res.end();
  }
}

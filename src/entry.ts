// Vercel Function entry for the hosted DEA MCP endpoint.
// scripts/build.mjs bundles this file together with dea-src/packages/mcp/src/serverless.ts
// into api/mcp.js (one self-contained CommonJS file, no node_modules needed at runtime).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHostedHandler } from '../../dea-src/packages/mcp/src/serverless.ts';

const VERSION = '0.2.0';
const TOOLS = 26;
const BUILD = process.env.DEA_BUILD ?? 'dev';

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'access-control-expose-headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
  'access-control-max-age': '86400',
};

let handle: ((request: Request) => Promise<Response>) | undefined;
const hosted = () => (handle ??= createHostedHandler());

function sendJson(res: ServerResponse, status: number, body: unknown, head = false): void {
  const buf = Buffer.from(`${JSON.stringify(body)}\n`);
  res.statusCode = status;
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', String(buf.length));
  res.setHeader('cache-control', 'no-store');
  res.end(head ? undefined : buf);
}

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
      res.statusCode = 204;
      for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
      res.end();
      return;
    }

    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? 'dea-mcp-hosted.vercel.app');
    const proto = String(req.headers['x-forwarded-proto'] ?? 'https');
    const incoming = new URL(req.url ?? '/', `${proto}://${host}`);

    // Public card: a GET without a bearer token (and anything at /health or /) needs no auth.
    if (method === 'GET' || method === 'HEAD') {
      const path = incoming.pathname;
      if (path === '/' || path.endsWith('/health') || !req.headers.authorization) {
        sendJson(
          res,
          200,
          {
            ok: true,
            name: 'dea',
            version: VERSION,
            transport: 'streamable-http',
            hosted: true,
            auth: 'bearer',
            tools: TOOLS,
            build: BUILD,
            endpoint: '/mcp',
            usage: 'POST /mcp (Streamable HTTP) with "Authorization: Bearer <token>"',
            note: 'Offline tools run here; browser tools need a Chromium host — run DEA locally for those.',
          },
          method === 'HEAD',
        );
        return;
      }
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) headers.append(k, String(item));
      else headers.set(k, String(v));
    }

    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    // Normalise the path: a rewrite to /api/mcp still reaches the MCP endpoint as /mcp.
    const target = new URL(incoming.toString());
    target.pathname = '/mcp';
    target.search = '';
    const request = new Request(target.toString(), { method, headers, body: body ? new Uint8Array(body) : undefined });
    const response = await hosted()(request);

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
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: (err as Error)?.message ?? String(err) });
    else res.end();
  }
}

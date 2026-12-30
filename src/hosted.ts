// Shared fetch-style handler for the hosted DEA MCP endpoint (used by both the Vercel
// Node entry and the Netlify Functions v2 entry). Wraps dea's createHostedHandler() with:
//  - public GET card / health at any path (and GET without a bearer token)
//  - bearer auth checked here against sha256(DEA_HTTP_TOKEN) baked into the bundle at build
//    time (or the runtime DEA_HTTP_TOKEN env when present, e.g. local smoke test)
//  - path normalisation so a rewrite to /api/mcp or /.netlify/functions/mcp still reaches
//    the MCP endpoint as /mcp
import { createHash, timingSafeEqual } from 'node:crypto';
import { createHostedHandler } from '../dea-src/packages/mcp/src/serverless.ts';

export const VERSION = '0.2.0';
export const TOOLS = 26;
export const BUILD = process.env.DEA_BUILD ?? 'dev';

// Serverless filesystems are read-only except /tmp; DEA writes runs under DEA_HOME.
if (!process.env.DEA_HOME) process.env.DEA_HOME = '/tmp/dea';

export const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'access-control-expose-headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
  'access-control-max-age': '86400',
};

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');
const RUNTIME_TOKEN = process.env.DEA_HTTP_TOKEN?.trim() ?? '';
const EXPECTED = RUNTIME_TOKEN ? sha256Hex(RUNTIME_TOKEN) : (process.env.DEA_TOKEN_SHA256 ?? '').trim().toLowerCase();

let inner: ((request: Request) => Promise<Response>) | undefined;
const hosted = () => (inner ??= createHostedHandler({ requireAuth: false }));

function corsHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...CORS, ...extra };
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: corsHeaders({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }),
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export function healthBody(): Record<string, unknown> {
  return {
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
  };
}

function bearerOk(header: string | null): boolean {
  if (!EXPECTED) return false;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  if (!m) return false;
  const got = Buffer.from(sha256Hex(m[1] as string), 'hex');
  const want = Buffer.from(EXPECTED, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function handleFetch(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return preflight();

  const url = new URL(request.url);
  if (method === 'GET' || method === 'HEAD') {
    // Public card: /health, /, or any GET without a bearer token.
    if (url.pathname === '/' || url.pathname.endsWith('/health') || !request.headers.get('authorization')) {
      const body = `${JSON.stringify(healthBody())}\n`;
      return new Response(method === 'HEAD' ? null : body, {
        status: 200,
        headers: corsHeaders({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }),
      });
    }
  }

  if (!EXPECTED || !bearerOk(request.headers.get('authorization'))) {
    return jsonResponse(401, { error: 'unauthorized', message: 'DEA needs "Authorization: Bearer <token>".' });
  }

  const body = method === 'GET' || method === 'HEAD' ? undefined : Buffer.from(await request.arrayBuffer());
  const target = new URL(url.toString());
  target.pathname = '/mcp';
  target.search = '';
  const forwarded = new Request(target.toString(), {
    method,
    headers: request.headers,
    body: body && body.length ? new Uint8Array(body) : undefined,
  });
  const response = await hosted()(forwarded);
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS)) if (!headers.has(k)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// Smoke test: runs the built api/mcp.js behind a local Node HTTP server and speaks MCP
// over Streamable HTTP (initialize -> notifications/initialized -> tools/list -> a tool call)
// plus the public health card and bearer auth. Updates build-info.json with the result.
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.env.DEA_HTTP_TOKEN = process.env.DEA_HTTP_TOKEN || 'smoke_test_token';
process.env.DEA_HOME = mkdtempSync(join(tmpdir(), 'dea-hosted-smoke-'));
const require = createRequire(import.meta.url);
const handler = require(resolve(root, 'api/mcp.js'));
if (typeof handler !== 'function') throw new Error('api/mcp.js did not export a handler function');

const server = createServer((req, res) => {
  handler(req, res).catch((err) => {
    res.statusCode = 500;
    res.end(String(err));
  });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
const token = process.env.DEA_HTTP_TOKEN;

function rpcMessages(text) {
  const out = [];
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const j = JSON.parse(trimmed);
      out.push(...(Array.isArray(j) ? j : [j]));
    } catch {}
  }
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n');
    if (!data) continue;
    try {
      const j = JSON.parse(data);
      out.push(...(Array.isArray(j) ? j : [j]));
    } catch {}
  }
  return out;
}

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
};

try {
  const healthRes = await fetch(`${base}/health`);
  const health = await healthRes.json();
  check('GET /health 200', healthRes.status === 200);
  check(
    'health card',
    health.ok === true && health.name === 'dea' && health.tools === 26 && health.auth === 'bearer' && String(health.build).startsWith('dea@'),
    JSON.stringify(health),
  );

  const initBody = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } },
  };
  const unauth = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(initBody),
  });
  check('POST /mcp without token is 401', unauth.status === 401);

  const authHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  const init = await fetch(`${base}/mcp`, { method: 'POST', headers: authHeaders, body: JSON.stringify(initBody) });
  const initText = await init.text();
  const sessionId = init.headers.get('mcp-session-id') ?? '';
  const initResult = rpcMessages(initText).find((m) => m.id === 1)?.result;
  check('initialize 200', init.status === 200, initText.slice(0, 160).replace(/\s+/g, ' '));
  check(
    'initialize result names dea',
    !!initResult && initResult.serverInfo?.name === 'dea',
    initResult?.serverInfo ? JSON.stringify(initResult.serverInfo) : initText.slice(0, 240),
  );
  check('initialize instructions present', typeof initResult?.instructions === 'string' && initResult.instructions.includes('DEA decodes websites'));

  const rpcHeaders = {
    ...authHeaders,
    ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' } : {}),
  };
  await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });

  const listRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const listText = await listRes.text();
  const listResult = rpcMessages(listText).find((m) => m.id === 2)?.result;
  const tools = listResult?.tools ?? [];
  const names = tools.map((t) => t.name);
  check('tools/list 200', listRes.status === 200, listText.slice(0, 160).replace(/\s+/g, ' '));
  check('26 tools, decode first', tools.length === 26 && names[0] === 'decode', `${tools.length} tools: ${names.join(', ')}`);

  // an offline tool call that proves tools execute in the hosted bundle
  const callRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_runs', arguments: {} } }),
  });
  const callText = await callRes.text();
  const callMsg = rpcMessages(callText).find((m) => m.id === 3);
  const callResult = callMsg?.result;
  const callOut = (callResult?.content ?? []).map((c) => c.text).join('\n');
  check('tools/call list_runs', callRes.status === 200 && !!callMsg?.result && callResult?.isError !== true, callOut.slice(0, 200).replace(/\s+/g, ' '));

  // the Netlify Functions v2 bundle (ESM, Web Request/Response signature)
  const { pathToFileURL } = await import('node:url');
  const netlifyMod = await import(pathToFileURL(resolve(root, 'netlify/functions/mcp.mjs')).href);
  const netlify = netlifyMod.default;
  if (typeof netlify !== 'function') throw new Error('netlify/functions/mcp.mjs did not export a default function');
  const nh = await netlify(new Request('http://localhost/health'));
  const nhJson = await nh.json();
  check('netlify: GET /health 200', nh.status === 200 && nhJson.ok === true && nhJson.tools === 26, JSON.stringify(nhJson));
  const nUnauth = await netlify(new Request('http://localhost/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(initBody) }));
  check('netlify: POST /mcp without token is 401', nUnauth.status === 401);
  const nInit = await netlify(new Request('http://localhost/mcp', { method: 'POST', headers: authHeaders, body: JSON.stringify(initBody) }));
  const nInitText = await nInit.text();
  const nInitResult = rpcMessages(nInitText).find((m) => m.id === 1)?.result;
  check('netlify: initialize 200 names dea', nInit.status === 200 && nInitResult?.serverInfo?.name === 'dea', nInitText.slice(0, 160).replace(/\s+/g, ' '));

  const failed = results.filter((r) => !r.ok);
  if (existsSync(resolve(root, 'build-info.json'))) {
    const info = JSON.parse(readFileSync(resolve(root, 'build-info.json'), 'utf8'));
    info.tools = tools.length;
    info.smoke = failed.length ? 'failed' : 'passed';
    info.smokeAt = new Date().toISOString();
    writeFileSync(resolve(root, 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
  }
  if (failed.length) {
    console.error(`smoke failed: ${failed.length} check(s) of ${results.length}`);
    process.exitCode = 1;
  } else {
    console.log(`smoke passed: ${results.length} checks, ${tools.length} tools`);
  }
} finally {
  server.close();
}

// Verifies the DEPLOYED public endpoint from a GitHub Actions runner (plain public internet,
// no Vercel auth): health card, bearer enforcement, MCP initialize, tools/list (26 tools),
// and one offline tool call. Retries the health card for a few minutes while a deployment rolls out.
// Env: DEA_URL (default https://dea-mcp-hosted.vercel.app), DEA_HTTP_TOKEN, EXPECT_BUILD (optional).
const URL_BASE = (process.env.DEA_URL || 'https://dea-mcp-hosted.vercel.app').replace(/\/+$/, '');
const token = process.env.DEA_HTTP_TOKEN || '';
const expectBuild = process.env.EXPECT_BUILD || '';
if (!token) {
  console.error('DEA_HTTP_TOKEN is empty (repo secret missing)');
  process.exit(1);
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
};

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

async function fetchHealth() {
  try {
    const res = await fetch(`${URL_BASE}/health`, { headers: { accept: 'application/json' }, cache: 'no-store' });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, contentType: res.headers.get('content-type') || '' };
  } catch (err) {
    return { status: 0, json: null, text: String(err?.message || err), contentType: '' };
  }
}

let health = null;
const deadline = Date.now() + 8 * 60 * 1000;
let last = '';
for (;;) {
  health = await fetchHealth();
  const okCard = health.status === 200 && health.json?.ok === true && health.json?.name === 'dea';
  const buildOk = !expectBuild || (okCard && health.json?.build === expectBuild);
  const snapshot = `${health.status} ${health.contentType} ${health.text.slice(0, 120).replace(/\s+/g, ' ')}`;
  if (snapshot !== last) {
    console.log(`health: ${snapshot}`);
    last = snapshot;
  }
  if (okCard && buildOk) break;
  if (Date.now() > deadline) break;
  await sleep(10_000);
}

const healthOk = health?.status === 200 && health?.json?.ok === true && health?.json?.name === 'dea';
check('GET /health 200 public JSON card', healthOk, health?.text?.slice(0, 200).replace(/\s+/g, ' '));
if (healthOk) {
  check(
    'health: tools 26, auth bearer',
    health.json.tools === 26 && health.json.auth === 'bearer' && health.json.hosted === true,
    JSON.stringify({ tools: health.json.tools, auth: health.json.auth, build: health.json.build, version: health.json.version }),
  );
  if (expectBuild) check('health: deployed build matches', health.json.build === expectBuild, `${health.json.build} vs ${expectBuild}`);
}

if (healthOk) {
  const initBody = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify-public', version: '1' } },
  };
  const unauth = await fetch(`${URL_BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(initBody),
  });
  check('POST /mcp without token is 401', unauth.status === 401, `status ${unauth.status}`);

  const preflight = await fetch(`${URL_BASE}/mcp`, {
    method: 'OPTIONS',
    headers: { origin: 'https://example.com', 'access-control-request-method': 'POST' },
  });
  check(
    'OPTIONS preflight 204 with CORS',
    (preflight.status === 204 || preflight.status === 200) && preflight.headers.get('access-control-allow-origin') === '*',
    `status ${preflight.status} acao=${preflight.headers.get('access-control-allow-origin')}`,
  );

  const authHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  const init = await fetch(`${URL_BASE}/mcp`, { method: 'POST', headers: authHeaders, body: JSON.stringify(initBody) });
  const initText = await init.text();
  const sessionId = init.headers.get('mcp-session-id') ?? '';
  const initResult = rpcMessages(initText).find((m) => m.id === 1)?.result;
  check('POST /mcp initialize 200', init.status === 200, initText.slice(0, 160).replace(/\s+/g, ' '));
  check(
    'initialize: serverInfo dea + instructions',
    initResult?.serverInfo?.name === 'dea' && typeof initResult?.instructions === 'string' && initResult.instructions.includes('DEA decodes websites'),
    JSON.stringify(initResult?.serverInfo ?? null),
  );

  const rpcHeaders = {
    ...authHeaders,
    ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' } : {}),
  };
  const note = await fetch(`${URL_BASE}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  check('notifications/initialized accepted', note.status === 202 || note.status === 200 || note.status === 204, `status ${note.status}`);

  const listRes = await fetch(`${URL_BASE}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const listText = await listRes.text();
  const listResult = rpcMessages(listText).find((m) => m.id === 2)?.result;
  const tools = listResult?.tools ?? [];
  const names = tools.map((t) => t.name);
  check('tools/list 200', listRes.status === 200, listText.slice(0, 160).replace(/\s+/g, ' '));
  check('tools/list: 26 tools incl decode', tools.length === 26 && names.includes('decode'), `${tools.length} tools`);

  const callRes = await fetch(`${URL_BASE}/mcp`, {
    method: 'POST',
    headers: rpcHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_runs', arguments: {} } }),
  });
  const callText = await callRes.text();
  const callMsg = rpcMessages(callText).find((m) => m.id === 3);
  const callResult = callMsg?.result;
  const callOut = (callResult?.content ?? []).map((c) => c.text).join('\n');
  check('tools/call list_runs works', callRes.status === 200 && !!callMsg?.result && callResult?.isError !== true, callOut.slice(0, 160).replace(/\s+/g, ' '));
}

const failed = results.filter((r) => !r.ok);
const summary = [
  `# DEA hosted MCP verification`,
  `URL: ${URL_BASE}`,
  `Result: ${failed.length ? `FAILED (${failed.length})` : `PASSED (${results.length}/${results.length})`}`,
  ...results.map((r) => `- ${r.ok ? 'PASS' : 'FAIL'} ${r.name}`),
].join('\n');
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}
if (failed.length) process.exit(1);

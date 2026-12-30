// Builds the hosted DEA MCP bundles from the dea checkout in dea-src/:
//   api/mcp.js               — Vercel Function (Node req/res handler, CommonJS)
//   netlify/functions/mcp.mjs — Netlify Functions v2 (Web Request/Response, ESM)
// Run by .github/workflows/build.yml after `pnpm install` in dea-src.
// Auth: the sha256 of DEA_HTTP_TOKEN (repo secret / Vercel env) is baked in — the bundle is
// public, the token is not. Browser tools are stubbed (no Chromium in a serverless function).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dea = resolve(root, 'dea-src');
const serverless = resolve(dea, 'packages/mcp/src/serverless.ts');
if (!existsSync(serverless)) {
  console.error('dea-src/packages/mcp/src/serverless.ts not found — .github/workflows/build.yml checks out Jehad123-lab/dea into dea-src/');
  process.exit(1);
}

let deaSha = 'unknown';
try {
  deaSha = execFileSync('git', ['-C', dea, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {}
const buildLabel = `dea@${deaSha.slice(0, 12)}`;
const token = (process.env.DEA_HTTP_TOKEN ?? '').trim();
const tokenSha256 = token ? createHash('sha256').update(token).digest('hex') : '';

// No Chromium in a serverless function: replace Playwright with a stub that explains itself.
const PLAYWRIGHT_STUB = `
const unavailable = (what) => async () => {
  throw new Error('DEA browser tool needs Chromium (' + what + '); the hosted serverless endpoint has no browser. Run DEA locally for browser tools: npx -y github:Jehad123-lab/dea mcp serve --http');
};
const chromium = {
  launch: unavailable('chromium.launch'),
  launchPersistentContext: unavailable('chromium.launchPersistentContext'),
  connect: unavailable('chromium.connect'),
  connectOverCDP: unavailable('chromium.connectOverCDP'),
  executablePath: () => '',
};
export const firefox = { launch: unavailable('firefox.launch') };
export const webkit = { launch: unavailable('webkit.launch') };
export { chromium };
export default { chromium, firefox, webkit };
`;

// lightningcss is optional (CSS re-emit in codegen): an empty module makes DEA keep sheets as captured.
const LIGHTNING_STUB = 'export default {};\n';

const stubs = {
  name: 'dea-hosted-stubs',
  setup(b) {
    b.onResolve({ filter: /^playwright(-core)?(\/.*)?$/ }, (args) => ({ path: args.path, namespace: 'pw-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'pw-stub' }, () => ({ contents: PLAYWRIGHT_STUB, loader: 'js' }));
    b.onResolve({ filter: /^lightningcss$/ }, (args) => ({ path: args.path, namespace: 'lc-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'lc-stub' }, () => ({ contents: LIGHTNING_STUB, loader: 'js' }));
  },
};

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [stubs],
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.DEA_BUILD': JSON.stringify(buildLabel),
    'process.env.DEA_TOKEN_SHA256': JSON.stringify(tokenSha256),
  },
};

const targets = [
  {
    name: 'api/mcp.js',
    entry: resolve(root, 'src/entry.ts'),
    outfile: resolve(root, 'api/mcp.js'),
    format: 'cjs',
    define: { 'import.meta.url': '__deaModuleUrl' },
    banner:
      "/* DEA MCP hosted bundle — built from Jehad123-lab/dea by .github/workflows/build.yml. Do not edit by hand. */\nconst __deaModuleUrl = (() => { try { return require('node:url').pathToFileURL(__filename).href; } catch { return 'file:///var/task/api/mcp.js'; } })();",
    footer: '\nmodule.exports = module.exports.default || module.exports;\n',
  },
  {
    name: 'netlify/functions/mcp.mjs',
    entry: resolve(root, 'src/entry-netlify.ts'),
    outfile: resolve(root, 'netlify/functions/mcp.mjs'),
    format: 'esm',
    banner:
      "/* DEA MCP hosted bundle (Netlify Functions v2) — built from Jehad123-lab/dea by .github/workflows/build.yml. Do not edit by hand. */\nimport { createRequire as __deaCreateRequire } from 'node:module';\nconst require = __deaCreateRequire(typeof __filename === 'string' ? __filename : import.meta.url);",
  },
];

const built = [];
for (const t of targets) {
  const result = await build({
    ...common,
    entryPoints: [t.entry],
    outfile: t.outfile,
    format: t.format,
    ...(t.define ? { define: { ...common.define, ...t.define } } : {}),
    ...(t.banner ? { banner: { js: t.banner } } : {}),
    ...(t.footer ? { footer: { js: t.footer } } : {}),
    metafile: true,
  });
  const bytes = statSync(t.outfile).size;
  const sha256 = createHash('sha256').update(readFileSync(t.outfile)).digest('hex');
  built.push({ path: t.name, bytes, sha256 });
  if (t.name === 'api/mcp.js') {
    const outputs = Object.entries(result.metafile.outputs).find(([p]) => p.endsWith('api/mcp.js'))?.[1];
    const biggest = Object.entries(result.metafile.inputs)
      .map(([p, meta]) => [p, meta.bytes])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    console.log(`largest bundled inputs: ${biggest.map(([p, n]) => `${p} (${Math.round(n / 1024)} KB)`).join(', ')}`);
    void outputs;
  }
  console.log(`built ${t.name} ${bytes} bytes sha256 ${sha256}`);
}

writeFileSync(
  resolve(root, 'build-info.json'),
  `${JSON.stringify(
    {
      deaSha,
      build: buildLabel,
      builtAt: new Date().toISOString(),
      bundle: 'api/mcp.js',
      bytes: built[0]?.bytes ?? 0,
      sha256: built[0]?.sha256 ?? '',
      bundles: built,
      auth: tokenSha256 ? 'bearer (sha256 embedded at build)' : 'bearer (no hash baked — set DEA_HTTP_TOKEN)',
      tools: null,
      smoke: null,
    },
    null,
    2,
  )}\n`,
);

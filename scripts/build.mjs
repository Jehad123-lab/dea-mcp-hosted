// Builds api/mcp.js — a self-contained Vercel Function (CommonJS) that wraps DEA's
// fetch-style serverless handler (createHostedHandler) from a dea checkout in dea-src/.
// Run by .github/workflows/build.yml after `pnpm install` in dea-src.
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

const stubPlaywright = {
  name: 'stub-playwright',
  setup(b) {
    b.onResolve({ filter: /^playwright(-core)?(\/.*)?$/ }, (args) => ({ path: args.path, namespace: 'pw-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'pw-stub' }, () => ({ contents: PLAYWRIGHT_STUB, loader: 'js' }));
  },
};

const outfile = resolve(root, 'api/mcp.js');
const result = await build({
  entryPoints: [resolve(root, 'src/entry.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: false,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
  external: ['lightningcss'],
  plugins: [stubPlaywright],
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.DEA_BUILD': JSON.stringify(buildLabel),
    // CJS output has no import.meta.url: point DEA's module-relative lookups at the bundle file.
    'import.meta.url': '__deaModuleUrl',
  },
  banner: {
    js: `/* DEA MCP hosted bundle — built from Jehad123-lab/dea by .github/workflows/build.yml. Do not edit by hand. */\nconst __deaModuleUrl = (() => { try { return require('node:url').pathToFileURL(__filename).href; } catch { return 'file:///var/task/api/mcp.js'; } })();`,
  },
  footer: { js: '\nmodule.exports = module.exports.default || module.exports;\n' },
});

const bytes = statSync(outfile).size;
const sha256 = createHash('sha256').update(readFileSync(outfile)).digest('hex');
const outputs = Object.entries(result.metafile.outputs).find(([p]) => p.endsWith('api/mcp.js'))?.[1];
const biggest = Object.entries(result.metafile.inputs)
  .map(([p, meta]) => [p, meta.bytes])
  .sort((a, b) => b[1] - a[1])
  .slice(0, 8);
writeFileSync(
  resolve(root, 'build-info.json'),
  `${JSON.stringify(
    {
      deaSha,
      build: buildLabel,
      builtAt: new Date().toISOString(),
      bundle: 'api/mcp.js',
      bytes,
      sha256,
      inputs: outputs?.inputs ?? 0,
      tools: null,
      smoke: null,
    },
    null,
    2,
  )}\n`,
);
console.log(`built api/mcp.js ${bytes} bytes sha256 ${sha256} from dea ${deaSha}`);
console.log('largest bundled inputs:', biggest.map(([p, n]) => `${p} (${Math.round(n / 1024)} KB)`).join(', '));

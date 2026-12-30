# dea-mcp-hosted

Hosted (serverless) **DEA MCP** endpoint — the 26-tool DEA MCP server from
[Jehad123-lab/dea](https://github.com/Jehad123-lab/dea) (`createHostedHandler()`,
Streamable HTTP) bundled as one serverless function and callable by URL from any MCP client.

- Endpoint: `https://dea-mcp-hosted.vercel.app/mcp` (Vercel Function, production)
- Health card (public, no token): `https://dea-mcp-hosted.vercel.app/health`
- Auth: `Authorization: Bearer <token>`. Only `sha256(token)` is baked into the bundle at
  build time from the `DEA_HTTP_TOKEN` GitHub Actions secret; the token itself is never in
  this repo.
- The same repo also builds a Netlify Functions v2 bundle (`netlify/functions/mcp.mjs` +
  `netlify.toml`) as an alternate host. The live endpoint is the Vercel one.

## How it is built

`.github/workflows/build.yml` (on push to `src/`, `scripts/`, `netlify.toml`, `vercel.json`,
`public/`, `package.json`, the workflow file, or workflow_dispatch):

1. checks out `Jehad123-lab/dea` `main` into `dea-src/`, installs its dependencies with pnpm
   (no Playwright browser download);
2. runs `scripts/build.mjs` (esbuild): one self-contained bundle per host —
   - `api/mcp.js` — Vercel Function (Node `(req, res)` handler)
   - `netlify/functions/mcp.mjs` — Netlify Functions v2 (Web `Request → Response`, ESM)

   Playwright is replaced by a stub that throws a clear message (no Chromium in a serverless
   function) and `lightningcss` by an empty module (DEA treats it as optional). `import.meta.url`
   and `DEA_HOME` (default `/tmp/dea`) are handled for CJS. `src/hosted.ts` adds the public
   health card and bearer auth (timing-safe sha256 compare) in front of DEA's handler.
3. runs `scripts/smoke.mjs` against both bundles over local HTTP: `/health`, 401 without
   token, `initialize`, `tools/list` (26 tools, `decode` first), `tools/call list_runs`;
4. commits the bundles + `build-info.json` (dea commit, sha256, size, smoke result);
5. verifies the deployed public URL from the runner over the internet (`scripts/verify-public.mjs`,
   default `https://dea-mcp-hosted.vercel.app`): `/health` 200 JSON card, 401 without token,
   CORS preflight, `initialize`, `tools/list` 26 tools, `tools/call list_runs`.

## Use it in a client

Replace `<token>` with the bearer token (kept private).

Generic MCP client config (Streamable HTTP transport):

```json
{
  "mcpServers": {
    "dea": {
      "type": "http",
      "url": "https://dea-mcp-hosted.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

- **Antigravity** (`~/.gemini/config/mcp_config.json`): under `"mcpServers"` add
  `"dea": { "serverUrl": "https://dea-mcp-hosted.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } }`
  (or the `url` field your client version uses; one name, one file).
- **opencode** (`~/.config/opencode/opencode.json`):
  `"mcp": { "dea": { "type": "remote", "url": "https://dea-mcp-hosted.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" }, "enabled": true } }`
- **Goose**: extension `{ "type": "streamable_http", "uri": "https://dea-mcp-hosted.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } }`.
- **stdio-only clients**: `npx -y mcp-remote https://dea-mcp-hosted.vercel.app/mcp --header "Authorization: Bearer <token>"`.

## What works on the hosted endpoint

The hosted function has no Chromium and a per-call time limit.

- **Works:** MCP discovery and the offline/network tools — `app` (decode APK/IPA/zip/UnityFS/
  Godot packs from a URL or upload), `library`, `search`, `read`, `research`, `report`,
  `list_runs`, `get_run_status`.
- **Needs a Chromium host:** `decode` on a website, `mirror`, `modules`, `states`, `editable`,
  `decode_design`, `decode_code`, `decode_api`, `decode_assets`, `decode_motion`, `extract`,
  `trace_webgl`, `inspect_site`, `detect_stack`, `investigate`, `browse`/`interact`/`submit`.
  They answer with a clear error telling you to run DEA locally instead:
  `npx -y github:Jehad123-lab/dea mcp serve --http` (same 26 tools, your machine's browser).

## Deploying to Vercel (primary)

The Vercel project `dea-mcp-hosted` (id `prj_oeNAsWFvGZDwWvFuNv6RbHKqAuy4`, team
`team_b42ELQsiOGxeNzhHfa9eoLZj`) is Git-linked to `Jehad123-lab/dea-mcp-hosted` `main`:
a push to `main` builds `api/mcp.js` with `vercel.json` and aliases
`dea-mcp-hosted.vercel.app` to the production deployment. No env is needed at runtime (the
token hash is baked by the CI build); the `DEA_HTTP_TOKEN` secret lives in this repo's
GitHub Actions secrets.

Vercel's free plan limits deployment creations per day (`api-deployments-free-per-day`,
HTTP 402 with `retryAfter` 24h); when that hits, the previous production deployment keeps
serving until the cap resets.

## Deploying to Netlify (alternate)

`netlify.toml` + `netlify/functions/mcp.mjs` (site `dea-mcp-hosted`, id
`4d91cfe9-090d-48ca-9e99-11ebea045bda`) are kept as a second host. Deploy from a checkout of
this repo with Netlify's MCP deploy command (short-lived proxy path issued by the Netlify
connector, never committed):

```
npx -y @netlify/mcp@latest --site-id 4d91cfe9-090d-48ca-9e99-11ebea045bda --proxy-path "<fresh path>"
```

Netlify builds `netlify/functions/mcp.mjs` (esbuild) and rewrites `/mcp`, `/health` and `/`
to it (`netlify.toml`). `public/index.html` is just a static card.

## Rotate the token

1. `openssl rand -hex 24` → new token; update the `DEA_HTTP_TOKEN` GitHub Actions secret in
   this repo.
2. Re-run `build-hosted-bundle` (workflow_dispatch or any push to `src/`): it rebuilds the
   bundles with the new sha256 and commits them; the Vercel production deployment then picks
   up the new `api/mcp.js` on the next deploy (push to `main`), and the verify job checks the
   public endpoint.

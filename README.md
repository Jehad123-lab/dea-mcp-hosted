# dea-mcp-hosted

Hosted (serverless) **DEA MCP** endpoint — the 26-tool DEA MCP server from
[Jehad123-lab/dea](https://github.com/Jehad123-lab/dea) (`createHostedHandler()`,
Streamable HTTP) packaged as one Vercel Function and callable by URL from any MCP client.

- Endpoint: `https://dea-mcp-hosted.vercel.app/mcp`
- Health card (public, no token): `https://dea-mcp-hosted.vercel.app/health`
- Auth: `Authorization: Bearer <token>` (token = Vercel env `DEA_HTTP_TOKEN`, also the
  GitHub Actions secret `DEA_HTTP_TOKEN` for the verification job; it is never stored in this repo)

`api/mcp.js` is a single self-contained CommonJS bundle built by
`.github/workflows/build.yml` from `Jehad123-lab/dea` `main`: it checks out dea, installs its
dependencies, bundles `packages/mcp/src/serverless.ts` + `src/entry.ts` with esbuild
(Playwright replaced by a stub, `lightningcss` left external and optional) and commits the
bundle + `build-info.json` (dea commit, sha256, size, smoke result). Vercel deploys the repo
on push. The workflow then verifies the deployed public URL over the internet: `/health`,
401 without token, `initialize`, `tools/list` (26 tools), and one offline tool call.

## Use it in a client

Replace `<token>` with the bearer token (kept private).

Generic MCP client config (Streamable HTTP / HTTP transport):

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
  (or point the `url` field your client version uses; one name, one file).
- **opencode** (`~/.config/opencode/opencode.json`):
  `"mcp": { "dea": { "type": "remote", "url": "https://dea-mcp-hosted.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" }, "enabled": true } }`
- **Goose**: extension `{ "type": "streamable_http", "uri": "https://dea-mcp-hosted.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } }`.
- **stdio-only clients** (Claude Desktop and friends): run the `mcp-remote` bridge:
  `npx -y mcp-remote https://dea-mcp-hosted.vercel.app/mcp --header "Authorization: Bearer <token>"`.

## What works on the hosted endpoint

The hosted function has no Chromium and a 60 s limit per call.

- **Works:** MCP discovery and the offline/network tools — `app` (decode APK/IPA/zip/UnityFS/
  Godot packs from a URL or upload), `library`, `search`, `read`, `research`, `report`,
  `list_runs`, `get_run_status`.
- **Needs a Chromium host:** `decode` on a website, `mirror`, `modules`, `states`, `editable`,
  `decode_design`, `decode_code`, `decode_api`, `decode_assets`, `decode_motion`, `extract`,
  `trace_webgl`, `inspect_site`, `detect_stack`, `investigate`, `browse`/`interact`/`submit`.
  They answer with a clear error telling you to run DEA locally instead:
  `npx -y github:Jehad123-lab/dea mcp serve --http` (same 26 tools, your machine's browser).

Runtime env in Vercel: `DEA_HTTP_TOKEN` (bearer token, sensitive), `DEA_HOME=/tmp/dea`
(the function's only writable folder).

## Rotate the token

1. Generate a new token (`openssl rand -hex 24`), update `DEA_HTTP_TOKEN` in the Vercel project
   (Production + Preview) and redeploy, and update the `DEA_HTTP_TOKEN` GitHub Actions secret here.
2. Re-run the `build-hosted-bundle` workflow (workflow_dispatch) to verify the public endpoint.

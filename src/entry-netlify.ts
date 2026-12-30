// Netlify Functions v2 entry (Web Request/Response signature), bundled to netlify/functions/mcp.mjs.
import { handleFetch } from './hosted.ts';

export default async function mcp(request: Request): Promise<Response> {
  return handleFetch(request);
}

// Cloudflare Worker entry: static app assets, same-origin proxy to the NSE
// Bhavcopy MCP, and the server-side full-universe scan API (D1 + R2).
import {
  startScan, handleStep, getStatus, cancelScan, getDatasetResponse, jsonResponse,
} from './server/engine.js';

const UPSTREAM = 'https://mcp.nseindia.in/bhavcopy/cm/mcp';

async function proxyMcp(request) {
  if (request.method !== 'POST') {
    return new Response('Use POST for /api/mcp', { status: 405, headers: { Allow: 'POST' } });
  }
  const body = await request.text();
  let upstream;
  try {
    upstream = await fetch(UPSTREAM, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'MCP-Protocol-Version': request.headers.get('mcp-protocol-version') || '2025-06-18',
        'Origin': 'https://mcp.nseindia.in',
        'User-Agent': 'nse-technical-analyst-app/1.0',
      },
      body,
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: `NSE MCP upstream unreachable: ${e.message || e}` }), {
      status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function storageReady(env) {
  return !!(env && env.DB && env.FILES);
}

function sameOrigin(request, url) {
  // A custom header forces a CORS preflight for cross-origin callers, and this
  // Worker sends no CORS headers for the scan API. This also works behind
  // preview proxies that rewrite the request host or scheme.
  if (request.headers.get('X-Scan-Client') !== 'web') return false;
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

function isTestHost(url) {
  return url.hostname.includes('-preview.') || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/mcp') return proxyMcp(request);

    if (url.pathname.startsWith('/api/scan/')) {
      if (!storageReady(env)) {
        return jsonResponse({ error: 'Server storage is not configured for this environment. Use the browser scan fallback.' }, 503);
      }
      try {
        if (url.pathname === '/api/scan/status' && request.method === 'GET') {
          const data = await getStatus(env, ctx, url.origin);
          return jsonResponse(data);
        }
        if (url.pathname === '/api/scan/data' && request.method === 'GET') {
          return await getDatasetResponse(env);
        }
        if (url.pathname === '/api/scan/start' && request.method === 'POST') {
          if (!sameOrigin(request, url)) return jsonResponse({ error: 'Cross-origin request refused.' }, 403);
          const opts = {};
          // A limited subset is allowed only on preview/local hosts for testing.
          if (isTestHost(url)) {
            try {
              const body = await request.json();
              const n = Number(body?.limit);
              if (Number.isFinite(n) && n > 0) opts.limit = Math.min(100, Math.floor(n));
            } catch (_) { /* empty body is fine */ }
          }
          const out = await startScan(env, ctx, url.origin, opts);
          return jsonResponse(out.body, out.status);
        }
        if (url.pathname === '/api/scan/step' && request.method === 'POST') {
          const token = request.headers.get('X-Scan-Token') || '';
          const depth = Number(request.headers.get('X-Scan-Chain') || 0);
          const out = await handleStep(env, ctx, url.origin, token, Number.isFinite(depth) ? Math.max(0, Math.min(32, Math.floor(depth))) : 0);
          return jsonResponse(out.body, out.status);
        }
        if (url.pathname === '/api/scan/cancel' && request.method === 'POST') {
          if (!sameOrigin(request, url)) return jsonResponse({ error: 'Cross-origin request refused.' }, 403);
          const out = await cancelScan(env);
          return jsonResponse(out.body, out.status);
        }
        return jsonResponse({ error: 'Not found.' }, 404);
      } catch (e) {
        return jsonResponse({ error: String(e?.message || e).slice(0, 400) }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  },
};

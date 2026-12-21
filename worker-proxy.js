const UPSTREAM = 'https://sub2api-jena.onrender.com/v1';
const ALLOWED_ORIGINS = ['https://img.wangmeng.store', 'https://img-wangmeng-store.pages.dev'];
function cors(h, request) {
  const origin = request && request.headers.get('Origin');
  h.set('Access-Control-Allow-Origin', ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  h.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Api-Key,Accept');
  h.set('Vary', 'Origin');
  return h;
}
function json(obj, status, request) {
  return new Response(JSON.stringify(obj), { status, headers: cors(new Headers({ 'Content-Type': 'application/json' }), request) });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(new Headers(), request) });
    let path = url.pathname;
    if (path.startsWith('/api/')) path = path.slice(4);
    else if (path === '/api') path = '/';
    if (path === '/health') return json({ ok: true, service: 'img-api-proxy' }, 200, request);
    if (!path.startsWith('/v1/') && path !== '/v1') return json({ error: { message: 'Not found' } }, 404, request);
    if (!env.ACCESS_PASSWORD || !env.SUB2API_API_KEY) return json({ error: { message: 'Proxy not configured' } }, 500, request);
    const auth = request.headers.get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (request.headers.get('X-Api-Key') || '');
    if (token !== env.ACCESS_PASSWORD) return json({ error: { message: 'Unauthorized: invalid access password', type: 'unauthorized' } }, 401, request);
    const upstream = (env.UPSTREAM_BASE || UPSTREAM).replace(/\/$/, '') + path.slice(3) + url.search;
    const headers = new Headers(request.headers);
    for (const k of ['host','cookie','cf-connecting-ip','cf-ipcountry','cf-ray','cf-visitor','x-forwarded-for','x-forwarded-proto','x-real-ip','x-api-key','accept-encoding','origin','referer']) headers.delete(k);
    headers.set('Authorization', 'Bearer ' + env.SUB2API_API_KEY);
    headers.set('Accept-Encoding', 'identity');
    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') { init.body = request.body; init.duplex = 'half'; }
    let resp;
    try { resp = await fetch(upstream, init); } catch (e) { return json({ error: { message: 'Upstream request failed' } }, 502, request); }
    const out = new Headers(resp.headers);
    for (const k of ['set-cookie','content-encoding','content-length','transfer-encoding','connection','access-control-allow-origin','access-control-allow-credentials']) out.delete(k);
    cors(out, request);
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: out });
  }
};
// img-api-proxy for img.wangmeng.store

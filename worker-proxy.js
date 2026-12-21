const UPSTREAM = 'https://sub2api-jena.onrender.com/v1';
function cors(h) {
  h.set('Access-Control-Allow-Origin', 'https://img.wangmeng.store');
  h.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Api-Key,Accept');
  h.set('Vary', 'Origin');
  return h;
}
function json(obj, status) {
  return new Response(JSON.stringify(obj), { status, headers: cors(new Headers({ 'Content-Type': 'application/json' })) });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(new Headers()) });
    let path = url.pathname;
    if (path.startsWith('/api/')) path = path.slice(4);
    else if (path === '/api') path = '/';
    if (path === '/health') return json({ ok: true, service: 'img-api-proxy' }, 200);
    if (!path.startsWith('/v1/') && path !== '/v1') return json({ error: { message: 'Not found' } }, 404);
    if (!env.ACCESS_PASSWORD || !env.SUB2API_API_KEY) return json({ error: { message: 'Proxy not configured' } }, 500);
    const auth = request.headers.get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (request.headers.get('X-Api-Key') || '');
    if (token !== env.ACCESS_PASSWORD) return json({ error: { message: 'Unauthorized: invalid access password', type: 'unauthorized' } }, 401);
    const upstream = (env.UPSTREAM_BASE || UPSTREAM).replace(/\/$/, '') + path.slice(3) + url.search;
    const headers = new Headers(request.headers);
    for (const k of ['host','cookie','cf-connecting-ip','cf-ipcountry','cf-ray','cf-visitor','x-forwarded-for','x-forwarded-proto','x-real-ip','x-api-key','accept-encoding']) headers.delete(k);
    headers.set('Authorization', 'Bearer ' + env.SUB2API_API_KEY);
    headers.set('Accept-Encoding', 'identity');
    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') { init.body = request.body; init.duplex = 'half'; }
    let resp;
    try { resp = await fetch(upstream, init); } catch (e) { return json({ error: { message: 'Upstream request failed' } }, 502); }
    const out = new Headers(resp.headers);
    for (const k of ['set-cookie','content-encoding','content-length','transfer-encoding','connection']) out.delete(k);
    cors(out);
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: out });
  }
};
// img-api-proxy for img.wangmeng.store

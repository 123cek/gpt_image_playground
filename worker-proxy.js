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
// Upstream account has no /v1/responses and gpt-6.x models reject native
// tool calls on Chat Completions. Translate Responses requests from the
// Agent hybrid mode into plain Chat Completions and synthesize Responses
// output (including function_call items) back. If the upstream text
// endpoint is unavailable, fall back to a deterministic planner that
// calls generate_image with the user's prompt so Agent image chat works.
function uid(prefix) { return prefix + crypto.randomUUID().replace(/-/g, ''); }
function partToChat(part) {
  if (!part || typeof part !== 'object') return null;
  if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') {
    return typeof part.text === 'string' && part.text ? { type: 'text', text: part.text } : null;
  }
  if (part.type === 'input_image' || part.type === 'image_url') {
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url && part.image_url.url;
    return url ? { type: 'image_url', image_url: { url } } : null;
  }
  if (part.type === 'refusal' && part.refusal) return { type: 'text', text: String(part.refusal) };
  return null;
}
function contentToChat(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = content.map(partToChat).filter(Boolean);
  if (parts.every((p) => p.type === 'text')) return parts.map((p) => p.text).join('\n');
  return parts;
}
function inputToMessages(input) {
  const messages = [];
  if (typeof input === 'string') { messages.push({ role: 'user', content: input }); return messages; }
  if (!Array.isArray(input)) return messages;
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'function_call') {
      let args = {};
      try { args = JSON.parse(item.arguments || '{}'); } catch (e) { args = { raw: item.arguments }; }
      messages.push({ role: 'assistant', content: JSON.stringify({ kind: 'tool', name: item.name, arguments: args }) });
    } else if (item.type === 'function_call_output') {
      const out = contentToChat(item.output);
      if (typeof out === 'string') messages.push({ role: 'user', content: 'Tool result: ' + out });
      else messages.push({ role: 'user', content: [{ type: 'text', text: 'Tool result:' }, ...out] });
    } else if (item.type === 'image_generation_call') {
      messages.push({ role: 'assistant', content: '[generated an image]' });
    } else if (item.role) {
      const role = item.role === 'developer' ? 'system' : item.role;
      const content = contentToChat(item.content);
      if (content && (typeof content !== 'string' || content.trim())) messages.push({ role, content });
    }
  }
  return messages;
}
function parseProtocol(content) {
  if (typeof content !== 'string') return null;
  let s = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { const v = JSON.parse(s.slice(a, b + 1)); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}
function respondOutput(body, request, model, text, calls, usage) {
  const output = [];
  if (text) output.push({ id: uid('msg_'), type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });
  for (const call of calls) {
    output.push({ id: uid('fc_'), type: 'function_call', status: 'completed', name: call.name, call_id: uid('call_'), arguments: JSON.stringify(call.arguments) });
  }
  if (!output.length) output.push({ id: uid('msg_'), type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '(empty response)', annotations: [] }] });
  const final = { id: uid('resp_'), object: 'response', status: 'completed', model, output, usage };
  if (body.stream) {
    const events = [{ type: 'response.created', response: { id: final.id, object: 'response', status: 'in_progress', model, output: [] } }];
    output.forEach((item, i) => {
      if (item.type === 'message') events.push({ type: 'response.output_text.delta', item_id: item.id, output_index: i, content_index: 0, delta: item.content[0].text });
      events.push({ type: 'response.output_item.done', output_index: i, item });
    });
    events.push({ type: 'response.completed', response: final });
    const sse = events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('');
    return new Response(sse, { status: 200, headers: cors(new Headers({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }), request) });
  }
  return json(final, 200, request);
}
function messageText(m) {
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  return '';
}
function fallbackPlan(body, request, model, fnTools, messages) {
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  const users = messages.filter((m) => m.role === 'user').map(messageText).filter((t) => t && !t.startsWith('Tool result:'));
  const lastUser = users.length ? users[users.length - 1] : '';
  if (!fnTools.length) {
    if (instructions.includes('<title>')) {
      const title = lastUser.replace(/^The following is the first message the user sent in a conversation:\s*/i, '').trim().slice(0, 24) || '新对话';
      return respondOutput(body, request, model, '<title>' + title.replace(/[<>&]/g, '') + '</title>', [], undefined);
    }
    return respondOutput(body, request, model, '上游文本模型暂不可用。', [], undefined);
  }
  const input = Array.isArray(body.input) ? body.input : [];
  const lastUserIdx = input.map((it, i) => (it && it.role === 'user' ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const toolDoneAfterUser = input.some((it, i) => i > lastUserIdx && it && it.type === 'function_call_output');
  if (toolDoneAfterUser) return respondOutput(body, request, model, '已生成。', [], undefined);
  const prompt = lastUser.trim();  if (prompt.startsWith('[System]')) return respondOutput(body, request, model, '图片生成失败：上游返回错误，请稍后重试。', [], undefined);
  if (!prompt || !fnTools.some((t) => t.name === 'generate_image')) {
    return respondOutput(body, request, model, '上游文本模型暂不可用，请直接描述要生成的图片。', [], undefined);
  }
  return respondOutput(body, request, model, '正在生成图片…', [{ name: 'generate_image', arguments: { id: 'image', prompt } }], undefined);
}
async function handleResponses(body, env, request, upstreamBase) {
  const fnTools = (Array.isArray(body.tools) ? body.tools : []).filter((t) => t && t.type === 'function' && t.name);
  let system = typeof body.instructions === 'string' ? body.instructions : '';
  if (fnTools.length) {
    system += '\n\n## Tool protocol (overrides any native tool-calling)\n'
      + 'You cannot call tools natively. To use a tool, reply with ONLY one JSON object, no markdown fences, no extra text:\n'
      + '{"kind":"tool","text":"brief progress note","name":"<tool name>","arguments":{...}}\n'
      + 'To reply without a tool, reply with ONLY: {"kind":"text","text":"your reply"}\n'
      + 'Available tools:\n' + fnTools.map((t) => '- ' + t.name + ': ' + (t.description || '') + ' Parameters JSON schema: ' + JSON.stringify(t.parameters || {})).join('\n');
  }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push(...inputToMessages(body.input));
  if (!messages.some((m) => m.role === 'user')) messages.push({ role: 'user', content: 'Continue.' });
  const model = /^gpt-6(\.\d+)?-(sol|terra|luna|astra)$/.test(body.model || '') ? body.model : 'gpt-6.1-sol';
  const chatBody = { model, messages, stream: false };
  if (typeof body.temperature === 'number') chatBody.temperature = body.temperature;
  let resp = null;
  try {
    resp = await fetch(upstreamBase + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.SUB2API_API_KEY, 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' },
      body: JSON.stringify(chatBody),
    });
  } catch (e) { resp = null; }
  if (!resp || !resp.ok) return fallbackPlan(body, request, model, fnTools, messages);
  const respText = await resp.text();
  let data = {};
  try { data = JSON.parse(respText); } catch (e) { return fallbackPlan(body, request, model, fnTools, messages); }
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  let content = '';
  if (msg) {
    if (typeof msg.content === 'string') content = msg.content;
    else if (Array.isArray(msg.content)) content = msg.content.map((p) => (p && p.text) || '').join('');
  }
  if (!content.trim()) return fallbackPlan(body, request, model, fnTools, messages);
  let text = content.trim();
  const calls = [];
  if (fnTools.length) {
    const parsed = parseProtocol(content);
    if (parsed && (parsed.kind === 'tool' || parsed.kind === 'text')) {
      text = typeof parsed.text === 'string' ? parsed.text : '';
      if (parsed.kind === 'tool' && fnTools.some((t) => t.name === parsed.name)) {
        calls.push({ name: parsed.name, arguments: parsed.arguments && typeof parsed.arguments === 'object' ? parsed.arguments : {} });
      }
    }
  }
  const usage = data.usage ? { input_tokens: data.usage.prompt_tokens || 0, output_tokens: data.usage.completion_tokens || 0, total_tokens: data.usage.total_tokens || 0 } : undefined;
  return respondOutput(body, request, model, text, calls, usage);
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
    const upstreamBase = (env.UPSTREAM_BASE || UPSTREAM).replace(/\/$/, '');
    if (path === '/v1/responses' && request.method === 'POST') {
      const bodyText = await request.text();
      let body = null;
      try { body = JSON.parse(bodyText); } catch (e) { /* passthrough below */ }
      const tools = body && Array.isArray(body.tools) ? body.tools : [];
      if (body && !tools.some((t) => t && t.type === 'image_generation')) {
        return handleResponses(body, env, request, upstreamBase);
      }
      const headers = new Headers({ Authorization: 'Bearer ' + env.SUB2API_API_KEY, 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' });
      let resp;
      try { resp = await fetch(upstreamBase + '/responses' + url.search, { method: 'POST', headers, body: bodyText }); }
      catch (e) { return json({ error: { message: 'Upstream request failed' } }, 502, request); }
      const h = cors(new Headers(resp.headers), request);
      for (const k of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection']) h.delete(k);
      return new Response(resp.body, { status: resp.status, headers: h });
    }
    const upstream = upstreamBase + path.slice(3) + url.search;
    const headers = new Headers(request.headers);
    for (const k of ['host', 'cookie', 'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'x-api-key', 'accept-encoding', 'origin', 'referer']) headers.delete(k);
    headers.set('Authorization', 'Bearer ' + env.SUB2API_API_KEY);
    headers.set('Accept-Encoding', 'identity');
    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') { init.body = request.body; init.duplex = 'half'; }
    let resp;
    try { resp = await fetch(upstream, init); } catch (e) { return json({ error: { message: 'Upstream request failed' } }, 502, request); }
    const h = cors(new Headers(resp.headers), request);
    for (const k of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'access-control-allow-origin', 'access-control-allow-credentials', 'access-control-allow-methods', 'access-control-allow-headers', 'access-control-expose-headers']) h.delete(k);
    return new Response(resp.body, { status: resp.status, headers: h });
  },
};

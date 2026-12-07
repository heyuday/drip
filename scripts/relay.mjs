// Local-dev only: forwards http://127.0.0.1:8899/* to https://openrouter.ai/* through
// the sandbox's HTTPS proxy (workerd can't use HTTPS_PROXY itself). Not deployed.
import http from 'node:http';
import { ProxyAgent, fetch } from 'undici';

const agent = process.env.HTTPS_PROXY ? new ProxyAgent(process.env.HTTPS_PROXY) : undefined;
const TARGET = process.env.RELAY_TARGET || 'https://openrouter.ai';

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = { ...req.headers };
  delete headers.host; delete headers['content-length']; delete headers.connection;
  try {
    const t = Date.now();
    const r = await fetch(TARGET + req.url, {
      method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, dispatcher: agent,
    });
    const buf = Buffer.from(await r.arrayBuffer());
    console.log(req.method, req.url, r.status, buf.length, `${Date.now() - t}ms`);
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/octet-stream' });
    res.end(buf);
  } catch (e) {
    console.log('relay error', e);
    res.writeHead(502); res.end(String(e));
  }
}).listen(8899, '127.0.0.1', () => console.log('relay on :8899 ->', TARGET));

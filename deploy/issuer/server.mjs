import { createServer } from 'node:http';
import { signer } from './tokens.mjs';

const token = signer();
const demoSubjects = new Set(['demo-alex', 'demo-sam']);

const server = createServer({ requestTimeout: 5000, headersTimeout: 4000 }, async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  function send(status, body) {
    response.writeHead(status);
    response.end(JSON.stringify(body));
  }
  if (request.method === 'GET' && request.url === '/health') return send(200, { status: 'UP' });
  if (request.method !== 'POST' || request.url !== '/api/demo/token') return send(404, { code: 'NOT_FOUND' });
  try {
    let input = '';
    for await (const chunk of request) {
      input += chunk;
      if (input.length > 256) return send(413, { code: 'INVALID_REQUEST' });
    }
    const { subject } = JSON.parse(input);
    if (!demoSubjects.has(subject)) return send(400, { code: 'INVALID_DEMO_SUBJECT' });
    return send(200, { subject, token: token(subject) });
  } catch {
    return send(400, { code: 'INVALID_REQUEST' });
  }
});

server.listen(8080, '0.0.0.0');
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close());

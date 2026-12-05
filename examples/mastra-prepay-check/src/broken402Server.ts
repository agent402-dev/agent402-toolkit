// A local endpoint that answers a broken 402: its PAYMENT-REQUIRED header is not base64 JSON, so no x402 client can pay it.
// Usage: npm run broken-402   (then: npm start -- http://127.0.0.1:4021/paid)
import { createServer } from 'node:http';

createServer((_req, res) => {
  res.writeHead(402, { 'PAYMENT-REQUIRED': 'this-is-not-base64-json', 'Content-Type': 'application/json' });
  res.end('{"error":"payment required"}');
}).listen(4021, '127.0.0.1', () => console.log('Broken 402 on http://127.0.0.1:4021/paid (Ctrl+C to stop)'));

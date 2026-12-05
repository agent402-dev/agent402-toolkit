// broken402.ts — a tiny local server that answers a *broken* 402:
// HTTP 402 with no PAYMENT-REQUIRED header, so the pre-pay check reports
// fixes: 1 (header_missing) and the agent refuses to pay.
//
//   npm run broken402            # listens on http://127.0.0.1:8402/paid
//   ALLOW_LOCAL=1 npm start -- http://127.0.0.1:8402/paid

import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 8402);

const server = createServer((_req, res) => {
  res.writeHead(402, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'payment required' }));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Broken 402 server listening on http://127.0.0.1:${port}/paid`);
});

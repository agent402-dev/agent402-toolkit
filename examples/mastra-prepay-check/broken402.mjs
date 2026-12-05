// A tiny local server that answers a BROKEN x402 402, for testing.
// The payment option itself is fine, but resource.url is http, not https —
// exactly one "fix" finding (resource_url_http). Run:
//   node broken402.mjs                        # serves http://127.0.0.1:8402/paid
//   npm start -- http://127.0.0.1:8402/paid   # the agent says it will not pay
import { createServer } from 'node:http';

const payload = {
  x402Version: 2,
  resource: { url: 'http://seller.example.com/paid', description: 'Paid report', mimeType: 'application/json' },
  accepts: [
    {
      scheme: 'exact',
      network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      amount: '2000',
      payTo: '11111111111111111111111111111111',
      maxTimeoutSeconds: 60,
      extra: { feePayer: '2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4' },
    },
  ],
};
const body = JSON.stringify(payload);

createServer((req, res) => {
  res.writeHead(402, {
    'PAYMENT-REQUIRED': Buffer.from(body).toString('base64'),
    'Content-Type': 'application/json',
  });
  res.end(body);
}).listen(8402, '127.0.0.1', () => console.log('broken 402 at http://127.0.0.1:8402/paid'));

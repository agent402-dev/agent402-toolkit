/**
 * A tiny local server that answers a deliberately broken x402 402.
 *
 * Run it, then check it with the example:
 *
 *   node broken402.mjs                            # serves http://127.0.0.1:8402/paid
 *   npm start -- http://127.0.0.1:8402/paid         # the agent must refuse to pay
 *
 * The PaymentRequired below is broken on purpose: the amount is "0" and the
 * Solana option has no extra.feePayer, so the check reports fixes > 0.
 */
import { createServer } from 'node:http';

const PAYMENT_REQUIRED = {
  x402Version: 2,
  resource: { url: 'http://127.0.0.1:8402/paid', description: 'Broken demo endpoint', mimeType: 'application/json' },
  accepts: [
    {
      scheme: 'exact',
      network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      amount: '0', // broken: a zero price
      payTo: '11111111111111111111111111111111',
      maxTimeoutSeconds: 60,
      extra: {}, // broken: no feePayer
    },
  ],
};
const HEADER = Buffer.from(JSON.stringify(PAYMENT_REQUIRED)).toString('base64');

createServer((req, res) => {
  res.writeHead(402, { 'payment-required': HEADER, 'content-type': 'application/json' });
  res.end('{}');
}).listen(8402, '127.0.0.1', () => {
  console.log('Broken 402 server on http://127.0.0.1:8402/paid');
});

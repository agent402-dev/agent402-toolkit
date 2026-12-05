// The tool refuses non-https URLs without a request, and reads a 402 from a local server. No LLM key needed.
// Run: npm test
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';

test('a plain http public URL is refused before any request', async () => {
  const r = await runCheck402({ url: 'http://example.com/paid' }, { allowLocal: true });
  assert.equal(r.fixes, null);
  assert.match(r.error ?? '', /https/);
  assert.equal(r.signedOrPaid, false);
});

test('a broken 402 on localhost gives fixes > 0, and nothing is paid', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(402, { 'PAYMENT-REQUIRED': 'not-base64-json' });
    res.end('{}');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const { port } = server.address() as { port: number };
    const r = await runCheck402({ url: `http://127.0.0.1:${port}/paid` }, { allowLocal: true });
    assert.ok((r.fixes ?? 0) > 0);
    assert.equal(r.signedOrPaid, false);
  } finally {
    server.close();
  }
});

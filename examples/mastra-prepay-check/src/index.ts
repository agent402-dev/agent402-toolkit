import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

const url = process.argv[2];

if (!url) {
  console.error('Usage: npm start -- <x402-endpoint-url>');
  process.exit(1);
}

function isLocalUrl(raw: string): boolean {
  try {
    const { hostname } = new URL(raw);
    return hostname === 'localhost' || hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

const check402Tool = createTool({
  id: 'check-402',
  description:
    'Inspect an x402 paid endpoint with a single unpaid request (no payment header, nothing signed or paid, no key read).',
  inputSchema: z.object({
    url: z.string().url().describe('The x402 endpoint URL to check'),
  }),
  execute: async ({ url: targetUrl }) => {
    return await runCheck402(
      { url: targetUrl },
      { allowLocal: isLocalUrl(targetUrl) },
    );
  },
});

const model = process.env.MASTRA_MODEL ?? 'openai/gpt-6.2-sol';

const prepayCheckAgent = new Agent({
  id: 'prepay-check-agent',
  name: 'Prepay Check Agent',
  model,
  instructions: [
    'You inspect x402 paid endpoints before anything pays for them.',
    'Always call the check-402 tool with the provided URL.',
    'Report the price (usdcAmounts) and the exact fixes count from the tool result.',
    'Do not pay when fixes > 0 (or when fixes is null / an error occurred). Explicitly state that you will not pay in that case.',
    'Only confirm it is ready to pay when fixes === 0.',
  ].join(' '),
  tools: { check402Tool },
});

const response = await prepayCheckAgent.generate(
  `Check this x402 endpoint before paying: ${url}`,
);

console.log(response.text);

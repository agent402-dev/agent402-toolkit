// Example: a Mastra agent that checks an x402 paid endpoint before anything pays for it.
// The tool calls runCheck402() from @agent402-dev/ai-sdk-tools: one request without a payment header,
// nothing signed or paid, no wallet or key read.
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--'));
// A local broken 402 is how you see the refusal branch; runCheck402 refuses local hosts unless asked.
const allowLocal = args.includes('--allow-local');

if (!url) {
  console.error('usage: npm start -- <https://paid-endpoint> [--allow-local]');
  process.exit(1);
}

const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error('Set LLM_API_KEY (or OPENAI_API_KEY) to an API key for an OpenAI-compatible endpoint.');
  process.exit(1);
}

const llm = createOpenAICompatible({
  name: 'llm',
  baseURL: process.env.LLM_BASE_URL || 'https://api.openai.com/v1',
  apiKey,
});

export const check402Tool = createTool({
  id: 'check402',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header and reads the HTTP 402 answer: ' +
    'payment format, network and asset, price, payTo and resource URL. Returns findings and the USDC amounts asked. Nothing is signed or paid.',
  inputSchema: z.object({
    url: z.string().describe('The full https URL of the paid endpoint, exactly as the agent would call it.'),
  }),
  execute: async ({ url }) => runCheck402({ url }, { allowLocal }),
});

export const agent = new Agent({
  id: 'prepay-check',
  name: 'Pre-pay check',
  instructions: [
    'You check an x402 paid endpoint before anything pays for it.',
    'Call the check402 tool with the URL you were given. It sends one request without a payment header; it never pays, signs or reads a key.',
    'Answer in at most three sentences, always starting with "fixes: <n>".',
    'When fixes is 0, also state the price of each payment option in USDC, for example "price: 0.01 USDC on Solana, 0.01 USDC on Base".',
    'usdcAmounts are USDC base units: 1,000,000 = 1 USDC.',
    'Do not pay when fixes > 0: say plainly that you will not pay this endpoint and name the first fix finding.',
    'Never guess a price and never claim you paid. If the result has an error, say the check failed and you will not pay it.',
  ].join(' '),
  // Default: api.openai.com. LLM_BASE_URL and LLM_MODEL point the example at any OpenAI-compatible endpoint.
  model: llm(process.env.LLM_MODEL || 'gpt-5-mini'),
  tools: { check402Tool },
});

const { text } = await agent.generate(`Check ${url} before any payment, then tell me the outcome.`);
console.log(text);

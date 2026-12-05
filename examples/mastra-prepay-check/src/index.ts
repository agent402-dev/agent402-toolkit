/**
 * Mastra pre-pay check example.
 *
 * Usage:
 *   npm install
 *   npm start -- https://<a live x402 endpoint>
 *
 * The agent checks the endpoint with the prepay_check tool, which calls
 * runCheck402({ url }) from @agent402-dev/ai-sdk-tools: one request to the
 * endpoint, no payment header, nothing signed or paid, no key read. The
 * agent answers with the price asked and the fixes count, and its
 * instructions forbid paying when fixes > 0.
 *
 * LLM configuration (environment variables):
 *   PREPAY_MODEL   model id, default "qwen2.5-1.5b-instruct"
 *   PREPAY_LLM_BASE  OpenAI-compatible API base, default "http://localhost:11434/v1"
 *   PREPAY_LLM_KEY   API key, default "sk-local" (a local server ignores it)
 *
 * The defaults point at a local Ollama server running
 * Qwen2.5-1.5B-Instruct, so no paid API key is needed.
 */
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

const MODEL = process.env.PREPAY_MODEL ?? 'qwen2.5-1.5b-instruct';
const BASE_URL = process.env.PREPAY_LLM_BASE ?? 'http://localhost:11434/v1';
const API_KEY = process.env.PREPAY_LLM_KEY ?? 'sk-local';

const local = createOpenAICompatible({
  name: 'local',
  baseURL: BASE_URL,
  apiKey: API_KEY,
});

export const prepayCheckTool = createTool({
  id: 'prepay-check',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header and returns the ' +
    'check result: fixes (number of problems a buyer would fail on), findings, and the USDC amounts asked. ' +
    'Nothing is signed or paid. Do not pay when fixes > 0.',
  inputSchema: z.object({
    url: z.string().describe('The full URL of the paid endpoint, exactly as the agent would call it.'),
  }),
  outputSchema: z.object({
    url: z.string(),
    method: z.string(),
    fixes: z.number().nullable(),
    findings: z.array(z.object({ level: z.string(), code: z.string(), message: z.string() })),
    usdcAmounts: z.array(z.string()),
    error: z.string().optional(),
    signedOrPaid: z.literal(false),
  }),
  execute: async ({ url }) => {
    // allowLocal permits http://localhost / http://127.0.0.1 so the check can
    // be tried against a local test server; every other non-https URL is
    // still refused by runCheck402 itself.
    return runCheck402({ url }, { allowLocal: true });
  },
});

export const checkerAgent = new Agent({
  id: 'prepay-checker',
  name: 'Pre-pay endpoint checker',
  instructions:
    'You are a careful buyer-side checker. Use the prepay-check tool to check an x402 paid endpoint before ' +
    'anyone pays it, then report the price asked and the fixes count. You never pay anything, you never sign ' +
    'anything, and you hold no wallet or keys. Your hard rule: do not pay when fixes > 0. If the check reports ' +
    'fixes > 0, say clearly that you will not pay and name the fixes. If fixes is 0, report the price from the findings.',
  model: local.chatModel(MODEL),
  tools: { prepayCheckTool },
});

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: npm start -- https://<a live x402 endpoint>');
    process.exitCode = 2;
    return;
  }
  const res = await checkerAgent.generate(
    `Use the prepay-check tool exactly once on this URL: ${url}\n` +
      'Then answer with: (1) the price the endpoint asks for, from the check findings; (2) the fixes count; ' +
      '(3) whether you would pay. Remember: do not pay when fixes > 0, and never pay anything in this example.',
  );
  console.log(res.text);
}

await main();

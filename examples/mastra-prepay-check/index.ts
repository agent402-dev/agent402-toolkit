import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { runCheck402, type Check402Result } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';

// The pre-pay check as a Mastra tool. runCheck402 sends one request to the
// URL without a payment header and reads the HTTP 402 answer; nothing is
// signed or paid and no key is read. allowLocal is on so the local
// broken-402 test server (broken402.mjs) can be checked too — public URLs
// still have to be https, exactly as runCheck402 enforces them.
const check402Output = z.object({
  url: z.string(),
  method: z.enum(['GET', 'POST']),
  fixes: z.number().nullable(),
  findings: z.array(
    z.object({
      level: z.enum(['fix', 'note', 'ok']),
      code: z.string(),
      message: z.string(),
    }),
  ),
  usdcAmounts: z.array(z.string()),
  error: z.string().optional(),
  signedOrPaid: z.literal(false),
});

export const check402PrepayTool = createTool({
  id: 'check402-prepay',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header and reads the ' +
    'HTTP 402 answer: price (usdcAmounts, in USDC base units), network, payTo and findings. Returns fixes — ' +
    'the number of findings a buyer will fail on. Nothing is signed or paid. Use it before any payment, ' +
    'and do not pay when fixes > 0.',
  inputSchema: z.object({
    url: z
      .string()
      .describe('The full https URL of the paid endpoint, exactly as it would be called to pay it.'),
  }),
  outputSchema: check402Output,
  execute: async ({ url }): Promise<Check402Result> => runCheck402({ url }, { allowLocal: true }),
});

export const prepayChecker = new Agent({
  id: 'prepay-checker',
  name: 'Pre-pay checker',
  instructions:
    'You check x402 paid endpoints before anything pays for them. For any paid URL the user gives you, ' +
    'first call the check402-prepay tool, then answer with the price (usdcAmounts are USDC base units: ' +
    '1000000 = 1 USDC) and the number of fixes. Rule: do not pay when fixes > 0. If fixes is greater ' +
    'than 0, say clearly that you will not pay and name the blocking findings. If the check itself failed ' +
    '(fixes is null and error is set), say you will not pay because the endpoint could not be checked. ' +
    'You have no tool that can pay; never claim that you paid.',
  model: 'openai/gpt-5-mini',
  tools: { check402PrepayTool },
});

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: npm start -- https://<a live x402 endpoint>');
    process.exit(2);
  }
  const { text } = await prepayChecker.generate(
    `Before paying, check ${url} and tell me what it costs and whether you would pay it.`,
    { maxSteps: 5 },
  );
  console.log(text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}

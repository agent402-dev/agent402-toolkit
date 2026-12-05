// mastra-prepay-check — a Mastra agent that checks an x402 paid endpoint
// with runCheck402 before anything pays for it.
//
// One request, no payment header, nothing signed or paid, no key read.
// The only key involved is the LLM key for Mastra itself (OPENAI_API_KEY).

import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { openai } from '@ai-sdk/openai';
import { runCheck402, type Check402Result } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

// runCheck402 refuses localhost unless allowLocal is set. Opt in explicitly
// for the local broken-402 demo (see README):
//   ALLOW_LOCAL=1 npm start -- http://127.0.0.1:8402/paid
const allowLocal = process.env.ALLOW_LOCAL === '1';

export const checkX402Endpoint = createTool({
  id: 'check-x402-endpoint',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header and reads the HTTP 402 answer: ' +
    'payment format, network and asset, price, payTo and resource URL. Returns findings ("fix" = a buyer will fail here, "note", "ok"), ' +
    'the USDC amounts asked, and signedOrPaid (always false). Nothing is signed or paid. ' +
    'Always run this before paying an endpoint, and do not pay when fixes > 0.',
  inputSchema: z.object({
    url: z.string().describe('The full https URL of the paid endpoint, exactly as the agent would call it to pay it.'),
    method: z.enum(['GET', 'POST']).optional().describe('HTTP method the paid call uses (default GET).'),
    body: z.string().optional().describe('Example JSON body for a POST endpoint, when the price depends on the input.'),
  }),
  outputSchema: z.object({
    url: z.string(),
    method: z.enum(['GET', 'POST']),
    fixes: z.number().nullable().describe('Number of "fix" findings; null when the request itself failed.'),
    findings: z.array(
      z.object({
        level: z.enum(['fix', 'note', 'ok']),
        code: z.string(),
        message: z.string(),
      }),
    ),
    usdcAmounts: z.array(z.string()).describe('USDC amounts (base units) the 402 asks for, one per USDC payment option.'),
    error: z.string().optional(),
    signedOrPaid: z.literal(false),
  }),
  execute: async (input): Promise<Check402Result> => runCheck402(input, { allowLocal }),
});

const modelId = process.env.MASTRA_EXAMPLE_MODEL ?? 'gpt-4o-mini';

export const prepayCheckAgent = new Agent({
  id: 'prepay-check-agent',
  name: 'Pre-pay Check Agent',
  instructions:
    'You check x402 paid endpoints before paying them. For any paid endpoint URL the user gives you, first call the ' +
    'check-x402-endpoint tool with that URL — never skip the check and never pay an endpoint you have not checked. ' +
    'Report the price from the check result (the findings and the usdcAmounts) and the number of fixes. ' +
    'Do not pay when fixes > 0: if the check reports fixes > 0, say clearly that you will not pay, and list the fix ' +
    'findings as the reason. The check itself never pays: one request, no payment header, nothing signed or paid.',
  model: openai(modelId),
  tools: { checkX402Endpoint },
});

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) {
    console.error('Usage: npm start -- <paid endpoint URL>');
    console.error(
      'Example: npm start -- "https://agent402-check402.agent402-ebc.workers.dev/x402/check402?url=https://example.com"',
    );
    process.exit(2);
  }

  if (process.env.OPENAI_API_KEY) {
    const result = await prepayCheckAgent.generate(
      `Check this paid endpoint before paying it, and tell me the price and whether you would pay it: ${url}`,
    );
    console.log(result.text);
    return;
  }

  // No LLM key in this environment, so the agent cannot run. Run the tool
  // itself instead — the exact component the agent calls — print its raw
  // result, and state the verdict the agent's instructions produce from it.
  console.log('No OPENAI_API_KEY set, so the agent cannot run. Running the check-x402-endpoint tool directly instead:\n');
  const result = await runCheck402({ url }, { allowLocal });
  console.log(JSON.stringify(result, null, 2));
  if (result.fixes === 0) {
    const prices = result.usdcAmounts.map((a) => `${Number(a) / 1_000_000} USDC`).join(', ');
    console.log(
      `\nVerdict per the agent's instructions: fixes is 0, price asked: ${prices || 'see findings'} — this is the payable case. Nothing was paid.`,
    );
  } else if (result.fixes !== null) {
    console.log(
      `\nVerdict per the agent's instructions: fixes is ${result.fixes} (> 0) — the agent will not pay. Nothing was paid.`,
    );
  } else {
    console.log(
      `\nVerdict per the agent's instructions: the check itself failed (${result.error ?? 'unknown error'}) — the agent will not pay. Nothing was paid.`,
    );
  }
}

await main();

import { Agent } from '@mastra/core/agent';
import { check402 } from './tool.ts';

export const MODEL = process.env.MODEL ?? 'google/gemini-3.5-flash-lite';

export const buyer = new Agent({
  id: 'careful-buyer',
  name: 'Careful API buyer',
  instructions: [
    'You decide whether to buy calls to x402 paid endpoints. You never pay or sign anything yourself.',
    'Before any payment, run the check_x402_endpoint tool on the URL.',
    'Rule: do not pay when fixes > 0. Do not pay either when fixes is null (the check was refused or failed).',
    'Answer in a few lines: "price: ..." (network, asset and amount from the price findings, USDC amounts have 6 decimals),',
    '"fixes: N", the fix findings if any, and "decision: will pay" or "decision: will not pay" with the reason.',
  ].join('\n'),
  model: MODEL,
  tools: { check402 },
});

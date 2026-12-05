import { createTool } from '@mastra/core/tools';
import { runCheck402 } from '@agent402-dev/ai-sdk-tools';
import { z } from 'zod';

// One request to the endpoint, without a payment header. Nothing is signed or paid and no key is read.
// runCheck402 never throws: a refused URL (not https) or a failed request comes back as `error`, with fixes: null.
// allowLocal lets the check reach http://127.0.0.1 and http://localhost, for the local broken-402 server below;
// every other URL must still be a public https URL.
export const check402 = createTool({
  id: 'check_x402_endpoint',
  description:
    'Check an x402 paid endpoint before paying it. Sends one request without a payment header and returns ' +
    '{ fixes, findings, usdcAmounts, error, signedOrPaid }: fixes is the number of problems a paying client would hit ' +
    '(null with an error when the URL was refused or the request failed), findings are { level: fix | note | ok, code, message }, ' +
    'usdcAmounts are the USDC amounts the endpoint asks, in base units (6 decimals). Nothing is signed or paid. Do not pay when fixes > 0.',
  inputSchema: z.object({ url: z.string().describe('The https URL of the paid x402 endpoint') }),
  execute: async ({ url }) => runCheck402({ url }, { allowLocal: true }),
});

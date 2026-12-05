// Usage: npm start -- https://<x402 endpoint>
import { buyer } from './agent.ts';

const url = process.argv[2];
if (!url) {
  console.error('usage: npm start -- <x402 endpoint url>');
  process.exit(1);
}

const result = await buyer.generate(`Check the x402 endpoint ${url}. Would you pay it?`, { maxSteps: 3 });
console.log(result.text);

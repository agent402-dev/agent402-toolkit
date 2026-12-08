#!/usr/bin/env node
// Vercel AI SDK agent that buys a job with an Agent402 Bond v2 seller bond through the real `@agent402-dev/pay-mcp`
// tools, over MCP, on a local mainnet fork (Surfpool). Two scenes, both driven by the model:
//   1. the seller never delivers: the agent gets its deposit plus the seller's bond back after deliver_by + grace;
//   2. the seller delivers: the agent checks the work against the on-chain output hash, accepts and pays the balance.
// Nothing touches mainnet: the demo seller, the wallets and the fork clock are local, and the harness refuses any RPC
// that is not on this machine.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, jsonSchema, stepCountIs, tool, type ModelMessage } from 'ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DEMO = 'packages/pay-mcp/examples/bond-v2-demo/demo.ts';
const SELLER = `http://127.0.0.1:${process.env.BOND_DEMO_PORT ?? '8791'}`;
const RPC = process.env.BOND_RPC ?? 'http://127.0.0.1:8899';
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const MODEL_BASE_URL = process.env.MODEL_BASE_URL ?? 'http://127.0.0.1:8105/v1';
const MODEL_ID = process.env.MODEL_ID ?? 'qwen3-4b-instruct-2507';

if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):/.test(RPC)) {
  console.error(`refusing RPC ${RPC}: this example only runs against a local fork`);
  process.exit(1);
}

function log(s: string) { console.log(s); }

// --- the demo seller + the buyer's throwaway wallet (the demo's own `--serve` mode) -------------------------------
function startDemo(): Promise<{ demo: ChildProcessWithoutNullStreams; config: any }> {
  return new Promise((ok, ko) => {
    const demo = spawn('npx', ['tsx', DEMO, '--serve'], { cwd: REPO_ROOT, env: process.env }) as ChildProcessWithoutNullStreams;
    let out = '';
    const timer = setTimeout(() => ko(new Error('the demo seller did not print its MCP config within 180 s')), 180_000);
    demo.stdout.on('data', (b: Buffer) => {
      const s = b.toString();
      out += s;
      process.stdout.write(s.replace(/^/gm, '  [demo] '));
      const m = out.match(/MCP server config \(stdio\) for your agent framework: (.+)/);
      if (m) {
        const path = m[1].trim();
        clearTimeout(timer);
        try { ok({ demo, config: JSON.parse(readFileSync(path, 'utf8')) }); }
        catch (e) { ko(e as Error); }
      }
    });
    demo.stderr.on('data', (b: Buffer) => process.stderr.write(b.toString().replace(/^/gm, '  [demo!] ')));
    demo.on('exit', (c) => { clearTimeout(timer); ko(new Error(`the demo seller exited (code ${c})`)); });
  });
}

// --- buyer USDC, read on the fork from the throwaway key the demo handed to the MCP server ------------------------
function usdcReader(keyPath: string) {
  const conn = new Connection(RPC, 'confirmed');
  const buyer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, 'utf8')) as number[]));
  const ata = getAssociatedTokenAddressSync(USDC, buyer.publicKey);
  return async () => Number((await conn.getTokenAccountBalance(ata)).value.uiAmountString);
}

// --- the MCP tools, handed to the model as Vercel AI SDK tools ---------------------------------------------------
async function mcpTools(cfg: any, trace: string[]) {
  const server = cfg.mcpServers['agent402-pay'];
  const transport = new StdioClientTransport({
    command: server.command,
    args: server.args,
    // Local fork only: this MCP host has no elicitation form, so the purchase confirmation is pre-answered above 3 USD,
    // exactly as the demo README allows (X402_BOND_MAX_USD stays 3 in the demo's own env).
    env: { ...(process.env as Record<string, string>), ...server.env, X402_BOND_CONFIRM_ABOVE_USD: '3' },
  });
  const client = new Client({ name: 'vercel-ai-sdk-bond-agent', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  // only the Bond v2 tools the deal needs: a smaller tool set is easier for a local model to drive, and the
  // x402 payment tools have nothing to do here
  const { tools } = await client.listTools().then((r) => ({ tools: r.tools.filter((t) => t.name.startsWith('bond_v2_')) }));
  const entries = tools.map((t) => [
    t.name,
    tool({
      description: t.description ?? t.name,
      inputSchema: jsonSchema(t.inputSchema as any),
      execute: async (args: any) => {
        const r: any = await client.callTool({ name: t.name, arguments: args });
        const text = (r.content ?? [])
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text)
          .join('\n');
        trace.push(`${t.name}(${JSON.stringify(args ?? {})}) -> ${text}`);
        log(`  [tool] ${t.name} ${JSON.stringify(args ?? {})}`);
        return text;
      },
    }),
  ]);
  return { client, transport, tools: Object.fromEntries(entries) as Record<string, any>, names: tools.map((t) => t.name) };
}

async function advanceFork(candidates: string[]): Promise<string | null> {
  for (const deal of candidates) {
    const res = await fetch(`${SELLER}/fork/advance`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deal }) });
    if (res.ok) { log(`  [harness] fork clock moved past deliver_by + grace for deal ${deal}`); return deal; }
  }
  return null;
}

const SYSTEM = [
  'You are a buyer agent that purchases work from a seller under an Agent402 Bond v2 deal, using the pay-mcp tools.',
  'Always follow this order and call the tools yourself; never claim a step you did not call:',
  '1. bond_v2_quote with the seller url, read the price, buyer deposit, seller bond and deadlines.',
  '2. bond_v2_start with the same url and the job input you were given, exactly as given.',
  '3. bond_v2_result with the url and the deal address returned by bond_v2_start.',
  '4. If the result is "verified": bond_v2_accept, then bond_v2_settle. If it is anything else, do not accept.',
  '5. When asked to settle after the deadline, call bond_v2_settle with the deal address.',
  'Amounts are USDC base units: 1,000,000 = 1 USDC. Report the buyer balances you were told, and every deal address and transaction signature you see.',
  'Answer in a few short lines: what you called, what came back, and the USDC numbers.',
].join('\n');

async function main() {
  const { demo, config } = await startDemo();
  const keyPath: string = config.mcpServers['agent402-pay'].env.X402_KEYPAIR_PATH;
  const balance = usdcReader(keyPath);
  const provider = createOpenAICompatible({ name: 'local', baseURL: MODEL_BASE_URL, apiKey: process.env.MODEL_API_KEY ?? 'local' });
  const model = provider(MODEL_ID);
  const { client, transport, tools, names } = await mcpTools(config, []);
  log(`MCP tools offered to ${MODEL_ID}: ${names.join(', ')}`);

  const trace: string[] = [];
  const ask = async (messages: ModelMessage[]) => {
    const r = await generateText({ model, system: SYSTEM, messages, tools, stopWhen: stepCountIs(16), temperature: 0 });
    log(`\n[agent] ${r.text.trim()}\n`);
    return r;
  };

  try {
    // Scene 1: the seller never delivers.
    log('\n== scene 1: the seller does not deliver');
    const before1 = await balance();
    log(`  [harness] buyer USDC before open: ${before1}`);
    const msgs: ModelMessage[] = [{
      role: 'user',
      content: `Buy from ${SELLER} with the job input "Agent402 demo: no-deliver". Your buyer USDC balance before the open is ${before1}. ` +
        'Quote, start, then check the result. After the check, tell me the deal address and the buyer balance you expect after the open (deposit locked).',
    }];
    const r1 = await ask(msgs);
    msgs.push(...r1.response.messages);
    const afterOpen = await balance();
    log(`  [harness] buyer USDC after open: ${afterOpen}`);

    const deals = [...new Set(`${r1.text}\n${trace.join('\n')}`.match(/[1-9A-HJ-NP-Za-km-z]{43,44}/g) ?? [])];
    const advanced = await advanceFork(deals);
    if (!advanced) throw new Error('no deal address to advance the fork clock for');

    msgs.push({ role: 'user', content: `The local fork clock is now past deliver_by + grace for deal ${advanced}. Call bond_v2_settle with that deal and report what the program decided and the buyer balance after settlement.` });
    await ask(msgs);
    const afterSettle = await balance();
    log(`  [harness] buyer USDC after settle: ${afterSettle} (net ${(afterSettle - before1).toFixed(2)} USDC)`);
    if (Math.abs(afterOpen - (before1 - 0.2)) > 1e-9) throw new Error(`open locked ${(before1 - afterOpen).toFixed(2)} USDC, expected 0.2`);
    if (Math.abs(afterSettle - (before1 + 0.5)) > 1e-9) throw new Error(`settle net ${(afterSettle - before1).toFixed(2)} USDC, expected +0.5`);
    log('  [harness] scene 1 checks passed: -0.2 at open, +0.7 at settle, net +0.5 USDC');

    // Scene 2: the seller delivers.
    log('\n== scene 2: the seller delivers');
    const before2 = await balance();
    log(`  [harness] buyer USDC before open: ${before2}`);
    const r2 = await ask([{
      role: 'user',
      content: `Buy from ${SELLER} with the job input "Agent402 demo: delivered". Your buyer USDC balance before the open is ${before2}. ` +
        'Quote, start, check the result; if the work verifies, accept it and settle. Report every tool result and the buyer balance after settlement.',
    }]);
    const after2 = await balance();
    log(`  [harness] buyer USDC after settlement: ${after2} (net ${(after2 - before2).toFixed(2)} USDC)`);
    if (Math.abs(after2 - (before2 - 2.5)) > 1e-9) throw new Error(`scene 2 net ${(after2 - before2).toFixed(2)} USDC, expected -2.5`);
    log('  [harness] scene 2 check passed: buyer net -2.5 USDC, seller paid 2.5 USDC');
    log(`\n[agent] last answer: ${r2.text.trim()}`);
    log('\nall checks passed');
  } finally {
    await client.close().catch(() => {});
    transport.close().catch(() => {});
    await fetch(`${SELLER}/stop`, { method: 'POST' }).catch(() => {});
    demo.kill('SIGTERM');
  }
}

main().catch((e) => { console.error(`\nFAILED: ${e.message}`); process.exit(1); });

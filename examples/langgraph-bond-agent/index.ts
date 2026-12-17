import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage } from '@langchain/core/messages';
import { createBondAgent, bondV2ToolSchemas, BondAgentState } from './agent.js';

const [configFile, buyerAddress] = process.argv.slice(2);
assert(
  configFile && buyerAddress,
  'Pass the MCP config path and the demo buyer public address printed by demo.ts --serve',
);

const configDir = dirname(realpathSync(configFile));
assert.equal(dirname(configDir), realpathSync(tmpdir()));
assert.match(basename(configDir), /^bond-v2-demo-/);

const { command, args, env } = JSON.parse(readFileSync(configFile, 'utf8')).mcpServers['agent402-pay'];
const root = fileURLToPath(new URL('../../', import.meta.url));
assert.equal(command, 'npx');
assert.deepEqual(args, ['tsx', join(root, 'packages/pay-mcp/src/server.ts')]);
assert.equal(realpathSync(env.X402_KEYPAIR_PATH), join(configDir, 'buyer.json'));
assert.equal(env.X402_HISTORY_PATH, join(configDir, 'history.jsonl'));

function localHttp(value: string): URL {
  const url = new URL(value);
  assert(
    url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname),
    'This example only accepts loopback HTTP endpoints',
  );
  assert(!url.username && !url.password && !url.search && !url.hash);
  return url;
}

const seller = localHttp('http://' + env.X402_ALLOWED_DOMAINS).origin;
const rpc = new Connection(localHttp(env.X402_RPC_URL).href, 'confirmed');
const mint = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const buyerToken = getAssociatedTokenAddressSync(mint, new PublicKey(buyerAddress));

async function balance(): Promise<bigint> {
  const { value } = await rpc.getTokenAccountBalance(buyerToken);
  assert.equal(value.decimals, 6);
  return BigInt(value.amount);
}

const usdc = (amount: bigint): string => (Number(amount) / 1e6).toFixed(6);

const modelName = process.env.MODEL ?? 'gpt-4o';
const model = new ChatOpenAI({
  model: modelName,
  temperature: 0,
  maxRetries: 0,
  apiKey: process.env.OPENAI_API_KEY,
});

const client = new Client({ name: 'langgraph-bond-agent', version: '1.0.0' });
const transport = new StdioClientTransport({
  command,
  args,
  cwd: root,
  env: { ...env, X402_BOND_CONFIRM_ABOVE_USD: '3' },
});

/** Convert MCP tool schemas to LangChain tool format */
function createMCPTools(mcpTools: any[]) {
  const tools: Record<string, any> = {};

  for (const spec of mcpTools) {
    const name = spec.name;
    if (!bondV2ToolSchemas[name as keyof typeof bondV2ToolSchemas]) continue;

    const toolSchema = bondV2ToolSchemas[name as keyof typeof bondV2ToolSchemas];
    tools[name] = {
      name: toolSchema.name,
      description: toolSchema.description,
      schema: toolSchema.schema,
      invoke: async (args: any) => {
        const response = await client.callTool({ name, arguments: args });
        if (response.isError) {
          const content = (response.content as any[])?.[0];
          const errorText = content && typeof content === 'object' && 'text' in content ? content.text : String(content);
          console.log('MCP error:', errorText);
          return { error: errorText, deal: args.deal };
        }
        const content = (response.content as any[])?.[0];
        const resultText = content && typeof content === 'object' && 'text' in content ? content.text : String(content);
        return JSON.parse(resultText);
      },
    };
  }

  return tools;
}

/** Run a single scene (missed delivery or normal delivery) */
async function runScene(jobInput: string, mcpTools: any[], initialBalance: bigint): Promise<{ netChange: bigint; observed: string[] }> {
  const isMissedDelivery = jobInput === 'no-deliver';
  const sceneName = isMissedDelivery ? 'MISSED DELIVERY (Claim Seller Bond)' : 'NORMAL DELIVERY (Verify & Accept)';

  console.log('\n' + '='.repeat(60));
  console.log(`RUN: ${sceneName}`);
  console.log('='.repeat(60));
  console.log(`Job input: "${jobInput}" | Buyer starting balance: ${usdc(initialBalance)} USDC`);

  const tools = createMCPTools(mcpTools);
  const availableTools = Object.keys(tools);
  console.log('Available tools:', availableTools.join(', '));

  // Verify required tools are present
  const requiredTools = ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle'];
  for (const required of requiredTools) {
    assert(availableTools.includes(required), `Missing required tool: ${required}`);
  }

  const agent = createBondAgent(model, tools, seller, jobInput, isMissedDelivery, initialBalance);

  // Initial state
  const initialState: BondAgentState = {
    messages: [new HumanMessage(`Buy exactly one job from ${seller} using input "${jobInput}". ${isMissedDelivery ? 'The seller will not deliver; after the clock advances, settle to claim your deposit plus the seller bond.' : 'Wait for delivery, verify the result, accept, and settle.'}`)],
    sellerUrl: seller,
    jobInput,
    dealAddress: null,
    currentToolCall: null,
    observed: [],
    balances: { before: initialBalance, current: initialBalance, net: 0n },
    isMissedDelivery,
    completed: false,
    error: null,
  };

  // Track deal address for fork advancement
  let dealAddress: string | null = null;
  let lastDealAddress: string | null = null;

  // Run the agent with a step limit
  const maxSteps = 20;
  let step = 0;
  let state = initialState;

  while (step < maxSteps && !state.completed && !state.error) {
    step++;
    console.log(`\n--- Step ${step} ---`);

    const result = await agent.invoke(state);
    state = result as BondAgentState;

    // Check if deal was opened
    if (state.dealAddress && state.dealAddress !== lastDealAddress) {
      dealAddress = state.dealAddress;
      lastDealAddress = state.dealAddress;
      console.log(`\n[Harness] Deal opened: ${dealAddress}`);

      // For missed delivery, advance the fork clock
      if (isMissedDelivery && dealAddress) {
        console.log('[Harness] Advancing fork clock past deliver_by + grace...');
        const advanceResponse = await fetch(seller + '/fork/advance', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ deal: dealAddress }),
        });
        assert(advanceResponse.ok, 'Could not advance the local fork clock');
        const clockData = await advanceResponse.json();
        console.log('[Harness] Fork advanced:', JSON.stringify(clockData, null, 2));
        assert(BigInt(clockData.clock) > BigInt(clockData.markDeadline), 'Fork clock did not pass mark deadline');
      }
    }

    // Print balance changes
    if (state.balances.current !== state.balances.before) {
      console.log(`[Harness] Buyer balance: ${usdc(state.balances.current)} USDC | Net change: ${usdc(state.balances.net)} USDC`);
    }
  }

  // Verify completion
  assert(state.completed, `Model did not complete the scene within ${maxSteps} steps`);

  // Verify expected tool results were observed
  const expected = ['bond_v2_quote:ok', 'bond_v2_start:opened', 'bond_v2_settle:done'];
  if (!isMissedDelivery) {
    expected.push('bond_v2_result:verified', 'bond_v2_accept:accepted');
  }

  for (const item of expected) {
    assert(state.observed.includes(item), `Missing observed tool result: ${item}. Observed: ${state.observed.join(', ')}`);
  }

  // Final balance check
  const finalBalance = await balance();
  const netChange = finalBalance - initialBalance;
  const expectedNetChange = isMissedDelivery ? 500000n : -2500000n; // +0.5 USDC or -2.5 USDC
  assert.equal(netChange, expectedNetChange, `Expected net change ${usdc(expectedNetChange)} USDC, got ${usdc(netChange)} USDC`);

  // Verify deal is closed
  if (dealAddress) {
    const dealInfo = await rpc.getAccountInfo(new PublicKey(dealAddress));
    assert(dealInfo === null, 'Deal account must be closed after settlement');
    console.log('[Harness] Deal account closed (rent returned)');
  }

  console.log(`\n✓ ${sceneName} completed successfully`);
  console.log(`  Verified buyer net change: ${usdc(netChange)} USDC`);
  console.log(`  Observed tool results: ${state.observed.join(', ')}`);

  return { netChange, observed: state.observed };
}

async function main() {
  try {
    await client.connect(transport);
    const { tools: mcpTools } = await client.listTools();
    console.log(`LangGraph | Model: ${modelName} | Local RPC: ${rpc.rpcEndpoint}`);

    const startingBalance = await balance();
    console.log(`\nInitial buyer balance: ${usdc(startingBalance)} USDC`);

    // Run 1: Missed Delivery (Claim Seller Bond)
    const run1 = await runScene('no-deliver', mcpTools, startingBalance);

    // Run 2: Normal Delivery (Verify & Accept)
    // Note: The demo seller reuses the same wallets, so the balance carries over
    const run2 = await runScene('hello bond', mcpTools, startingBalance + run1.netChange);

    console.log('\n' + '='.repeat(60));
    console.log('ALL SCENES COMPLETED SUCCESSFULLY');
    console.log('='.repeat(60));
    console.log(`Run 1 (no-deliver):  net ${usdc(run1.netChange)} USDC`);
    console.log(`Run 2 (hello bond):  net ${usdc(run2.netChange)} USDC`);
    console.log(`Total net change:      ${usdc(run1.netChange + run2.netChange)} USDC`);

  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
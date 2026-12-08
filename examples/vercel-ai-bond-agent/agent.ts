/**
 * Vercel AI SDK agent that buys a bonded job through the Agent402 Bond v2
 * MCP tools (`@agent402-dev/pay-mcp`) on a local Surfpool mainnet fork.
 *
 * Two scenes against one `demo.ts --serve` session:
 *   1. Seller does not deliver -> after the fork clock passes
 *      deliver_by + grace, the agent settles and gets its deposit plus the
 *      seller's bond back (buyer -0.2 at open, +0.7 at settle).
 *   2. Seller delivers -> agent verifies the result, accepts, settles
 *      (buyer net -2.5).
 *
 * Local fork only: throwaway wallets, no real funds. The MCP config printed
 * by `demo.ts --serve` is passed in unchanged except
 * X402_BOND_CONFIRM_ABOVE_USD=3, because this framework's MCP client has no
 * elicitation UI (allowed for the local fork, see the demo README).
 *
 * Usage:
 *   GOOGLE_GENERATIVE_AI_API_KEY=... MCP_CONFIG=/tmp/bond-v2-demo-XXXX/mcp-config.json npm start
 */
import { readFileSync } from "node:fs";
import { generateText, stepCountIs, type ModelMessage } from "ai";
import { google } from "@ai-sdk/google";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const SELLER_URL = process.env.SELLER_URL ?? "http://127.0.0.1:8791";
const MODEL = process.env.MODEL ?? "gemini-3.5-flash-lite";
const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

const configPath = process.env.MCP_CONFIG ?? process.argv[2];
if (!configPath) {
  console.error("Set MCP_CONFIG to the mcp-config.json path printed by demo.ts --serve");
  process.exit(1);
}
const printed = JSON.parse(readFileSync(configPath, "utf8")).mcpServers["agent402-pay"];
const env = { ...printed.env, X402_BOND_CONFIRM_ABOVE_USD: "3" };
const rpcUrl: string = env.X402_RPC_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(rpcUrl)) {
  throw new Error(`Refusing non-local RPC: ${rpcUrl}`);
}

const buyer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(env.X402_KEYPAIR_PATH, "utf8"))),
);
const connection = new Connection(rpcUrl, "confirmed");

async function buyerUsdc(): Promise<number> {
  const accounts = await connection.getParsedTokenAccountsByOwner(buyer.publicKey, {
    mint: USDC_MINT,
  });
  return accounts.value.reduce(
    (sum, a) => sum + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0),
    0,
  );
}

const mcp = await createMCPClient({
  transport: new StdioMCPTransport({
    command: printed.command,
    args: printed.args,
    env,
  }),
});
const tools = await mcp.tools();
console.log(`framework: Vercel AI SDK | model: ${MODEL} | buyer: ${buyer.publicKey.toBase58()}`);
console.log(`tools: ${Object.keys(tools).join(", ")}`);

let lastOpenedDeal: string | undefined;

async function runAgent(messages: ModelMessage[]): Promise<ModelMessage[]> {
  const result = await generateText({
    model: google(MODEL),
    instructions:
      "You are a buyer agent. Use the bond_v2_* tools exactly as instructed, one step at a time. " +
      "Report tool results faithfully; never invent addresses, balances or outcomes.",
    tools,
    stopWhen: stepCountIs(12),
    messages,
    onStepFinish: ({ toolCalls, toolResults, text }) => {
      for (const call of toolCalls) {
        console.log(`  -> ${call.toolName}(${JSON.stringify(call.input)})`);
      }
      for (const r of toolResults) {
        console.log(`  <- ${r.toolName}: ${JSON.stringify(r.output).slice(0, 400)}`);
        if (r.toolName === "bond_v2_start") {
          const m = JSON.stringify(r.output).match(/deal[^A-Za-z0-9]{1,8}([1-9A-HJ-NP-Za-km-z]{32,44})/);
          if (m) lastOpenedDeal = m[1];
        }
      }
      if (text.trim()) console.log(`agent: ${text.trim()}`);
    },
  });
  return [...messages, ...result.response.messages];
}

// ---- Scene 1: seller does not deliver -------------------------------------
console.log("\n=== Scene 1: seller does not deliver ===");
const before1 = await buyerUsdc();
console.log(`buyer USDC before: ${before1}`);
let messages = await runAgent([
  {
    role: "user",
    content:
      `Quote the bonded job at ${SELLER_URL} with bond_v2_quote, then open it with bond_v2_start ` +
      `using the job input "no-deliver". Report the deal address from bond_v2_start.`,
  },
]);
if (!lastOpenedDeal) throw new Error("agent did not open a deal in scene 1");
const deal1 = lastOpenedDeal;
console.log(`buyer USDC after open: ${await buyerUsdc()} (expected ${before1 - 0.2})`);

// Harness moves the fork clock past deliver_by + grace (mainnet: ~65 min wait).
const advance = await fetch(`${SELLER_URL}/fork/advance`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ deal: deal1 }),
});
console.log(`harness: POST /fork/advance -> ${advance.status} ${await advance.text()}`);

messages = await runAgent([
  ...messages,
  {
    role: "user",
    content:
      `The delivery deadline and grace period have now passed and the seller delivered nothing. ` +
      `Call bond_v2_settle for deal ${deal1} and report the outcome.`,
  },
]);
const after1 = await buyerUsdc();
console.log(`buyer USDC after settle: ${after1} (expected ${before1 + 0.5} net: -0.2 open, +0.7 settle)`);

// ---- Scene 2: seller delivers ---------------------------------------------
console.log("\n=== Scene 2: seller delivers ===");
const before2 = await buyerUsdc();
console.log(`buyer USDC before: ${before2}`);
messages = await runAgent([
  {
    role: "user",
    content:
      `Quote the bonded job at ${SELLER_URL} with bond_v2_quote, then open it with bond_v2_start ` +
      `using the job input "hello bond". Then call bond_v2_result for the deal to verify the ` +
      `delivered work, bond_v2_accept to accept it, and finally bond_v2_settle to close the deal. ` +
      `Report each result.`,
  },
]);
const after2 = await buyerUsdc();
console.log(`buyer USDC after: ${after2} (expected ${before2 - 2.5} net)`);

await mcp.close();
const ok1 = Math.abs(after1 - (before1 + 0.5)) < 1e-6;
const ok2 = Math.abs(after2 - (before2 - 2.5)) < 1e-6;
console.log(`\nscene 1 (no delivery, deposit + bond back): ${ok1 ? "PASS" : "FAIL"}`);
console.log(`scene 2 (delivered, seller paid): ${ok2 ? "PASS" : "FAIL"}`);
process.exit(ok1 && ok2 ? 0 : 1);

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertAddress } from "./buyer-tools.js";
import { advanceFork } from "./fork.js";
import { loadPayMcp } from "./mcp-config.js";
import { connectPayMcp } from "./mcp-client.js";
import { openAiCompatibleModel } from "./model.js";
import { formatMicro, parseUsdcMicro } from "./money.js";
import { readUsdcMicro, waitDealClosed } from "./rpc.js";
import { runFreeScene } from "./free.js";
import { runScene } from "./scene.js";
import type { SceneName } from "./buyer-tools.js";

const root = fileURLToPath(new URL("..", import.meta.url));

function loadDotEnv(): void {
  let text: string;
  try {
    text = readFileSync(resolve(root, ".env"), "utf8");
  } catch {
    return;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function usage(): void {
  console.error("Usage: npm run demo -- <mcp-config.json>");
  console.error("   or: BOND_MCP_CONFIG=<mcp-config.json> npm run demo");
  console.error("Env: OPENAI_API_KEY (required), BOND_AGENT_MODEL, OPENAI_BASE_URL for a local server.");
  console.error("The default offers all five bond_v2 tools and lets the model choose. --gated restores the per-phase tool list.");
}

async function main(): Promise<void> {
  loadDotEnv();
  const gated = process.argv.includes("--gated") || process.env.BOND_AGENT_GATED === "1";
  const configPath = process.argv.slice(2).find((arg) => !arg.startsWith("--")) || process.env.BOND_MCP_CONFIG;
  if (!configPath) {
    usage();
    process.exitCode = 2;
    return;
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error("OPENAI_API_KEY is not set. For a local OpenAI-compatible server, set it to any non-empty value and set OPENAI_BASE_URL.");
    process.exitCode = 2;
    return;
  }
  const modelName = process.env.BOND_AGENT_MODEL || "gpt-4o-mini";
  const launch = loadPayMcp(readFileSync(configPath, "utf8"));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies: Record<string, string>;
  };
  const model = openAiCompatibleModel({
    model: modelName,
    apiKey,
    baseURL: process.env.OPENAI_BASE_URL || undefined,
  });
  console.log("langchain-bond-agent");
  console.log(`node ${process.version}`);
  console.log(`@langchain/langgraph ${pkg.dependencies["@langchain/langgraph"]} | @langchain/openai ${pkg.dependencies["@langchain/openai"]} | @langchain/core ${pkg.dependencies["@langchain/core"]}`);
  console.log(`model ${model.id}`);
  console.log(`seller ${launch.sellerUrl}`);
  console.log(`rpc ${launch.rpcUrl}`);
  console.log(gated ? "mode: gated (one expected tool per phase)" : "mode: free (all five bond_v2 tools, the model chooses)");
  console.log("buyer key: temp file printed by demo.ts --serve (not copied)");

  const mcp = await connectPayMcp(launch);
  try {
    const status = await mcp.call("wallet_status", {});
    const buyer = assertAddress(status.address, "buyer");
    const balances = status.balances as { USDC?: unknown } | null;
    if (!balances || typeof balances.USDC !== "string") throw new Error("wallet_status returned no USDC balance");
    const stated = parseUsdcMicro(balances.USDC);
    const chain = await readUsdcMicro(launch.rpcUrl, buyer);
    if (stated !== chain) {
      throw new Error(`wallet_status USDC ${formatMicro(stated)} does not match the fork ${formatMicro(chain)}`);
    }
    const bond = status.bond as { confirmAboveUsd?: unknown; maxUsdPerDeal?: unknown } | null;
    const confirm = bond && typeof bond === "object" ? Number(bond.confirmAboveUsd) : NaN;
    if (confirm !== 3) {
      throw new Error(`bond confirmAboveUsd is ${String(bond && typeof bond === "object" ? bond.confirmAboveUsd : "unset")}, expected 3 on this local fork`);
    }
    console.log(`wallet_status buyer ${buyer} USDC ${balances.USDC} confirmAboveUsd ${confirm} maxUsdPerDeal ${bond?.maxUsdPerDeal ?? "?"}`);

    const scenes: SceneName[] = ["no-deliver", "delivered"];
    for (const scene of scenes) {
      console.log(`\n== ${scene}`);
      const ports = {
        scene,
        sellerUrl: launch.sellerUrl,
        buyerOwner: buyer,
        model,
        callTool: (name: string, args: Record<string, unknown>) => mcp.call(name, args),
        readMicro: (owner: string) => readUsdcMicro(launch.rpcUrl, owner),
        dealClosed: (deal: string) => waitDealClosed(launch.rpcUrl, deal),
        advance: (deal: string) => advanceFork(launch.sellerUrl, deal),
        onLine: (line: string) => console.log(line),
      };
      if (gated) await runScene(ports);
      else await runFreeScene(ports);
    }
    console.log("\nboth scenes passed");
  } finally {
    await mcp.close();
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});

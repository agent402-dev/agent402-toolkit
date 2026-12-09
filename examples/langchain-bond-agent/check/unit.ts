import assert from "node:assert/strict";
import { advanceFork } from "../src/fork.js";
import { isLoopbackUrl } from "../src/loopback.js";
import { loadPayMcp } from "../src/mcp-config.js";
import { expectDelta, formatMicro, formatSigned, parseUsdcMicro } from "../src/money.js";
import { assertAddress, rejectCall, sameSellerUrl, urlGuard } from "../src/buyer-tools.js";

const SELLER = "9CZtaY6vaZW5qd8EEzJPcsQTGgP7b4yLDRwdRgWMntsu";
const DEAL = "8ovA98XzvJEhdcR1vqde81Y4zFSJXoYQGUFJt92ZfnWQ";

function config(overrides: { rpc?: string; domain?: string; command?: string; key?: string } = {}): string {
  return JSON.stringify({
    mcpServers: {
      "agent402-pay": {
        command: overrides.command ?? "npx",
        args: ["tsx", "/repo/packages/pay-mcp/src/server.ts"],
        env: {
          X402_BOND_SELLERS: SELLER,
          X402_BOND_MAX_USD: "3",
          X402_MAX_USD_PER_DAY: "5",
          X402_ALLOWED_DOMAINS: overrides.domain ?? "127.0.0.1:8791",
          X402_BOND_V2_PROGRAM: "Dpvdw53zwFbNhNp4KiTBXS1SNge467M8frtHn2Gr36Ev",
          X402_KEYPAIR_PATH: overrides.key ?? "/tmp/bond-v2-demo-abc/buyer.json",
          X402_RPC_URL: overrides.rpc ?? "http://127.0.0.1:8899",
          X402_HISTORY_PATH: "/tmp/bond-v2-demo-abc/history.jsonl",
        },
      },
    },
  });
}

export async function runUnit(): Promise<void> {
  assert.equal(isLoopbackUrl("http://127.0.0.1:8899"), true);
  assert.equal(isLoopbackUrl("http://localhost:8791"), true);
  assert.equal(isLoopbackUrl("http://[::1]:8899"), true);
  assert.equal(isLoopbackUrl("http://127.0.0.1.evil.com"), false);
  assert.equal(isLoopbackUrl("http://10.0.0.1:8899"), false);
  assert.equal(isLoopbackUrl("https://api.mainnet-beta.solana.com"), false);
  assert.equal(isLoopbackUrl("http://user:pass@127.0.0.1:8899"), false);
  assert.equal(isLoopbackUrl("not a url"), false);

  assert.equal(parseUsdcMicro("5 USDC"), 5_000_000n);
  assert.equal(parseUsdcMicro("4.8 USDC"), 4_800_000n);
  assert.equal(parseUsdcMicro("4.800000 USDC"), 4_800_000n);
  assert.equal(formatMicro(4_800_000n), "4.800000");
  assert.equal(formatSigned(-200_000n), "-0.200000");
  assert.equal(formatSigned(700_000n), "+0.700000");
  assert.equal(formatSigned(0n), "0.000000");
  assert.throws(() => parseUsdcMicro("4.8000001 USDC"), /more than 6 decimals/);
  assert.throws(() => parseUsdcMicro("5"), /not a USDC amount/);
  assert.throws(() => expectDelta("open", 5_000_000n, 4_900_000n, -200_000n), /expected -0\.200000/);

  const launch = loadPayMcp(config());
  assert.equal(launch.command, "npx");
  assert.deepEqual(launch.args, ["tsx", "/repo/packages/pay-mcp/src/server.ts"]);
  assert.equal(launch.env.X402_BOND_CONFIRM_ABOVE_USD, "3");
  assert.equal(launch.env.X402_BOND_MAX_USD, "3");
  assert.equal(launch.env.X402_KEYPAIR_PATH, "/tmp/bond-v2-demo-abc/buyer.json");
  assert.equal(launch.env.X402_RPC_URL, "http://127.0.0.1:8899");
  assert.equal(launch.sellerUrl, "http://127.0.0.1:8791");
  assert.equal(launch.rpcUrl, "http://127.0.0.1:8899");
  assert.equal(Object.keys(launch.env).includes("OPENAI_API_KEY"), false);

  assert.throws(() => loadPayMcp(config({ rpc: "https://api.mainnet-beta.solana.com" })), /non-local RPC/);
  assert.throws(() => loadPayMcp(config({ domain: "seller.example" })), /not loopback/);
  assert.throws(() => loadPayMcp(config({ key: "buyer.json" })), /absolute temp path/);
  assert.throws(() => loadPayMcp(config({ command: "bash" })), /refusing MCP command/);
  assert.throws(() => loadPayMcp("{"), /not JSON/);

  assert.equal(assertAddress(DEAL, "deal"), DEAL);
  assert.throws(() => assertAddress("not-an-address", "deal"), /not base58/);
  assert.equal(rejectCall("no-deliver", "quote", { name: "bond_v2_start", args: { url: "http://127.0.0.1:8791" } }, {
    sellerUrl: "http://127.0.0.1:8791", deal: "", input: "no-deliver",
  }), "expected bond_v2_quote, got bond_v2_start");
  assert.equal(rejectCall("no-deliver", "start", {
    name: "bond_v2_start", args: { url: "https://seller.example", input: "no-deliver" },
  }, { sellerUrl: "http://127.0.0.1:8791", deal: "", input: "no-deliver" }), "url must be http://127.0.0.1:8791");
  assert.equal(rejectCall("delivered", "start", {
    name: "bond_v2_start", args: { url: "http://127.0.0.1:8791", input: "no-deliver" },
  }, { sellerUrl: "http://127.0.0.1:8791", deal: "", input: "Agent402 demo: delivered" }), "input must be \"Agent402 demo: delivered\"");
  assert.equal(rejectCall("no-deliver", "settle", {
    name: "bond_v2_settle", args: { deal: DEAL },
  }, { sellerUrl: "http://127.0.0.1:8791", deal: DEAL, input: "no-deliver" }), null);

  await assert.rejects(() => advanceFork("https://example.com", DEAL), /not the local fork/);

  assert.equal(sameSellerUrl("http://127.0.0.1:8791", "http://127.0.0.1:8791"), true);
  assert.equal(sameSellerUrl("http://127.0.0.1:8791", "http://127.0.0.1:8791/"), true);
  assert.equal(sameSellerUrl("http://127.0.0.1:8791", "https://seller.example"), false);
  assert.equal(urlGuard("http://127.0.0.1:8791", { deal: DEAL }), null);
  assert.equal(urlGuard("http://127.0.0.1:8791", { url: "http://127.0.0.1:8791" }), null);
  assert.match(urlGuard("http://127.0.0.1:8791", { url: "https://seller.example" }) ?? "", /not sent/);
}

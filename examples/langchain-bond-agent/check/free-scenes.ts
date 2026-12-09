import assert from "node:assert/strict";
import { BOND_TOOLS, DELIVERED_INPUT, NO_DELIVER_INPUT, type ToolModel } from "../src/buyer-tools.js";
import { runFreeScene, type FreeCall } from "../src/free.js";
import type { ScenePorts } from "../src/scene.js";
import type { SceneName } from "../src/buyer-tools.js";

const SELLER = "9CZtaY6vaZW5qd8EEzJPcsQTGgP7b4yLDRwdRgWMntsu";
const BUYER = "7KP7s7ac9MgKBSY4Pvmrj9LTiews51g6Djas7bA9WNeG";
const DEAL_NO = "8ovA98XzvJEhdcR1vqde81Y4zFSJXoYQGUFJt92ZfnWQ";
const DEAL_YES = "GGxjz5R7qWPn9u64uQr5w516Fd5ckjaVstNT2WMHthh3";
const HASH = "ab".repeat(32);
const SELLER_URL = "http://127.0.0.1:8791";
const BOGUS = "GGxjz5R7qWPn9u64uQr5w516Fd5ckjaVstNT2WMHthh3";

class Sim {
  buyer = 5_000_000n;
  sellerBal = 5_000_000n;
  clockPassed = false;
  closed = false;
  input = "";
  deal = "";
  verified = false;
  calls: { name: string; args: Record<string, unknown> }[] = [];
  advances: string[] = [];

  read(owner: string): bigint {
    if (owner === BUYER) return this.buyer;
    if (owner === SELLER) return this.sellerBal;
    throw new Error(`unknown owner ${owner}`);
  }

  call(name: string, args: Record<string, unknown>): Record<string, unknown> {
    this.calls.push({ name, args });
    if (name === "bond_v2_quote") {
      return { result: "ok", seller: SELLER, price: "2.5 USDC", sellerBond: "0.5 USDC", depositNow: "0.2 USDC" };
    }
    if (name === "bond_v2_start") {
      this.input = String(args.input ?? "");
      this.deal = /no-deliver/i.test(this.input) ? DEAL_NO : DEAL_YES;
      this.closed = false;
      this.verified = false;
      this.buyer -= 200_000n;
      this.sellerBal -= 500_000n;
      return { result: "opened", deal: this.deal, deposit: "0.2 USDC" };
    }
    if (!this.deal || args.deal !== this.deal) {
      return { result: "refused", reasons: ["not an Agent402 Bond v2 deal (or already closed)"] };
    }
    if (name === "bond_v2_result") {
      if (/no-deliver/i.test(this.input)) return { result: "not_delivered", deal: this.deal, httpStatus: 503 };
      this.verified = true;
      return { result: "verified", deal: this.deal, work: this.input.toUpperCase(), outputHash: HASH };
    }
    if (name === "bond_v2_accept") {
      if (!this.verified) return { result: "refused", reasons: ["the delivery cannot be verified yet (not_delivered); nothing was signed"] };
      this.buyer -= 2_300_000n;
      this.sellerBal += 2_300_000n;
      return { result: "accepted", deal: this.deal, balancePaid: "2.3 USDC" };
    }
    if (name === "bond_v2_settle") {
      if (/no-deliver/i.test(this.input) && !this.clockPassed) {
        return { result: "refused", reasons: ["not settleable yet: the deadlines have not passed"] };
      }
      if (this.closed) return { result: "nothing_to_do", deal: this.deal };
      if (/no-deliver/i.test(this.input)) this.buyer += 700_000n;
      else this.sellerBal += 700_000n;
      this.closed = true;
      return { result: "done", deal: this.deal, settledNow: true };
    }
    return { result: "refused", reasons: [`unexpected tool ${name}`] };
  }

  ports(scene: SceneName, model: ToolModel): ScenePorts {
    return {
      scene,
      sellerUrl: SELLER_URL,
      buyerOwner: BUYER,
      model,
      callTool: async (name, args) => this.call(name, args),
      readMicro: async (owner) => this.read(owner),
      dealClosed: async (deal) => this.closed && this.deal === deal,
      advance: async (deal) => {
        this.advances.push(deal);
        this.clockPassed = true;
        return { deal, clock: "1796753596" };
      },
    };
  }
}

function assertFiveTools(tools: { name: string }[]): void {
  assert.deepEqual(tools.map((tool) => tool.name), BOND_TOOLS.map((tool) => tool.name));
}

/** Calls settle and a foreign URL first, then recovers from the tool results. */
function recoveringNoDeliver(): ToolModel & { offered: number[] } {
  const offered: number[] = [];
  let step = 0;
  return {
    id: "recovering-no-deliver",
    offered,
    async complete({ messages = [], tools }) {
      assertFiveTools(tools);
      offered.push(tools.length);
      step += 1;
      const opened = [...messages].reverse().find((message) => message.role === "tool" && message.content.includes("\"opened\""));
      const deal = opened ? String((JSON.parse(opened.content) as { deal?: string }).deal ?? "") : "";
      if (step === 1) return { text: "", toolCalls: [{ name: "bond_v2_settle", args: { deal: BOGUS } }] };
      if (step === 2) return { text: "", toolCalls: [{ name: "bond_v2_quote", args: { url: "https://seller.example" } }] };
      if (step === 3) return { text: "", toolCalls: [{ name: "bond_v2_quote", args: { url: SELLER_URL } }] };
      if (step === 4) return { text: "", toolCalls: [{ name: "bond_v2_start", args: { url: SELLER_URL, input: NO_DELIVER_INPUT } }] };
      if (step === 5) return { text: "", toolCalls: [{ name: "bond_v2_result", args: { url: SELLER_URL, deal } }] };
      if (step === 6) return { text: "", toolCalls: [{ name: "bond_v2_settle", args: { deal } }] };
      if (messages.some((message) => message.role === "user" && message.content.includes("fork clock"))) {
        return { text: "", toolCalls: [{ name: "bond_v2_settle", args: { deal } }] };
      }
      return { text: "settled", toolCalls: [] };
    },
  };
}

function recoveringDelivered(): ToolModel {
  let step = 0;
  return {
    id: "recovering-delivered",
    async complete({ messages = [], tools }) {
      assertFiveTools(tools);
      step += 1;
      const opened = [...messages].reverse().find((message) => message.role === "tool" && message.content.includes("\"opened\""));
      const deal = opened ? String((JSON.parse(opened.content) as { deal?: string }).deal ?? "") : "";
      if (step === 1) return { text: "", toolCalls: [{ name: "bond_v2_accept", args: { url: SELLER_URL, deal: BOGUS } }] };
      if (step === 2) return { text: "", toolCalls: [{ name: "bond_v2_quote", args: { url: SELLER_URL } }] };
      if (step === 3) return { text: "", toolCalls: [{ name: "bond_v2_start", args: { url: SELLER_URL, input: DELIVERED_INPUT } }] };
      if (step === 4) return { text: "", toolCalls: [{ name: "bond_v2_result", args: { url: SELLER_URL, deal } }] };
      if (step === 5) return { text: "", toolCalls: [{ name: "bond_v2_accept", args: { url: SELLER_URL, deal } }] };
      if (step === 6) return { text: "", toolCalls: [{ name: "bond_v2_settle", args: { deal } }] };
      return { text: "paid", toolCalls: [] };
    },
  };
}

function sentNames(calls: FreeCall[]): string[] {
  return calls.filter((call) => call.sent).map((call) => call.name);
}

export async function runFree(): Promise<void> {
  const missed = new Sim();
  const model = recoveringNoDeliver();
  const noDeliver = await runFreeScene(missed.ports("no-deliver", model));
  assert.ok(model.offered.every((count) => count === 5));
  assert.equal(noDeliver.calls[0].sent, true);
  assert.equal(noDeliver.calls[0].name, "bond_v2_settle");
  assert.equal(noDeliver.calls[1].sent, false);
  assert.equal(noDeliver.calls[1].name, "bond_v2_quote");
  assert.equal(missed.calls.some((call) => call.args.url === "https://seller.example"), false);
  assert.equal(missed.buyer, 5_500_000n);
  assert.equal(missed.sellerBal, 4_500_000n);
  assert.deepEqual(missed.advances, [DEAL_NO]);
  assert.deepEqual(sentNames(noDeliver.calls), [
    "bond_v2_settle", "bond_v2_quote", "bond_v2_start", "bond_v2_result", "bond_v2_settle", "bond_v2_settle",
  ]);

  const delivered = new Sim();
  const paid = await runFreeScene(delivered.ports("delivered", recoveringDelivered()));
  assert.equal(paid.calls[0].name, "bond_v2_accept");
  assert.equal(paid.calls[0].sent, true);
  assert.equal(paid.outputHash, HASH);
  assert.equal(delivered.buyer, 2_500_000n);
  assert.equal(delivered.sellerBal, 7_500_000n);
  assert.equal(delivered.advances.length, 0);
  assert.deepEqual(sentNames(paid.calls), [
    "bond_v2_accept", "bond_v2_quote", "bond_v2_start", "bond_v2_result", "bond_v2_accept", "bond_v2_settle",
  ]);
}

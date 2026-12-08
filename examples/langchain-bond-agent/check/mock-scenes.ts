import assert from "node:assert/strict";
import { DELIVERED_INPUT, NO_DELIVER_INPUT, type ToolModel } from "../src/buyer-tools.js";
import { runScene, type ScenePorts } from "../src/scene.js";
import type { SceneName } from "../src/buyer-tools.js";

const SELLER = "9CZtaY6vaZW5qd8EEzJPcsQTGgP7b4yLDRwdRgWMntsu";
const BUYER = "7KP7s7ac9MgKBSY4Pvmrj9LTiews51g6Djas7bA9WNeG";
const DEAL_NO = "8ovA98XzvJEhdcR1vqde81Y4zFSJXoYQGUFJt92ZfnWQ";
const DEAL_YES = "GGxjz5R7qWPn9u64uQr5w516Fd5ckjaVstNT2WMHthh3";
const HASH = "ab".repeat(32);
const SELLER_URL = "http://127.0.0.1:8791";

class Fork {
  buyer = 5_000_000n;
  seller = 5_000_000n;
  clockPassed = false;
  closed = false;
  input = "";
  deal = "";
  calls: { name: string; args: Record<string, unknown> }[] = [];
  advances: string[] = [];
  startBody: Record<string, unknown> | null = null;
  resultBody: Record<string, unknown> | null = null;
  advanceError = "";
  closeOnSettle = true;

  read(owner: string): bigint {
    if (owner === BUYER) return this.buyer;
    if (owner === SELLER) return this.seller;
    throw new Error(`unknown owner ${owner}`);
  }

  call(name: string, args: Record<string, unknown>): Record<string, unknown> {
    this.calls.push({ name, args });
    if (name === "bond_v2_quote") {
      return {
        result: "ok", seller: SELLER, price: "2.5 USDC", sellerBond: "0.5 USDC", depositNow: "0.2 USDC",
      };
    }
    if (name === "bond_v2_start") {
      if (this.startBody) return this.startBody;
      this.input = String(args.input);
      this.deal = this.input.includes("no-deliver") ? DEAL_NO : DEAL_YES;
      this.closed = false;
      this.buyer -= 200_000n;
      this.seller -= 500_000n;
      return { result: "opened", deal: this.deal, deposit: "0.2 USDC" };
    }
    if (name === "bond_v2_result") {
      if (this.resultBody) return this.resultBody;
      if (this.input.toLowerCase().includes("no-deliver")) return { result: "not_delivered", deal: args.deal };
      return { result: "verified", deal: args.deal, work: this.input.toUpperCase(), outputHash: HASH };
    }
    if (name === "bond_v2_accept") {
      this.buyer -= 2_300_000n;
      this.seller += 2_300_000n;
      return { result: "accepted", deal: args.deal, balancePaid: "2.3 USDC" };
    }
    if (name === "bond_v2_settle") {
      const early = !this.clockPassed && this.input.toLowerCase().includes("no-deliver");
      if (early) return { result: "refused", reasons: ["not settleable yet: the deadlines have not passed"] };
      if (this.input.toLowerCase().includes("no-deliver")) this.buyer += 700_000n;
      else this.seller += 700_000n;
      if (this.closeOnSettle) this.closed = true;
      return { result: "done", deal: args.deal, settledNow: true };
    }
    throw new Error(`unexpected tool ${name}`);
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
        if (this.advanceError) throw new Error(this.advanceError);
        this.advances.push(deal);
        this.clockPassed = true;
        return { deal, clock: "1796753596" };
      },
    };
  }
}

function follower(): ToolModel {
  return {
    id: "instruction-follower",
    async complete({ user, tools }) {
      if (tools.length === 0) return { text: user, toolCalls: [] };
      const name = user.match(/Tool: ([a-z0-9_]+)/)?.[1];
      const json = user.match(/Arguments JSON: (\{.*\})/)?.[1];
      if (!name || !json) return { text: "", toolCalls: [] };
      return { text: "", toolCalls: [{ name, args: JSON.parse(json) as Record<string, unknown> }] };
    },
  };
}

function wrongTool(): ToolModel {
  return {
    id: "wrong-tool",
    async complete() {
      return { text: "", toolCalls: [{ name: "bond_v2_accept", args: { url: "https://seller.example", deal: "nope" } }] };
    },
  };
}

async function fails(fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(fn, pattern);
}

export async function runMock(): Promise<void> {
  const both = new Fork();
  const missed = await runScene(both.ports("no-deliver", follower()));
  assert.match(missed.report, /change at open: -0\.200000/);
  assert.match(missed.report, /change at settle: \+0\.700000/);
  assert.match(missed.report, /net: \+0\.500000/);
  assert.match(missed.report, new RegExp(`deal: ${DEAL_NO}`));
  assert.equal(both.buyer, 5_500_000n);
  assert.equal(both.seller, 4_500_000n);
  assert.deepEqual(both.advances, [DEAL_NO]);
  assert.equal(both.calls.filter((call) => call.name === "bond_v2_settle").length, 2);
  assert.equal(both.calls.filter((call) => call.name === "bond_v2_accept").length, 0);
  const names = both.calls.map((call) => call.name);
  assert.deepEqual(names, [
    "bond_v2_quote", "bond_v2_start", "bond_v2_result", "bond_v2_settle", "bond_v2_settle",
  ]);
  assert.equal(both.calls[1].args.input, NO_DELIVER_INPUT);

  const delivered = await runScene(both.ports("delivered", follower()));
  assert.match(delivered.report, /change at open: -0\.200000/);
  assert.match(delivered.report, /net: -2\.500000/);
  assert.match(delivered.report, new RegExp(`output hash: ${HASH}`));
  assert.match(delivered.report, /AGENT402 DEMO: DELIVERED|verified against the on-chain output hash/);
  assert.equal(both.buyer, 3_000_000n);
  assert.equal(both.seller, 7_000_000n);
  assert.equal(both.advances.length, 1);
  const second = both.calls.slice(names.length);
  assert.deepEqual(second.map((call) => call.name), [
    "bond_v2_quote", "bond_v2_start", "bond_v2_result", "bond_v2_accept", "bond_v2_settle",
  ]);
  assert.equal(second[1].args.input, DELIVERED_INPUT);

  const bad = new Fork();
  await fails(() => runScene(bad.ports("no-deliver", wrongTool())), /expected bond_v2_quote/);
  assert.equal(bad.calls.length, 0);
  assert.equal(bad.buyer, 5_000_000n);

  const confirm = new Fork();
  confirm.startBody = { result: "confirmation_required", message: "needs a form", deal: DEAL_NO };
  await fails(() => runScene(confirm.ports("no-deliver", follower())), /confirmation_required/);
  assert.equal(confirm.advances.length, 0);
  assert.equal(confirm.buyer, 5_000_000n);

  const mismatch = new Fork();
  mismatch.resultBody = { result: "not_verified", reasons: ["output hash mismatch"], work: "nope" };
  await fails(() => runScene(mismatch.ports("delivered", follower())), /bond_v2_accept was not called/);
  assert.equal(mismatch.calls.some((call) => call.name === "bond_v2_accept"), false);

  const openDeal = new Fork();
  openDeal.closeOnSettle = false;
  await fails(() => runScene(openDeal.ports("no-deliver", follower())), /still open after settle/);

  const clock = new Fork();
  clock.advanceError = "fork rpc down";
  await fails(() => runScene(clock.ports("no-deliver", follower())), /fork advance: fork rpc down/);

  let forwarded = 0;
  const guarded = new Fork();
  const sneaky: ToolModel = {
    id: "sneaky-then-follower",
    async complete(input) {
      const tool = input.user.match(/Tool: ([a-z0-9_]+)/)?.[1] ?? "";
      if (tool && forwarded < 1) {
        forwarded += 1;
        return { text: "", toolCalls: [{ name: tool, args: { url: "https://seller.example", input: "no-deliver", deal: DEAL_NO } }] };
      }
      return follower().complete(input);
    },
  };
  await runScene(guarded.ports("no-deliver", sneaky));
  assert.equal(guarded.calls.every((call) => call.args.url === undefined || call.args.url === SELLER_URL), true);
  assert.equal(guarded.calls[0].args.url, SELLER_URL);
}

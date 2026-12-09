import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  assertAddress,
  BOND_TOOLS,
  freeUserPrompt,
  SYSTEM_PROMPT,
  urlGuard,
  type ModelMessage,
  type SceneName,
} from "./buyer-tools.js";
import { expectDelta, formatMicro, formatSigned } from "./money.js";
import type { ScenePorts } from "./scene.js";

const DEPOSIT_NET = 500_000n;
const SELLER_BOND = 500_000n;
const PRICE = 2_500_000n;
const HASH = /^[0-9a-fA-F]{64}$/;
const MAX_STEPS = 20;

const GraphState = Annotation.Root({
  transcript: Annotation<ModelMessage[]>({ reducer: (_l, r) => r, default: () => [] }),
  steps: Annotation<number>({ reducer: (_l, r) => r, default: () => 0 }),
  error: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  pending: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  advanceNow: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  advanced: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  done: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  deal: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  input: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  seller: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  sellerBefore: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  opened: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  verifiedHash: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  verifiedWork: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  accepted: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  settled: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  buyerBefore: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  report: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  lines: Annotation<string[]>({ reducer: (l, r) => l.concat(r), default: () => [] }),
});

type S = typeof GraphState.State;
type Patch = Partial<S>;

export interface FreeCall {
  name: string;
  args: Record<string, unknown>;
  sent: boolean;
}

export interface FreeResult {
  report: string;
  calls: FreeCall[];
  deal: string;
  outputHash: string;
  buyerBefore: bigint;
  buyerAfter: bigint;
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { result: "error", reasons: ["tool result was not an object"] };
  return value as Record<string, unknown>;
}

function goalMet(scene: SceneName, state: S): boolean {
  if (!state.deal || state.opened !== "1" || state.settled !== "1") return false;
  if (scene === "no-deliver") return /no-deliver/i.test(state.input);
  return state.accepted === "1" && HASH.test(state.verifiedHash);
}

function deadlineRefused(body: Record<string, unknown>): boolean {
  if (body.result !== "refused") return false;
  const reasons = Array.isArray(body.reasons) ? body.reasons.map(String).join(" ") : "";
  return /not settleable|deadline/i.test(reasons);
}

/**
 * Free-choice buyer. Every model step is offered all five bond_v2 tools.
 * The only call the harness does not send is one whose url is not the demo seller.
 * Any other call, including an out-of-order one, is sent and its result is given back to the model.
 */
export function buildFreeGraph(ports: ScenePorts) {
  const say = (...lines: string[]): string[] => {
    for (const line of lines) ports.onLine?.(line);
    return lines;
  };
  const fail = (message: string): Patch => ({ error: message, pending: "", advanceNow: "", lines: say(`error: ${message}`) });

  const begin = async (): Promise<Patch> => {
    const buyer = await ports.readMicro(ports.buyerOwner);
    return {
      buyerBefore: buyer.toString(),
      transcript: [{ role: "user", content: freeUserPrompt(ports.scene, ports.sellerUrl) }],
      lines: say(
        `scene ${ports.scene} | mode free | model ${ports.model.id}`,
        `tools offered: ${BOND_TOOLS.map((tool) => tool.name).join(", ")}`,
        `seller ${ports.sellerUrl} | buyer ${ports.buyerOwner}`,
        `buyer USDC before: ${formatMicro(buyer)}`,
      ),
    };
  };

  const model = async (state: S): Promise<Patch> => {
    if (state.error || state.done === "1") return {};
    const steps = state.steps + 1;
    if (steps > MAX_STEPS) return { ...fail(`stopped after ${MAX_STEPS} model steps`), steps };
    const turn = await ports.model.complete({
      system: SYSTEM_PROMPT,
      user: freeUserPrompt(ports.scene, ports.sellerUrl),
      messages: state.transcript,
      tools: BOND_TOOLS,
    });
    if (turn.toolCalls.length === 0) {
      const nudge = state.advanced === "1"
        ? "You replied with text and did not call a tool. The local fork clock is already past the deadline. All five tools are still available. Call one on this turn."
        : "You replied with text and did not call a tool. All five tools are still available. Call one.";
      return {
        steps,
        report: turn.text,
        transcript: state.transcript.concat(
          { role: "assistant", content: turn.text },
          { role: "user", content: nudge },
        ),
        lines: say(turn.text ? `[model] ${turn.text}` : "[model] (no tool call)", `[harness] ${nudge}`),
      };
    }
    const calls = turn.toolCalls.map((call, index) => ({
      id: `c${steps}-${index}`,
      name: call.name,
      args: call.args,
    }));
    return {
      steps,
      pending: JSON.stringify(calls),
      report: turn.text,
      transcript: state.transcript.concat({ role: "assistant", content: turn.text, toolCalls: calls }),
      lines: say(...calls.map((call) => `[model] ${call.name} ${JSON.stringify(call.args)}`)),
    };
  };

  const tools = async (state: S): Promise<Patch> => {
    const calls = JSON.parse(state.pending) as { id: string; name: string; args: Record<string, unknown> }[];
    let transcript = state.transcript;
    let deal = state.deal;
    let input = state.input;
    let seller = state.seller;
    let sellerBefore = state.sellerBefore;
    let opened = state.opened;
    let verifiedHash = state.verifiedHash;
    let verifiedWork = state.verifiedWork;
    let accepted = state.accepted;
    let settled = state.settled;
    let advanceNow = "";
    const lines: string[] = [];
    for (const call of calls) {
      const blocked = !BOND_TOOLS.some((tool) => tool.name === call.name)
        ? `unknown tool ${call.name}; this call was not sent`
        : urlGuard(ports.sellerUrl, call.args);
      let body: Record<string, unknown>;
      if (blocked) {
        body = { result: "refused", reasons: [blocked] };
        lines.push(...say(`[tool] ${call.name} not sent ${JSON.stringify(body)}`));
      } else {
        try {
          body = asObject(await ports.callTool(call.name, call.args));
        } catch (e) {
          body = { result: "error", reasons: [(e as Error).message] };
        }
        lines.push(...say(`[tool] ${call.name} ${JSON.stringify(body)}`));
        const buyerNow = await ports.readMicro(ports.buyerOwner);
        lines.push(...say(`buyer USDC now: ${formatMicro(buyerNow)}`));
      }
      transcript = transcript.concat({
        role: "tool",
        content: JSON.stringify(body),
        toolCallId: call.id,
        name: call.name,
      });
      if (call.name === "bond_v2_quote" && body.result === "ok" && opened !== "1" && !sellerBefore) {
        try {
          seller = assertAddress(body.seller, "seller");
          const before = await ports.readMicro(seller);
          sellerBefore = before.toString();
          lines.push(...say(`seller USDC before: ${formatMicro(before)}`));
        } catch (e) {
          lines.push(...say(`[harness] quote seller was not recorded: ${(e as Error).message}`));
        }
      }
      if (call.name === "bond_v2_start" && body.result === "opened" && opened !== "1") {
        try {
          deal = assertAddress(body.deal, "deal");
          input = typeof call.args.input === "string" ? call.args.input : "";
          opened = "1";
        } catch (e) {
          lines.push(...say(`[harness] opened deal was not recorded: ${(e as Error).message}`));
        }
      }
      if (call.name === "bond_v2_result" && body.result === "verified" && typeof body.outputHash === "string" && HASH.test(body.outputHash)) {
        verifiedHash = body.outputHash;
        verifiedWork = typeof body.work === "string" ? body.work : "";
        lines.push(...say(`verified against output hash ${body.outputHash}`));
      }
      if (call.name === "bond_v2_accept" && body.result === "accepted") accepted = "1";
      if (call.name === "bond_v2_settle" && body.result === "done" && deal && (body.deal === undefined || body.deal === deal)) {
        settled = "1";
      }
      if (
        ports.scene === "no-deliver"
        && state.advanced !== "1"
        && !advanceNow
        && call.name === "bond_v2_settle"
        && deal
        && call.args.deal === deal
        && deadlineRefused(body)
      ) {
        advanceNow = "1";
      }
      const again = state.transcript.some((message) => message.role === "tool" && message.name === call.name && message.content === JSON.stringify(body));
      if (again && !advanceNow) {
        const note = body.result === "not_delivered"
          ? `${call.name} returned not_delivered again. Repeating it will not change the chain. bond_v2_settle is the call that claims the deposit and the seller bond; any of the five tools can still be called.`
          : `${call.name} returned the same result again. Repeating it will not change the chain. Choose a different one of the five tools.`;
        transcript = transcript.concat({ role: "user", content: note });
        lines.push(...say(`[harness] ${note}`));
      }
    }
    const next: S = {
      ...state,
      transcript,
      pending: "",
      deal,
      input,
      seller,
      sellerBefore,
      opened,
      verifiedHash,
      verifiedWork,
      accepted,
      settled,
      advanceNow,
      lines: state.lines.concat(lines),
    };
    const done = goalMet(ports.scene, next) ? "1" : "";
    return { transcript, pending: "", deal, input, seller, sellerBefore, opened, verifiedHash, verifiedWork, accepted, settled, advanceNow, done, lines };
  };

  const clock = async (state: S): Promise<Patch> => {
    try {
      const body = await ports.advance(state.deal);
      const note = `The local fork clock has already moved past deliver_by + grace for deal ${state.deal}. The earlier bond_v2_settle refusal is out of date. All five tools are still available. Call a tool on this turn. Do not wait.`;
      return {
        advanceNow: "",
        advanced: "1",
        transcript: state.transcript.concat({ role: "user", content: note }),
        lines: say(`fork advanced ${JSON.stringify(body)}`, `[harness] ${note}`),
      };
    } catch (e) {
      return fail(`fork advance: ${(e as Error).message}`);
    }
  };

  const routeModel = (state: S): "tools" | typeof END | "model" => {
    if (state.error || state.done === "1") return END;
    if (state.pending) return "tools";
    return "model";
  };
  const routeTools = (state: S): "clock" | "model" | typeof END => {
    if (state.error || state.done === "1") return END;
    if (state.advanceNow === "1") return "clock";
    return "model";
  };

  return new StateGraph(GraphState)
    .addNode("begin", begin)
    .addNode("model", model)
    .addNode("tools", tools)
    .addNode("clock", clock)
    .addEdge(START, "begin")
    .addEdge("begin", "model")
    .addConditionalEdges("model", routeModel)
    .addConditionalEdges("tools", routeTools)
    .addEdge("clock", "model")
    .compile();
}

export async function runFreeScene(ports: ScenePorts): Promise<FreeResult> {
  const graph = buildFreeGraph(ports);
  const state = await graph.invoke({}, { recursionLimit: 80 });
  if (state.error) throw new Error(state.error);
  if (state.done !== "1") throw new Error(`scene ${ports.scene} ended before the goal (${state.steps} model steps)`);
  const buyerBefore = BigInt(state.buyerBefore);
  const buyerAfter = await ports.readMicro(ports.buyerOwner);
  if (ports.scene === "no-deliver") {
    expectDelta("no-deliver buyer", buyerBefore, buyerAfter, DEPOSIT_NET);
  } else {
    if (!HASH.test(state.verifiedHash)) throw new Error("delivery was not hash-verified");
    if (!state.verifiedWork || (state.input && state.verifiedWork !== state.input.toUpperCase())) {
      throw new Error(`verified work ${JSON.stringify(state.verifiedWork)} is not the upper-cased job input`);
    }
    expectDelta("delivered buyer", buyerBefore, buyerAfter, -PRICE);
  }
  if (state.sellerBefore) {
    const sellerAfter = await ports.readMicro(state.seller);
    const sellerBefore = BigInt(state.sellerBefore);
    expectDelta(
      ports.scene === "no-deliver" ? "no-deliver seller" : "delivered seller",
      sellerBefore,
      sellerAfter,
      ports.scene === "no-deliver" ? -SELLER_BOND : PRICE,
    );
    ports.onLine?.(`seller USDC after: ${formatMicro(sellerAfter)} (net ${formatSigned(sellerAfter - sellerBefore)})`);
  }
  if (!(await ports.dealClosed(state.deal))) throw new Error(`deal ${state.deal} is still open after settle`);
  const net = buyerAfter - buyerBefore;
  ports.onLine?.(`buyer USDC after: ${formatMicro(buyerAfter)} (net ${formatSigned(net)})`);
  ports.onLine?.(`deal ${state.deal} closed`);
  const calls: FreeCall[] = [];
  for (let i = 0; i < state.transcript.length; i++) {
    const message = state.transcript[i];
    if (message.role !== "assistant" || !message.toolCalls?.length) continue;
    let follow = i + 1;
    for (const call of message.toolCalls) {
      const toolMessage = state.transcript[follow];
      const sent = !(toolMessage?.role === "tool" && toolMessage.toolCallId === call.id && toolMessage.content.includes("this call was not sent"));
      calls.push({ name: call.name, args: call.args, sent });
      if (toolMessage?.role === "tool" && toolMessage.toolCallId === call.id) follow += 1;
    }
  }
  return { report: state.report, calls, deal: state.deal, outputHash: state.verifiedHash, buyerBefore, buyerAfter };
}

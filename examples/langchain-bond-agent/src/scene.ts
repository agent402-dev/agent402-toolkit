import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import {
  assertAddress,
  BOND_TOOLS,
  DELIVERED_INPUT,
  expectedTool,
  instruction,
  rejectCall,
  sceneInput,
  SYSTEM_PROMPT,
  type SceneName,
  type ToolModel,
} from "./buyer-tools.js";
import { expectDelta, formatMicro, formatSigned } from "./money.js";

const DEPOSIT = 200_000n;
const SELLER_BOND = 500_000n;
const PRICE = 2_500_000n;
const CLAIM_BACK = DEPOSIT + SELLER_BOND;
const HASH = /^[0-9a-fA-F]{64}$/;
const ATTEMPTS = 2;

export interface ScenePorts {
  scene: SceneName;
  sellerUrl: string;
  buyerOwner: string;
  model: ToolModel;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  readMicro(owner: string): Promise<bigint>;
  dealClosed(deal: string): Promise<boolean>;
  advance(deal: string): Promise<unknown>;
  onLine?(line: string): void;
}

const GraphState = Annotation.Root({
  phase: Annotation<string>({ reducer: (_l, r) => r, default: () => "quote" }),
  deal: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  seller: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  pendingName: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  pendingArgs: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  retries: Annotation<number>({ reducer: (_l, r) => r, default: () => 0 }),
  steps: Annotation<number>({ reducer: (_l, r) => r, default: () => 0 }),
  error: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  report: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  outputHash: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  rejection: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  buyerBefore: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  buyerAfterOpen: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  buyerAfterSettle: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  sellerBefore: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  sellerAfter: Annotation<string>({ reducer: (_l, r) => r, default: () => "" }),
  lines: Annotation<string[]>({ reducer: (l, r) => l.concat(r), default: () => [] }),
});

type S = typeof GraphState.State;
type Patch = Partial<S>;

function asObject(value: unknown, tool: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${tool} returned a non-object`);
  }
  return value as Record<string, unknown>;
}

function reportLines(scene: SceneName, state: S): string[] {
  const before = BigInt(state.buyerBefore);
  const afterOpen = BigInt(state.buyerAfterOpen);
  const afterSettle = BigInt(state.buyerAfterSettle);
  const lines = [
    `before open: ${formatMicro(before)}`,
    `after open: ${formatMicro(afterOpen)}`,
    `change at open: ${formatSigned(afterOpen - before)}`,
    `after settle: ${formatMicro(afterSettle)}`,
    `net: ${formatSigned(afterSettle - before)}`,
    `deal: ${state.deal}`,
  ];
  if (scene === "no-deliver") lines.push(`change at settle: ${formatSigned(afterSettle - afterOpen)}`);
  if (scene === "delivered") lines.push(`output hash: ${state.outputHash}`);
  return lines;
}

/**
 * LangGraph buyer. Each phase asks the model for one bond_v2 tool call, checks the
 * arguments, then sends that call. A call that names the wrong tool or the wrong URL
 * is not sent. The clock move is a graph node, not a model tool.
 */
export function buildSceneGraph(ports: ScenePorts) {
  const say = (...lines: string[]): string[] => {
    for (const line of lines) ports.onLine?.(line);
    return lines;
  };
  const fail = (message: string): Patch => ({
    error: message,
    pendingName: "",
    pendingArgs: "",
    lines: say(`error: ${message}`),
  });

  const begin = async (): Promise<Patch> => {
    const buyer = await ports.readMicro(ports.buyerOwner);
    return {
      buyerBefore: buyer.toString(),
      lines: say(
        `scene ${ports.scene} | model ${ports.model.id}`,
        `seller ${ports.sellerUrl} | buyer ${ports.buyerOwner}`,
        `buyer USDC before: ${formatMicro(buyer)}`,
      ),
    };
  };

  const model = async (state: S): Promise<Patch> => {
    if (state.error) return {};
    const steps = state.steps + 1;
    if (steps > 16) return { ...fail("stopped: too many model steps"), steps };
    if (state.phase === "report") {
      const required = reportLines(ports.scene, state);
      const user = [
        "Write the buyer report. Repeat these lines exactly:",
        ...required,
        ports.scene === "no-deliver"
          ? "The seller did not deliver. Settlement returned the deposit and the seller bond."
          : "The seller delivered. The result was verified against the on-chain output hash, then accepted and settled.",
        state.rejection ? `The previous answer was rejected: ${state.rejection}` : "",
      ].filter(Boolean).join("\n");
      const turn = await ports.model.complete({ system: SYSTEM_PROMPT, user, tools: [] });
      const missing = required.filter((line) => !turn.text.includes(line));
      if (missing.length) {
        const retries = state.retries + 1;
        const rejection = `report omitted: ${missing.join("; ")}`;
        if (retries >= ATTEMPTS) return { ...fail(rejection), steps, retries };
        return { steps, retries, rejection, lines: say(`[model] report rejected: ${rejection}`) };
      }
      return { steps, phase: "end", report: turn.text, retries: 0, rejection: "", lines: say(`[report]\n${turn.text}`) };
    }
    const tool = expectedTool(ports.scene, state.phase);
    if (!tool) return { ...fail(`no tool for phase ${state.phase}`), steps };
    const user = instruction(ports.scene, state.phase, ports.sellerUrl, state.deal, state.rejection);
    const turn = await ports.model.complete({ system: SYSTEM_PROMPT, user, tools: BOND_TOOLS });
    if (turn.toolCalls.length !== 1) {
      const retries = state.retries + 1;
      const rejection = turn.toolCalls.length === 0 ? "no tool call" : "call exactly one tool";
      if (retries >= ATTEMPTS) return { ...fail(`${state.phase}: ${rejection}`), steps, retries };
      return { steps, retries, rejection, pendingName: "", pendingArgs: "", lines: say(`[model] ${state.phase} rejected: ${rejection}`) };
    }
    const call = turn.toolCalls[0];
    const reason = rejectCall(ports.scene, state.phase, call, {
      sellerUrl: ports.sellerUrl,
      deal: state.deal,
      input: sceneInput(ports.scene),
    });
    if (reason) {
      const retries = state.retries + 1;
      if (retries >= ATTEMPTS) return { ...fail(`${state.phase}: ${reason}`), steps, retries };
      return {
        steps,
        retries,
        rejection: reason,
        pendingName: "",
        pendingArgs: "",
        lines: say(`[model] ${call.name} ${JSON.stringify(call.args)} rejected: ${reason}`),
      };
    }
    return {
      steps,
      pendingName: call.name,
      pendingArgs: JSON.stringify(call.args),
      lines: say(`[model] ${call.name} ${JSON.stringify(call.args)}`),
    };
  };

  const apply = (state: S, body: Record<string, unknown>): Patch => {
    const result = body.result;
    if (state.phase === "quote") {
      if (result !== "ok") throw new Error(`quote refused: ${JSON.stringify(body.reasons ?? body)}`);
      const seller = assertAddress(body.seller, "seller");
      return { phase: "start", seller, lines: [] };
    }
    if (state.phase === "start") {
      if (result === "confirmation_required" || result === "declined_by_user") {
        throw new Error(`${String(result)}: nothing was signed. On this local fork the MCP env needs X402_BOND_CONFIRM_ABOVE_USD=3.`);
      }
      if (result !== "opened") throw new Error(`start did not open: ${JSON.stringify(body.reasons ?? body)}`);
      const deal = assertAddress(body.deal, "deal");
      return { phase: "result", deal, lines: [] };
    }
    if (state.phase === "result") {
      if (ports.scene === "no-deliver") {
        if (result !== "not_delivered") throw new Error(`expected not_delivered, got ${JSON.stringify(result)}`);
        return { phase: "settle-early", lines: say("seller did not deliver") };
      }
      if (result !== "verified") {
        throw new Error(`delivery was not verified (${JSON.stringify(result)}); bond_v2_accept was not called`);
      }
      if (typeof body.outputHash !== "string" || !HASH.test(body.outputHash)) {
        throw new Error(`verified result has no on-chain output hash: ${JSON.stringify(body.outputHash)}`);
      }
      if (body.work !== DELIVERED_INPUT.toUpperCase()) {
        throw new Error(`verified work ${JSON.stringify(body.work)} is not the upper-cased job input`);
      }
      return { phase: "accept", outputHash: body.outputHash, lines: say(`verified against output hash ${body.outputHash}`) };
    }
    if (state.phase === "settle-early") {
      if (result !== "refused") throw new Error(`settle before the deadline returned ${JSON.stringify(result)}, expected refused`);
      return { phase: "advance", lines: say("settle refused before deliver_by + grace") };
    }
    if (state.phase === "accept") {
      if (result !== "accepted") throw new Error(`accept did not pay: ${JSON.stringify(body.reasons ?? body)}`);
      return { phase: "settle", lines: [] };
    }
    if (state.phase === "settle") {
      if (result !== "done") throw new Error(`settle did not finish: ${JSON.stringify(body.reasons ?? body)}`);
      return { phase: "report", lines: [] };
    }
    throw new Error(`unexpected tool result in phase ${state.phase}`);
  };

  const measure = async (state: S): Promise<Patch> => {
    if (state.error) return {};
    if (state.phase === "start" && state.seller && !state.sellerBefore) {
      const seller = await ports.readMicro(state.seller);
      return { sellerBefore: seller.toString(), lines: say(`seller USDC before: ${formatMicro(seller)}`) };
    }
    if (state.phase === "result" && state.buyerAfterOpen === "") {
      const buyer = await ports.readMicro(ports.buyerOwner);
      const seller = await ports.readMicro(state.seller);
      expectDelta("open buyer", BigInt(state.buyerBefore), buyer, -DEPOSIT);
      expectDelta("open seller", BigInt(state.sellerBefore), seller, -SELLER_BOND);
      return {
        buyerAfterOpen: buyer.toString(),
        lines: say(
          `buyer USDC after open: ${formatMicro(buyer)} (${formatSigned(buyer - BigInt(state.buyerBefore))})`,
          `seller USDC after open: ${formatMicro(seller)} (${formatSigned(seller - BigInt(state.sellerBefore))})`,
        ),
      };
    }
    if (state.phase === "report") {
      const closed = await ports.dealClosed(state.deal);
      if (!closed) throw new Error(`deal ${state.deal} is still open after settle`);
      const buyer = await ports.readMicro(ports.buyerOwner);
      const seller = await ports.readMicro(state.seller);
      const beforeB = BigInt(state.buyerBefore);
      const openB = BigInt(state.buyerAfterOpen);
      const beforeS = BigInt(state.sellerBefore);
      if (ports.scene === "no-deliver") {
        expectDelta("settle buyer", openB, buyer, CLAIM_BACK);
        expectDelta("settle seller", beforeS, seller, -SELLER_BOND);
      } else {
        expectDelta("delivered buyer", beforeB, buyer, -PRICE);
        expectDelta("delivered seller", beforeS, seller, PRICE);
      }
      return {
        buyerAfterSettle: buyer.toString(),
        sellerAfter: seller.toString(),
        lines: say(
          `buyer USDC after settle: ${formatMicro(buyer)} (change at settle ${formatSigned(buyer - openB)}, net ${formatSigned(buyer - beforeB)})`,
          `seller USDC after settle: ${formatMicro(seller)} (net ${formatSigned(seller - beforeS)})`,
          `deal ${state.deal} closed`,
        ),
      };
    }
    return {};
  };

  const tools = async (state: S): Promise<Patch> => {
    if (!state.pendingName) return fail("internal: tool node without a call");
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(state.pendingArgs) as Record<string, unknown>;
    } catch {
      return fail(`internal: tool arguments were not JSON (${state.pendingArgs})`);
    }
    let body: Record<string, unknown>;
    try {
      body = asObject(await ports.callTool(state.pendingName, args), state.pendingName);
    } catch (e) {
      return fail(`${state.pendingName} failed: ${(e as Error).message}`);
    }
    const logged = say(`[tool] ${state.pendingName} ${JSON.stringify(body)}`);
    try {
      const applied = apply(state, body);
      const merged = { ...state, ...applied, pendingName: "", pendingArgs: "", retries: 0, rejection: "" };
      const measured = await measure(merged as S);
      return {
        ...applied,
        ...measured,
        pendingName: "",
        pendingArgs: "",
        retries: 0,
        rejection: "",
        lines: logged.concat(applied.lines ?? [], measured.lines ?? []),
      };
    } catch (e) {
      const message = (e as Error).message;
      return {
        error: message,
        pendingName: "",
        pendingArgs: "",
        lines: logged.concat(say(`error: ${message}`)),
      };
    }
  };

  const clock = async (state: S): Promise<Patch> => {
    if (!state.deal) return fail("cannot advance the fork clock without a deal");
    try {
      const body = await ports.advance(state.deal);
      return { phase: "settle", lines: say(`fork advanced ${JSON.stringify(body)}`) };
    } catch (e) {
      return fail(`fork advance: ${(e as Error).message}`);
    }
  };

  const routeModel = (state: S): "tools" | "clock" | "model" | typeof END => {
    if (state.error || state.phase === "end") return END;
    if (state.phase === "advance") return "clock";
    if (state.pendingName) return "tools";
    return "model";
  };
  const routeTools = (state: S): "clock" | "model" | typeof END => {
    if (state.error) return END;
    if (state.phase === "advance") return "clock";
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

export async function runScene(ports: ScenePorts): Promise<S> {
  const graph = buildSceneGraph(ports);
  const state = await graph.invoke({}, { recursionLimit: 40 });
  if (state.error) throw new Error(state.error);
  if (state.phase !== "end" || !state.report) throw new Error(`scene ${ports.scene} ended in phase ${state.phase}`);
  return state;
}

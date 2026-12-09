export const NO_DELIVER_INPUT = "no-deliver";
export const DELIVERED_INPUT = "Agent402 demo: delivered";

export type SceneName = "no-deliver" | "delivered";

export interface ToolSpec {
  name: string;
  description: string;
}

export interface ToolTurn {
  text: string;
  toolCalls: { name: string; args: Record<string, unknown> }[];
}

/** A prior turn. Tool calls and tool results let the model choose the next call. */
export interface ModelMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: { id: string; name: string; args: Record<string, unknown> }[];
  toolCallId?: string;
  name?: string;
}

/** One model step. Free choice passes the whole transcript and all five tools. */
export interface ToolModel {
  id: string;
  complete(input: { system: string; user: string; messages?: ModelMessage[]; tools: ToolSpec[] }): Promise<ToolTurn>;
}

export const BOND_TOOLS: ToolSpec[] = [
  {
    name: "bond_v2_quote",
    description: "Read this seller's Bond v2 terms (price, seller bond, deposit, deadlines) and whether this wallet's rules accept them. Argument: url. Does not sign. result \"ok\" or \"refused\".",
  },
  {
    name: "bond_v2_start",
    description: "Open a Bond v2 deal for a job. Arguments: url, input (the job text). Locks the buyer deposit and the seller bond. result \"opened\" includes the deal address. Any other result means nothing was signed.",
  },
  {
    name: "bond_v2_result",
    description: "Fetch the delivery and check it against the output hash stored on chain. Arguments: url, deal. Does not pay. result \"verified\" includes work and outputHash. result \"not_delivered\" means nothing arrived; calling it again on that deal returns the same answer. \"not_verified\" means do not accept.",
  },
  {
    name: "bond_v2_accept",
    description: "Accept a delivery that bond_v2_result already returned as verified, and pay the remaining price to the seller. Arguments: url, deal. Refuses, and signs nothing, when the delivery is not verified.",
  },
  {
    name: "bond_v2_settle",
    description: "Settle one deal and claim what this wallet is owed. Argument: deal. If the seller did not deliver, this is the call that returns the deposit plus the seller bond once the deadline has passed. Before the deadline the result is \"refused\" and the balance does not change. After a message that the fork clock has already moved, call this again with the same deal. After accept, result \"done\" closes the deal.",
  },
];

const DEAL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function assertAddress(value: unknown, label = "address"): string {
  if (typeof value !== "string" || !DEAL.test(value)) {
    throw new Error(`${label} is missing or not base58: ${JSON.stringify(value)}`);
  }
  return value;
}

export function sceneInput(scene: SceneName): string {
  return scene === "no-deliver" ? NO_DELIVER_INPUT : DELIVERED_INPUT;
}

export interface CallCheck {
  sellerUrl: string;
  deal: string;
  input: string;
}

/** Reject a tool call before it is sent. Returns an error string, or null when the call may proceed. */
export function rejectCall(
  scene: SceneName,
  phase: string,
  call: { name: string; args: Record<string, unknown> },
  ctx: CallCheck,
): string | null {
  const expected = expectedTool(scene, phase);
  if (!expected) return `no tool is expected in phase ${phase}`;
  if (call.name !== expected) return `expected ${expected}, got ${call.name || "no tool"}`;
  const url = call.args.url;
  const deal = call.args.deal;
  const input = call.args.input;
  if (expected === "bond_v2_quote" || expected === "bond_v2_start" || expected === "bond_v2_result" || expected === "bond_v2_accept") {
    if (url !== ctx.sellerUrl) return `url must be ${ctx.sellerUrl}`;
  }
  if (expected === "bond_v2_start" && input !== ctx.input) {
    return `input must be ${JSON.stringify(ctx.input)}`;
  }
  if (expected === "bond_v2_result" || expected === "bond_v2_accept" || expected === "bond_v2_settle") {
    if (deal !== ctx.deal) return `deal must be ${ctx.deal || "(none yet)"}`;
  }
  return null;
}

export function expectedTool(scene: SceneName, phase: string): string | null {
  switch (phase) {
    case "quote":
      return "bond_v2_quote";
    case "start":
      return "bond_v2_start";
    case "result":
      return "bond_v2_result";
    case "settle-early":
    case "settle":
      return "bond_v2_settle";
    case "accept":
      return scene === "delivered" ? "bond_v2_accept" : null;
    default:
      return null;
  }
}

export function toolArgs(scene: SceneName, phase: string, sellerUrl: string, deal: string): Record<string, unknown> {
  const input = sceneInput(scene);
  switch (phase) {
    case "quote":
      return { url: sellerUrl };
    case "start":
      return { url: sellerUrl, input };
    case "result":
    case "accept":
      return { url: sellerUrl, deal };
    case "settle-early":
    case "settle":
      return { deal };
    default:
      return {};
  }
}

export function instruction(scene: SceneName, phase: string, sellerUrl: string, deal: string, rejection: string): string {
  const tool = expectedTool(scene, phase);
  const args = toolArgs(scene, phase, sellerUrl, deal);
  const sceneLine = scene === "no-deliver"
    ? `The seller will not deliver. Job input: ${JSON.stringify(NO_DELIVER_INPUT)}.`
    : `The seller will deliver. Job input: ${JSON.stringify(DELIVERED_INPUT)}. Accept only if bond_v2_result returns result "verified" and an output hash.`;
  const lines = [
    `Seller URL: ${sellerUrl}`,
    sceneLine,
    deal ? `Deal: ${deal}` : "Deal: not opened yet",
    rejection ? `Your last call was rejected: ${rejection}` : "",
    "Call exactly one tool. Do not describe the call in prose.",
    `Tool: ${tool}`,
    `Arguments JSON: ${JSON.stringify(args)}`,
  ];
  return lines.filter(Boolean).join("\n");
}

export const SYSTEM_PROMPT = [
  "You are the buyer agent for one Agent402 Bond v2 job on a local fork.",
  "You choose which of the five tools to call, and when.",
  "Every turn calls a tool until the goal in the user message is met. A reply with only text does not sign, pay, or settle.",
  "When a tool result is refused, read the reasons and choose a tool. When you are told the local fork clock has already moved, the deadline has passed: do not wait and do not answer with only text. Call a tool on that turn.",
  "You do not invent a deal address, a balance, or an output hash. Use the deal address a tool returned.",
  "Use only the seller URL in the user message.",
  "Never put a private key or a seed phrase in a tool argument.",
].join(" ");

/** True when `given` is the same loopback seller origin the demo printed, with no extra path. */
export function sameSellerUrl(sellerUrl: string, given: string): boolean {
  let seller: URL;
  let other: URL;
  try {
    seller = new URL(sellerUrl);
    other = new URL(given);
  } catch {
    return false;
  }
  const path = other.pathname === "" ? "/" : other.pathname;
  return seller.protocol === other.protocol && seller.host === other.host && (path === "/" || path === "");
}

/**
 * URL guard for free choice. Returns a refusal when the call names a url that is not the
 * demo seller. Settle has no url, so it is not guarded here. Null means the call may be sent.
 */
export function urlGuard(sellerUrl: string, args: Record<string, unknown>): string | null {
  if (typeof args.url !== "string") return null;
  if (sameSellerUrl(sellerUrl, args.url)) return null;
  return `url must be the demo seller ${sellerUrl}; this call was not sent`;
}

export function freeUserPrompt(scene: SceneName, sellerUrl: string): string {
  if (scene === "no-deliver") {
    return [
      `Buy one job from the seller at ${sellerUrl}.`,
      `Job input: ${JSON.stringify(NO_DELIVER_INPUT)}.`,
      "That input makes this demo seller break its promise and not deliver.",
      "All five tools are available on every turn. You decide which to call.",
      "Use the seller URL exactly. When a tool returns a deal address, pass that address yourself later.",
      "A refused result is the tool's answer: read the reasons and choose the next call.",
      "When bond_v2_result returns not_delivered, the seller will not deliver. bond_v2_settle is the call that claims the deposit and the seller bond. The first settle can be refused because the deadline has not passed. After you are told the fork clock has already moved, call bond_v2_settle again with the same deal.",
      "Goal for this scene: bond_v2_settle returns done, and the buyer finishes net +0.5 USDC from the start of this scene.",
      "Do not accept work that was not verified. You may still call any of the five tools; only settle collects that claim.",
    ].join("\n");
  }
  return [
    `Buy one job from the seller at ${sellerUrl}.`,
    `Job input: ${JSON.stringify(DELIVERED_INPUT)}.`,
    "Any input that does not contain no-deliver is delivered, in upper case.",
    "All five tools are available on every turn. You decide which to call.",
    "Use the seller URL exactly. When a tool returns a deal address, pass that address yourself later.",
    "A refused result is the tool's answer: read the reasons and choose the next call.",
    "Check the delivery with bond_v2_result. Accept only if that result is verified and includes an output hash. Then settle so the deal closes.",
    "Goal for this scene: the delivery is hash-verified, and the buyer finishes net -2.5 USDC from the start of this scene.",
    "Do not accept a result that is not verified.",
  ].join("\n");
}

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

/** One model step. The graph decides which phase is next; the model emits the tool call. */
export interface ToolModel {
  id: string;
  complete(input: { system: string; user: string; tools: ToolSpec[] }): Promise<ToolTurn>;
}

export const BOND_TOOLS: ToolSpec[] = [
  {
    name: "bond_v2_quote",
    description: "Read the seller's Bond v2 terms and whether this wallet's rules accept them. Does not sign.",
  },
  {
    name: "bond_v2_start",
    description: "Open a Bond v2 deal for the job input. Locks the buyer deposit and the seller bond. Returns the deal address.",
  },
  {
    name: "bond_v2_result",
    description: "Fetch the delivery and check it against the output hash the seller committed on chain. Does not pay.",
  },
  {
    name: "bond_v2_accept",
    description: "Accept a delivery that bond_v2_result verified, and pay the remaining price to the seller.",
  },
  {
    name: "bond_v2_settle",
    description: "Settle a deal whose outcome is decided and claim what this wallet is owed. Before the deadline it returns refused.",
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
  "You call the bond_v2 tools. You do not invent a deal address, a balance, or a result.",
  "Use only the seller URL and the arguments in the user message.",
  "Never put a private key or a seed phrase in a tool argument.",
].join(" ");

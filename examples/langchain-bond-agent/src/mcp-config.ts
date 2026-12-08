import path from "node:path";
import { isLoopbackHost, isLoopbackUrl } from "./loopback.js";

export interface PayMcpLaunch {
  command: string;
  args: string[];
  /** Printed demo env, plus the local-fork confirm override. */
  env: Record<string, string>;
  sellerUrl: string;
  rpcUrl: string;
}

function asStringRecord(value: unknown, label: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") throw new Error(`${label}.${key} must be a string`);
    out[key] = item;
  }
  return out;
}

function domainIsLoopback(domain: string): boolean {
  const trimmed = domain.trim();
  if (!trimmed) return false;
  const withScheme = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  return isLoopbackUrl(withScheme);
}

/**
 * Read the stdio MCP block printed by `demo.ts --serve`.
 * Command and args are returned unchanged. The only env write is
 * `X402_BOND_CONFIRM_ABOVE_USD=3`, and only after the RPC and the allowed
 * domain are both loopback. A non-local config is refused before that write.
 */
export function loadPayMcp(raw: string): PayMcpLaunch {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`mcp config is not JSON: ${(e as Error).message}`);
  }
  const root = parsed as { mcpServers?: unknown };
  const servers = root?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error("mcp config is missing mcpServers");
  }
  const block = (servers as { "agent402-pay"?: unknown })["agent402-pay"] as {
    command?: unknown;
    args?: unknown;
    env?: unknown;
  } | undefined;
  if (!block || typeof block.command !== "string" || !Array.isArray(block.args)) {
    throw new Error("mcp config is missing mcpServers.agent402-pay command and args");
  }
  const command = block.command;
  const args = block.args.map((arg, i) => {
    if (typeof arg !== "string") throw new Error(`mcp args[${i}] must be a string`);
    return arg;
  });
  const base = path.basename(command);
  if (base !== "npx" && base !== "npx.cmd") {
    throw new Error(`refusing MCP command ${command}; the demo prints npx`);
  }
  if (args[0] !== "tsx" || !args.some((arg) => arg.endsWith(`${path.sep}pay-mcp${path.sep}src${path.sep}server.ts`) || arg.endsWith("/pay-mcp/src/server.ts"))) {
    throw new Error("refusing MCP args that do not launch packages/pay-mcp/src/server.ts via tsx");
  }

  const printed = asStringRecord(block.env, "mcp env");
  const rpcUrl = printed.X402_RPC_URL ?? "";
  if (!isLoopbackUrl(rpcUrl)) {
    throw new Error(`refusing non-local RPC (${rpcUrl || "unset"}); this example has no mainnet mode`);
  }
  const domains = (printed.X402_ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim()).filter(Boolean);
  if (domains.length === 0 || !domains.every(domainIsLoopback)) {
    throw new Error(`refusing MCP env whose allowed domains are not loopback (${printed.X402_ALLOWED_DOMAINS ?? "unset"})`);
  }
  const keyPath = printed.X402_KEYPAIR_PATH ?? "";
  if (!path.isAbsolute(keyPath)) {
    throw new Error("X402_KEYPAIR_PATH must be the absolute temp path printed by demo.ts --serve");
  }
  if (!printed.X402_BOND_V2_PROGRAM) throw new Error("printed env is missing X402_BOND_V2_PROGRAM");
  if (!printed.X402_BOND_SELLERS) throw new Error("printed env is missing X402_BOND_SELLERS");

  const sellerUrl = sellerUrlFromDomain(domains[0]);
  // Keep every printed value. The confirm override is the one addition the demo README allows on this fork.
  const env: Record<string, string> = { ...printed, X402_BOND_CONFIRM_ABOVE_USD: "3" };
  return { command, args, env, sellerUrl, rpcUrl };
}

export function sellerUrlFromDomain(domain: string): string {
  const withScheme = domain.includes("://") ? domain : `http://${domain}`;
  if (!isLoopbackUrl(withScheme)) throw new Error(`seller domain is not a local fork: ${domain}`);
  const url = new URL(withScheme);
  if (!isLoopbackHost(url.hostname)) throw new Error(`seller domain is not a local fork: ${domain}`);
  return `${url.protocol}//${url.host}`;
}

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { PayMcpLaunch } from "./mcp-config.js";

export interface McpSession {
  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  // Printed demo values win over the parent shell, including the confirm override.
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

/** Stdio MCP client for the pay-mcp process described by demo.ts --serve. */
export async function connectPayMcp(launch: PayMcpLaunch): Promise<McpSession> {
  const transport = new StdioClientTransport({
    command: launch.command,
    args: [...launch.args],
    env: childEnv(launch.env),
    stderr: "pipe",
  });
  const client = new Client({ name: "langchain-bond-agent", version: "0.1.0" });
  await client.connect(transport);
  const stderr = transport.stderr;
  if (stderr) {
    stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\n/)) {
        if (line.trim()) console.error(`[pay-mcp] ${line}`);
      }
    });
  }
  return {
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
      const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
      const text = content.map((block) => (block.type === "text" ? block.text ?? "" : "")).join("");
      if (!text.trim()) throw new Error(`${name} returned an empty result`);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`${name} returned non-JSON: ${text.slice(0, 400)}`);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new Error(`${name} returned JSON that is not an object`);
      }
      return body as Record<string, unknown>;
    },
    async close() {
      await client.close();
    },
  };
}

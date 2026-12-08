import { isLoopbackUrl } from "./loopback.js";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

interface RpcResponse {
  error?: { message?: string };
  result?: {
    value?: unknown;
  };
}

async function rpc(rpcUrl: string, method: string, params: unknown[]): Promise<unknown> {
  if (!isLoopbackUrl(rpcUrl)) {
    throw new Error(`refusing RPC that is not a local fork (${rpcUrl})`);
  }
  let response: Response;
  try {
    response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  } catch (e) {
    throw new Error(`RPC ${method} failed: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Error(`RPC ${method} HTTP ${response.status}`);
  const body = (await response.json()) as RpcResponse;
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message ?? "error"}`);
  return body.result?.value;
}

/** Sum of USDC base units held by `owner` on the local fork. */
export async function readUsdcMicro(rpcUrl: string, owner: string): Promise<bigint> {
  const value = await rpc(rpcUrl, "getTokenAccountsByOwner", [
    owner,
    { mint: USDC_MINT },
    { encoding: "jsonParsed" },
  ]);
  const rows = value as {
    account?: { data?: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } };
  }[];
  if (!Array.isArray(rows)) return 0n;
  let total = 0n;
  for (const row of rows) {
    const amount = row.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (typeof amount !== "string" || !/^\d+$/.test(amount)) {
      throw new Error(`USDC balance for ${owner} was not a base-unit string`);
    }
    total += BigInt(amount);
  }
  return total;
}

export async function accountMissing(rpcUrl: string, address: string): Promise<boolean> {
  const value = await rpc(rpcUrl, "getAccountInfo", [address, { encoding: "base64" }]);
  return value == null;
}

/** The settle tool confirms the transaction; the account can still take a moment to read as closed. */
export async function waitDealClosed(rpcUrl: string, deal: string): Promise<boolean> {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await accountMissing(rpcUrl, deal)) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

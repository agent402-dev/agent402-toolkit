import { isLoopbackUrl } from "./loopback.js";

/** Move the local fork clock past deliver_by + grace. Refuses any URL that is not loopback. */
export async function advanceFork(sellerUrl: string, deal: string): Promise<unknown> {
  if (!isLoopbackUrl(sellerUrl)) {
    throw new Error(`refusing to move a clock that is not the local fork (${sellerUrl})`);
  }
  const endpoint = new URL("/fork/advance", sellerUrl.endsWith("/") ? sellerUrl : `${sellerUrl}/`);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deal }),
    });
  } catch (e) {
    throw new Error(`fork advance failed: ${(e as Error).message}`);
  }
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep the text */
  }
  if (!response.ok) {
    throw new Error(`fork advance HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return body;
}

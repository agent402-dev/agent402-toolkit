# Google ADK buyer for the Agent402 Bond v2 demo

A runnable [Google ADK](https://google.github.io/adk-docs/) (JavaScript) + Gemini
agent that buys a job with a seller bond and claims the bond when the seller
does not deliver — the example for [issue #26](https://github.com/agent402-dev/agent402-toolkit/issues/26).

It plays both scenes against the local mainnet fork from
[`packages/pay-mcp/examples/bond-v2-demo`](../../packages/pay-mcp/examples/bond-v2-demo)
(the demo seller, the Bond v2 program as deployed on mainnet, and throwaway
wallets funded on the fork — nothing touches mainnet):

1. **No-deliver (the issue's scene):** the agent opens a deal for
   "Agent402 demo: no-deliver". The seller never delivers. The harness moves
   the fork clock past `deliver_by` + grace, the agent settles, and gets its
   0.2 USDC deposit **plus** the seller's 0.5 USDC bond back — buyer net
   **+0.5 USDC**.
2. **Delivered (the control scene):** the agent opens a deal for
   "Agent402 demo: delivered", the seller delivers, the agent verifies the
   result against the on-chain output hash (`bond_v2_result` → `verified`,
   work is the upper-cased input), accepts, and settles — buyer net
   **−2.5 USDC** (the price).

The agent calls the real `@agent402-dev/pay-mcp` Bond v2 tools
(`bond_v2_quote`, `bond_v2_start`, `bond_v2_result`, `bond_v2_accept`,
`bond_v2_settle`) plus `wallet_status`, through ADK's `MCPToolset`. A small
harness in `src/index.ts` runs the four steps in order and checks every
result and every balance change; it exits 0 and prints `all checks passed`
only if all 18 checks pass.

## You need

- Node.js 20 or newer (tested with 24.22.1), git
- [Surfpool](https://solana.com/docs/tools/surfpool/toolchain/getting-started)
  (local mainnet fork; tested with surfpool 1.9.0)
- A Gemini API key ([Google AI Studio](https://aistudio.google.com/)):
  `GOOGLE_API_KEY`. Default model is `gemini-3.1-flash-lite` (override with
  `MODEL`, e.g. `MODEL=gemini-3.6-flash`). Also verified end to end with
  `gemini-3.5-flash-lite` and `gemini-3.6-flash`; `gemini-2.5-flash` is retired
  for new users and returns 404. Note the free-tier limit is 20
  `generateContent` requests per day per model family — one full run makes
  about 18 model calls, so a free-tier key gets roughly one clean run per
  model per day; if you hit it, switch `MODEL` to another flash model.

## Run

Three terminals, all from the repo root.

**Terminal 1 — the fork:**

```sh
surfpool start --network mainnet --no-tui
```

**Terminal 2 — the demo seller** (prints the MCP config path this example
needs):

```sh
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
# ... prints: MCP config for pay-mcp: /tmp/bond-v2-demo-XXXXXX/mcp-config.json
```

**Terminal 3 — the agent:**

```sh
cd examples/google-adk-bond-agent
npm install
export GOOGLE_API_KEY=<your key>
npm start -- --mcp-config /tmp/bond-v2-demo-XXXXXX/mcp-config.json
```

## What the harness checks

- Scene 1: quote accepted, deal opened, deal address returned, buyer
  −0.2 USDC after opening (deposit locked); after the fork clock advances,
  settle returns `done`, buyer net +0.5 USDC.
- Scene 2: quote accepted, deal opened, deal address returned; result
  `verified` against the on-chain output hash, delivered work is exactly
  `AGENT402 DEMO: DELIVERED`, accept returns `accepted` with 2.3 USDC paid,
  settle returns `done`, buyer net −2.5 USDC.

## Notes on the implementation

- **Local fork only.** The purchase confirmation the tools ask for through
  MCP elicitation is skipped with `X402_BOND_CONFIRM_ABOVE_USD=3`, as the
  demo README and issue #26 allow for MCP clients without elicitation. The
  demo refuses any non-local RPC and the wallets are throwaway keys.
- **Free-tier 429s.** On a free-tier key a rate limit surfaces as a model
  turn with no content at all. The harness retries such an attempt (up to 3
  times, backing off 60s/90s/120s) — but only when the attempt changed
  nothing on chain (no start/accept/settle call), so a retry can never open
  a second deal. It also pauses 10s between steps to spread the ~18 model
  calls across quota windows.
- **Balance reads.** The "after" balances are read by the harness straight
  from the fork RPC (`getTokenAccountsByOwner`), not from the agent's last
  `wallet_status` call: right after a deal transaction the fork can briefly
  answer with an empty account list, which reads as 0 USDC. A 0 reading
  while the previous balance was positive is retried as a read race.
- **ADK quirk.** The agent instruction must not contain `{...}` — ADK treats
  braces as session-state placeholders and throws `Context variable not
  found`. MCP tool responses arrive wrapped as
  `{content: [{type: 'text', text: '<JSON>'}]}`; the harness parses the
  inner JSON before checking it.

## Full run output

Real model run, 2026-12-09, `gemini-3.1-flash-lite`, Node 24.22.1,
`@google/adk` 2.5.0, `@google/genai` 2.32.0,
`@modelcontextprotocol/sdk` 1.32.2, surfpool 1.9.0. Buyer
`2NswYzEoYUFvFwgaQ3Q7WTZej9iP2jDGd5m1WLRd9JD6` starts at 5 USDC; seller
`DvpoHd6DgtmYuMVQpjzLM6h9gUZ53RQpiPzsVrU1g7gE`. (The long `wallet_status`
JSON blobs are trimmed to their balance here; the checks below are the
harness's verbatim output.)

```text
> google-adk-bond-agent@0.1.0 start
> tsx src/index.ts --mcp-config /tmp/bond-v2-demo-biTd36/mcp-config.json

--- agent: scene 1: open a no-deliver deal
  tool call: wallet_status {}                                    -> balances: 5 USDC
  tool call: bond_v2_quote {"url":"http://127.0.0.1:8791"}       -> result: ok, price 2.5 USDC, sellerBond 0.5 USDC, depositNow 0.2 USDC
  tool call: bond_v2_start {"input":"Agent402 demo: no-deliver","url":"http://127.0.0.1:8791"}
    -> result: opened, deal DXHr99c4Y4Ni7sSsLNGR2q2kpY7HW9XiPFKvHj2Qyeso
       transaction wUcZ24aUukUFoQ9Y1fBMeaGhAYGpoPfewBkfQSjMRRruyZjKxacx8jnL6Pnd4YDBjKyVFz2poz6ztnUpyA1vBUV
  tool call: wallet_status {}                                    -> balances: 4.8 USDC
--- agent says: quote terms (price 2.5, bond 0.5, deposit 0.2); deal opened; balance before 5 USDC, after 4.8 USDC
ok   scene 1 open: agent finished
ok   scene 1 open: quote accepted
ok   scene 1 open: deal opened
ok   scene 1 open: deal address returned (DXHr99c4Y4Ni7sSsLNGR2q2kpY7HW9XiPFKvHj2Qyeso)
  buyer USDC: before open 5 -> after open 4.8
ok   scene 1 open: buyer -0.2 USDC (deposit locked)
  fork clock moved past deliver_by + grace for DXHr99c4Y4Ni7sSsLNGR2q2kpY7HW9XiPFKvHj2Qyeso

--- agent: scene 1: settle the no-deliver deal
  tool call: wallet_status {}                                    -> balances: 4.8 USDC
  tool call: bond_v2_settle {"deal":"DXHr99c4Y4Ni7sSsLNGR2q2kpY7HW9XiPFKvHj2Qyeso"}
    -> result: done, transaction 2Wt18ZFBFEzpm2MXS82phNsyfDheDL69skL1321GCAPEjyKpEqtNuGXYpXCo7M8WMkutrzwhyKSPFoPS6QCUPTzr
  tool call: wallet_status {}                                    -> balances: 5.5 USDC
--- agent says: deal settled; balance before settle 4.8 USDC, after settle 5.5 USDC
ok   scene 1 settle: agent finished
ok   scene 1 settle: settled and claimed
  buyer USDC: after settle 5.5
ok   scene 1 settle: buyer net +0.5 USDC (deposit + seller bond)

--- agent: scene 2: open a delivered deal
  tool call: wallet_status {}                                    -> balances: 5.5 USDC
  tool call: bond_v2_quote {"url":"http://127.0.0.1:8791"}       -> result: ok, price 2.5 USDC, sellerBond 0.5 USDC, depositNow 0.2 USDC
  tool call: bond_v2_start {"input":"Agent402 demo: delivered","url":"http://127.0.0.1:8791"}
    -> result: opened, deal Eyp1tW2WTidpH6GFqiK19xt3vaoW8faWmvWMd3vcyVnK
       transaction 4ni1SBfZsjNeQeYdLrFCbgVboaSitx1VX4pBm8aFSj67caeQ58c7vNSu1CjRU39hynwUVRzq6nTXJfSW7TwYm8Nx
  tool call: wallet_status {}                                    -> balances: 5.3 USDC
--- agent says: deal opened; balance before 5.5 USDC, after 5.3 USDC
ok   scene 2 open: agent finished
ok   scene 2 open: quote accepted
ok   scene 2 open: deal opened
ok   scene 2 open: deal address returned (Eyp1tW2WTidpH6GFqiK19xt3vaoW8faWmvWMd3vcyVnK)

--- agent: scene 2: verify, accept, settle
  tool call: wallet_status {}                                    -> balances: 5.3 USDC
  tool call: bond_v2_result {"url":"http://127.0.0.1:8791","deal":"Eyp1tW2WTidpH6GFqiK19xt3vaoW8faWmvWMd3vcyVnK"}
    -> result: verified, work "AGENT402 DEMO: DELIVERED",
       outputHash 26ca4580a7d8cfa9221a1b55e1692f34d317fd063825579355f5a5c86575accc
  tool call: bond_v2_accept {"deal":"Eyp1tW2WTidpH6GFqiK19xt3vaoW8faWmvWMd3vcyVnK","url":"http://127.0.0.1:8791"}
    -> result: accepted, balancePaid 2.3 USDC
       transaction 3NT9DzcfXL6wMXyFp9wCDw9gcxhmCsCRWa8sMfFYgjEoKwk9qVmbYEZxP4ByDGSKdWHj7e9Hdk27q712hSEBPHs8
  tool call: bond_v2_settle {"deal":"Eyp1tW2WTidpH6GFqiK19xt3vaoW8faWmvWMd3vcyVnK"}
    -> result: done
       transaction 3uwEnXgxjqQRiKScss3kF5kqxFYDJsiKweRcm7WEeQrZJckEeGgE6teEcFeXCHZNx2wYeiAiSKWYnJpMBjXSNv37
  tool call: wallet_status {}                                    -> balances: 3 USDC
--- agent says: verified, accepted, settled; balance before 5.3 USDC, after 3.0 USDC
ok   scene 2 close: agent finished
ok   scene 2 close: result verified against the on-chain output hash
ok   scene 2 close: delivered work is the upper-cased input (AGENT402 DEMO: DELIVERED)
ok   scene 2 close: accepted, balance paid
ok   scene 2 close: settled, deal closed
  buyer USDC: before scene 2 5.5 -> after 3
ok   scene 2 close: buyer net -2.5 USDC (price paid)

all checks passed
```

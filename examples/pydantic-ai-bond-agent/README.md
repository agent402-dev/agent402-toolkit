# Pydantic AI buyer on the Bond v2 local fork

A Pydantic AI agent buys two uppercase echo jobs from the demo seller. For each job it sees all five MCP tools together and chooses the next tool and its arguments. The harness reads the buyer's USDC from Surfpool, advances the clock after opening the missing-delivery job, and independently checks the balance changes and closure of both deal accounts.

## Set up from a fresh clone

Use Python 3.12, Node.js 20.6 or newer, [Surfpool 1.7.0](https://github.com/solana-foundation/surfpool/releases/tag/v1.7.0), and [llama.cpp b7406](https://github.com/ggml-org/llama.cpp/releases/tag/b7406). Put the release binaries for your platform on your PATH. On Windows, use WSL2. Run the following from the repository root.

```sh
npm ci
python3.12 -m venv /tmp/bond-agent-venv
/tmp/bond-agent-venv/bin/python -m pip install -r examples/pydantic-ai-bond-agent/requirements.txt
curl -fL --retry 2 -o /tmp/bond-qwen.gguf \
  https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf
```

The model is Qwen3-4B-Instruct-2507, Q4_K_M, SHA-256 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`. The model download takes about 2.5 GB. The agent uses the local llama.cpp OpenAI-compatible endpoint.

## Run both jobs

1. In terminal 1, start the local fork and leave it running.

   ```sh
   surfpool start --network mainnet --no-tui
   ```

2. In terminal 2, start the upstream demo and leave it running.

   ```sh
   npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
   ```

   Copy the **public address** after `demo buyer` and the **config path** on the line beginning `MCP server config (stdio)`. Leave the config in its original temp directory. The seller creates and funds throwaway wallets on the fork.

3. In terminal 3, start the model server.

   ```sh
   llama-server -m /tmp/bond-qwen.gguf --alias Qwen3-4B-Instruct-2507 \
     --jinja -c 8192 -np 1 --host 127.0.0.1 --port 8080
   ```

4. In terminal 4, substitute the two values from terminal 2.

   ```sh
   /tmp/bond-agent-venv/bin/python examples/pydantic-ai-bond-agent/agent.py \
     /tmp/bond-v2-demo-XXXXXX/mcp-config.json PUBLIC_DEMO_BUYER
   ```

   If your environment prohibits the Unix sockets used by the tsx CLI, start the same seller with `node --import tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve` and add `--node-loader` to the agent invocation. This launches the same printed MCP server entry point via Node's tsx loader.

5. Stop the seller with Ctrl+C after the second run so it removes its temporary buyer key. Stop Surfpool and llama-server with Ctrl+C. Start a fresh seller session before repeating the example to reset the throwaway balances and daily spend history.

llama.cpp b7406 cannot compile the 16,384-character maximum in the job input schema. The model sees a 64-character maximum for these two short echo jobs. The MCP server validates its original schema.

## Reading the output

Each `model ->` line records a model-selected MCP invocation. Each `MCP <-` line records what pay-mcp returned. The agent receives the observed post-open and post-settlement balances along with the tool results. Its final response is followed by the harness's independent checks.

| Job input | At open | At settlement | Buyer net |
| --- | ---: | ---: | ---: |
| `no-deliver` | −0.2 USDC | +0.7 USDC, comprising the deposit and seller bond | +0.5 USDC |
| `hello buyer` | −0.2 USDC | Deal closes after the agent verifies `HELLO BUYER` and pays the 2.3 USDC balance at acceptance | −2.5 USDC |

The agent accepts only the original demo config with a loopback RPC, loopback seller and the temporary buyer key path from that session. It passes through the printed environment and sets `X402_BOND_CONFIRM_ABOVE_USD=3` for the local demo. The harness never reads the buyer key.

## Verified integration tests

Tested on December 5, 2026.

### Runtime environment

- Ubuntu Linux
- Node.js 22.23.5
- npm 10.9.9
- Groq model: qwen/qwen3.8-27b

### Test results

| Test | Result |
| --- | --- |
| Live x402 endpoint inspection | PASS |
| Valid endpoint returns fixes: 0 | PASS |
| USDC pricing extraction | PASS |
| Broken local x402 endpoint | PASS |
| Malformed payment requirements return fixes: 1 | PASS |
| Agent refuses payment when fixes > 0 | PASS |

Both demonstrations completed successfully.

Nothing was signed or paid.
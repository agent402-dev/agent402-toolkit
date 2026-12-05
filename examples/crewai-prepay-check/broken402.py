"""A tiny local server that answers a deliberately broken x402 402.

Run it, then check it with the example:

    python broken402.py                          # serves http://127.0.0.1:8402/paid
    python main.py http://127.0.0.1:8402/paid     # the agent must refuse to pay

The PaymentRequired below is broken on purpose: the amount is "0" and the
Solana option has no extra.feePayer, so the check reports fixes > 0.
"""

import base64
import json
from http.server import BaseHTTPRequestHandler, HTTPServer

PAYMENT_REQUIRED = {
    "x402Version": 2,
    "resource": {"url": "http://127.0.0.1:8402/paid", "description": "Broken demo endpoint", "mimeType": "application/json"},
    "accepts": [{
        "scheme": "exact",
        "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        "amount": "0",  # broken: a zero price
        "payTo": "11111111111111111111111111111111",
        "maxTimeoutSeconds": 60,
        "extra": {},  # broken: no feePayer
    }],
}
HEADER = base64.b64encode(json.dumps(PAYMENT_REQUIRED).encode()).decode()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("payment-required", HEADER)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8402), Handler).serve_forever()

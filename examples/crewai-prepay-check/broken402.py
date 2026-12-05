"""A tiny local server that answers a BROKEN x402 402, for testing.

The payment option itself is fine, but resource.url is http, not https —
exactly one "fix" finding (resource_url_http). Run:

    python broken402.py                       # serves http://127.0.0.1:8402/paid
    python main.py http://127.0.0.1:8402/paid  # the agent says it will not pay
"""

import base64
import json
from http.server import BaseHTTPRequestHandler, HTTPServer

PAYLOAD = {
    "x402Version": 2,
    "resource": {"url": "http://seller.example.com/paid", "description": "Paid report", "mimeType": "application/json"},
    "accepts": [
        {
            "scheme": "exact",
            "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
            "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            "amount": "2000",
            "payTo": "11111111111111111111111111111111",
            "maxTimeoutSeconds": 60,
            "extra": {"feePayer": "2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4"},
        }
    ],
}
BODY = json.dumps(PAYLOAD).encode()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("PAYMENT-REQUIRED", base64.b64encode(BODY).decode())
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(BODY)))
        self.end_headers()
        self.wfile.write(BODY)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8402), Handler).serve_forever()

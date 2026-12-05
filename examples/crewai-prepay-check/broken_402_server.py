"""A local endpoint that answers a broken 402, to see the agent refuse to pay.

Usage: python broken_402_server.py  (then: python main.py http://127.0.0.1:4021/paid)
Its PAYMENT-REQUIRED header is not valid base64 JSON, so no x402 client can pay it.
"""

from http.server import BaseHTTPRequestHandler, HTTPServer


class Broken402(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(402)
        self.send_header("PAYMENT-REQUIRED", "this-is-not-base64-json")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "payment required"}')


if __name__ == "__main__":
    print("Broken 402 on http://127.0.0.1:4021/paid (Ctrl+C to stop)")
    HTTPServer(("127.0.0.1", 4021), Broken402).serve_forever()

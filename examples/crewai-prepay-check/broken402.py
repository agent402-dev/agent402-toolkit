"""A local server that answers a broken 402, for the negative demo.

It replies HTTP 402 with a plain JSON error body and no PAYMENT-REQUIRED
header, so the checker reports fixes > 0 and the agent refuses to pay.

Run:  python broken402.py        (listens on http://127.0.0.1:8402/paid)
Then: python main.py http://127.0.0.1:8402/paid
"""

import http.server
import json

PORT = 8402


class Broken402Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"error": "payment required"}).encode()
        self.send_response(402)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    print(f"Broken 402 server on http://127.0.0.1:{PORT}/paid (Ctrl+C to stop)")
    http.server.HTTPServer(("127.0.0.1", PORT), Broken402Handler).serve_forever()

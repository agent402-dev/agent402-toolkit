"""A local endpoint with a broken 402: it answers 402 but sends no PAYMENT-REQUIRED header.

    python broken_402_server.py

The check reports one fix (header_missing), so the agent says it will not pay.
"""

from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = 8402


class Broken402(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"payment required\n")


if __name__ == "__main__":
    print(f"broken 402 at http://127.0.0.1:{PORT}/paid  (Ctrl+C stops it)")
    HTTPServer(("127.0.0.1", PORT), Broken402).serve_forever()

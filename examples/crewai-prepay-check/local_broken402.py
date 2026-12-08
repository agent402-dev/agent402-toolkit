"""A tiny local server that answers a deliberately broken 402 over HTTPS.

Serves a self-signed certificate so the example can exercise the
HTTPS code path of the pre-pay check tool against a broken 402.

Run it, then point the example at it:

    python local_broken402.py          # serves https://127.0.0.1:8443/paid
    python main.py https://127.0.0.1:8443/paid

The PAYMENT-REQUIRED header is not decodable, so the pre-pay check
reports fixes > 0 and the agent says it will not pay.

Because the certificate is self-signed, set NODE_EXTRA_CA_CERTS to the
path of `localhost.pem` (generated on first run) or run with
NODE_TLS_REJECT_UNAUTHORIZED=0 for the local test only.
"""

import os
import ssl
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer

CERT_FILE = os.path.join(tempfile.gettempdir(), "agent402-localhost.pem")
KEY_FILE = os.path.join(tempfile.gettempdir(), "agent402-localhost-key.pem")


def _ensure_cert() -> None:
    """Generate a self-signed cert for localhost if one doesn't exist."""
    if os.path.exists(CERT_FILE) and os.path.exists(KEY_FILE):
        return
    subprocess.run(
        [
            "openssl", "req", "-x509", "-newkey", "rsa:2048",
            "-keyout", KEY_FILE, "-out", CERT_FILE,
            "-days", "1", "-nodes",
            "-subj", "/CN=localhost",
            "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
        ],
        capture_output=True,
        check=False,
    )


class Broken402(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("PAYMENT-REQUIRED", "not-a-valid-payload")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "payment required"}')

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    _ensure_cert()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(CERT_FILE, KEY_FILE)
    server = HTTPServer(("127.0.0.1", 8443), Broken402)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    print("Serving a broken 402 on https://127.0.0.1:8443/paid (Ctrl+C to stop)")
    print(f"Certificate: {CERT_FILE}")
    print("For the CLI check to trust it, set:")
    print(f"  export NODE_EXTRA_CA_CERTS={CERT_FILE}")
    server.serve_forever()

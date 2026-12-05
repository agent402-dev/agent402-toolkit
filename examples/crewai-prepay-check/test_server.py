import json
import ssl

from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import trustme


HOST = "127.0.0.1"
PORT = 8443


class BrokenPaymentHandler(BaseHTTPRequestHandler):

    def do_GET(self):
        body = json.dumps(
            {
                "error": "Payment required",
            }
        ).encode("utf-8")

        self.send_response(402)

        # Deliberately malformed x402 payment requirements.
        self.send_header(
            "PAYMENT-REQUIRED",
            "invalid-payment-requirements",
        )

        self.send_header(
            "Content-Type",
            "application/json",
        )

        self.send_header(
            "Content-Length",
            str(len(body)),
        )

        self.end_headers()

        self.wfile.write(body)


def main():
    certificate_authority = trustme.CA()

    certificate = certificate_authority.issue_cert(
        "localhost",
        "127.0.0.1",
    )

    ca_path = (
        Path(__file__).resolve().parent
        / "test-ca.pem"
    )

    certificate_authority.cert_pem.write_to_path(
        ca_path
    )

    context = ssl.SSLContext(
        ssl.PROTOCOL_TLS_SERVER
    )

    certificate.configure_cert(context)

    server = HTTPServer(
        (HOST, PORT),
        BrokenPaymentHandler,
    )

    server.socket = context.wrap_socket(
        server.socket,
        server_side=True,
    )

    print(
        f"Broken x402 endpoint: https://{HOST}:{PORT}/paid",
        flush=True,
    )

    print(
        f"Test CA certificate: {ca_path}",
        flush=True,
    )

    try:
        server.serve_forever()

    except KeyboardInterrupt:
        pass

    finally:
        server.server_close()


if __name__ == "__main__":
    main()
"""Local server answering a deliberately broken 402 (HTTP or local TLS)."""

import argparse
import datetime
import ipaddress
import ssl
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer


class Broken402(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("PAYMENT-REQUIRED", "not-a-valid-payload")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "payment required"}')

    def log_message(self, *args):
        pass


def _make_self_signed_cert() -> tuple[str, str]:
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID
    except ImportError as exc:
        raise RuntimeError(
            "TLS fixture requires `cryptography` installed in the Python environment."
        ) from exc

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")]
    )
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    cert_file = tempfile.NamedTemporaryFile(delete=False, suffix=".pem")
    key_file = tempfile.NamedTemporaryFile(delete=False, suffix=".key")
    cert_file.write(cert.public_bytes(serialization.Encoding.PEM))
    key_file.write(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.EncryptionAlgorithm.NoEncryption(),
        )
    )
    cert_file.close()
    key_file.close()
    return cert_file.name, key_file.name


def main() -> None:
    parser = argparse.ArgumentParser(description="Broken 402 local test server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8402)
    parser.add_argument("--tls", action="store_true", help="Serve over HTTPS using a temporary self-signed cert")
    args = parser.parse_args()

    httpd = HTTPServer((args.host, args.port), Broken402)
    scheme = "http"
    if args.tls:
        cert_path, key_path = _make_self_signed_cert()
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(certfile=cert_path, keyfile=key_path)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print(f"Serving a broken 402 on {scheme}://{args.host}:{args.port}/paid (Ctrl+C to stop)")
    httpd.serve_forever()


if __name__ == "__main__":
    main()

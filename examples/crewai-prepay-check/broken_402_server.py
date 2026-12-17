from http.server import BaseHTTPRequestHandler, HTTPServer


class Broken402Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(402)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "Payment Required - missing x402 headers"}')

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", 8402), Broken402Handler)
    print("Broken 402 server running on http://127.0.0.1:8402")
    server.serve_forever()

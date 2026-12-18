#!/usr/bin/env bash
# Self-check for the CrewAI pre-pay check example.
#
# Starts the local broken-402 server, runs the same check the tool runs,
# and asserts the documented behaviour. No wallet, no key, no payment: the
# check sends one request without a payment header. Needs Node 18+ (npx)
# and Python 3.10+.
#
# Usage: ./verify.sh            (from this directory)
#        PORT=8502 ./verify.sh

set -u

PORT="${PORT:-8402}"
PAY_SERVER_VERSION="0.15.0"
DIR="$(cd "$(dirname "$0")" && pwd)"
BASE="http://127.0.0.1:${PORT}"
fail() { echo "FAIL: $1" >&2; exit 1; }

command -v npx >/dev/null 2>&1 || fail "npx not found: Node 18+ is required."

# Run npx from a neutral directory: inside an npm workspaces repo npx would
# resolve @agent402-dev/pay-server to the local workspace package instead of
# the published one (same reason the tool runs it from a temp directory).
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"; [ -n "${SRV_PID:-}" ] && kill "$SRV_PID" 2>/dev/null' EXIT

python3 "$DIR/local_broken402.py" >/dev/null 2>&1 &
SRV_PID=$!
for _ in $(seq 1 20); do
  curl -s -o /dev/null "$BASE/paid" && break
  sleep 0.25
done
curl -s -o /dev/null "$BASE/paid" || fail "local broken-402 server did not start on ${BASE}"

report() {
  (cd "$WORK" && timeout 180 npx -y "@agent402-dev/pay-server@${PAY_SERVER_VERSION}" check "$1" --json 2>/dev/null)
}

echo "== broken 402 on ${BASE}/paid (expect fixes: 1, header_undecodable) =="
broken="$(report "${BASE}/paid")"
echo "$broken" | python3 -c '
import json, sys
r = json.load(sys.stdin)
codes = [f["code"] for f in r["findings"] if f["level"] == "fix"]
assert r["fixes"] == 1, "expected fixes 1, got %s" % r["fixes"]
assert codes == ["header_undecodable"], "expected [header_undecodable], got %s" % (codes,)
assert r["signedOrPaid"] is False, "check must not sign or pay"
print("ok: fixes=1, header_undecodable, signedOrPaid=false")
' || fail "broken-402 check did not report the documented result"

echo "== URL gate: https ok, loopback http ok, any other http refused =="
python3 - "$DIR/tool.py" <<'PY' || fail "URL gate did not match the documented rule"
import re, sys

src = open(sys.argv[1]).read()
func = re.search(r"def _checkable\(.*?(?=class )", src, re.S).group(0)
consts = "\n".join(
    line for line in src.splitlines()
    if line.startswith(("PAY_SERVER_PACKAGE", "LOOPBACK_HOSTS", "CHECK_TIMEOUT_SECONDS"))
)
ns = {}
exec("from urllib.parse import urlparse\n" + consts + "\n" + func, ns)
assert ns["_checkable"]("https://example.com/paid") is True, "https must be checkable"
assert ns["_checkable"]("http://127.0.0.1:8402/paid") is True, "loopback http must be checkable"
assert ns["_checkable"]("http://example.com/paid") is False, "non-loopback http must be refused"
print("ok: https ok, loopback http ok, other http refused")
PY

echo "PASS: example behaves as documented (pay-server ${PAY_SERVER_VERSION})"
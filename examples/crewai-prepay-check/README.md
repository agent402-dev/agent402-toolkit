# CrewAI pre-pay check example

Check an x402 paid endpoint before paying (`fixes > 0` means do not pay; no wallet, no signing, no payment).

## Modes & files
- `tool.py`: `PrepayCheckTool` with origin lock, optional `--strict-https`, fail-closed JSON validation, and read-only cache.
- `main.py`: CLI supporting `--check-only` and `--strict-https`, plus CrewAI agent mode.
- `local_broken402.py`: local broken 402 test server (HTTP or `--tls`).
- `test_tool.py`: regression tests (`python -m unittest discover -s . -p "test_*.py" -v`).

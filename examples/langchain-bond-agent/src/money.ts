const SCALE = 1_000_000n;

/** USDC base units (6 decimals) as a decimal string, always 6 fractional digits. */
export function formatMicro(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(6, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** A signed delta. Positive values get an explicit plus. */
export function formatSigned(micro: bigint): string {
  if (micro > 0n) return `+${formatMicro(micro)}`;
  return formatMicro(micro);
}

/**
 * Parse a wallet_status USDC string such as "5 USDC" or "4.8 USDC".
 * Fractional digits beyond 6 are rejected so a display value cannot round into a different base-unit amount.
 */
export function parseUsdcMicro(text: string): bigint {
  const m = text.trim().match(/^(-?)(\d+)(?:\.(\d+))?\s+USDC$/);
  if (!m) throw new Error(`not a USDC amount: ${JSON.stringify(text)}`);
  const frac = m[3] ?? "";
  if (frac.length > 6) throw new Error(`USDC amount has more than 6 decimals: ${JSON.stringify(text)}`);
  const micro = BigInt(m[2]) * SCALE + BigInt(frac.padEnd(6, "0") || "0");
  return m[1] === "-" ? -micro : micro;
}

export function expectDelta(label: string, before: bigint, after: bigint, expected: bigint): void {
  const delta = after - before;
  if (delta !== expected) {
    throw new Error(
      `${label}: USDC change ${formatSigned(delta)} expected ${formatSigned(expected)} ` +
        `(before ${formatMicro(before)}, after ${formatMicro(after)})`,
    );
  }
}

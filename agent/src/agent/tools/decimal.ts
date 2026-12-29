/**
 * Decimal-safe helpers for money. The v2 Data API serializes `amount` as a JSON
 * **number** (spec-1 `numeric(19,2)`), but we must never do float arithmetic on
 * money. We normalize each number to an exact 2-decimal string, then accumulate
 * in integer "minor units" (scaled by 1e2) using BigInt, and format back to a
 * fixed-2-decimal string.
 */
const SCALE = 2;

/**
 * Normalizes a Data-API `amount` (a JSON number with up to 2 decimals) to an
 * exact decimal string with 2 fractional digits, WITHOUT scientific notation.
 * Throws if the number cannot be represented exactly within 2 decimals (which
 * would indicate corrupt data, since the column is `numeric(19,2)`).
 */
export function amountNumberToDecimalString(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error('amount is not a finite number');
  }
  // `toFixed(2)` renders without scientific notation and bounds the scale to 2.
  const fixed = value.toFixed(SCALE);
  // Guard against silent rounding: the number must already fit in <= 2 dp.
  if (Number.parseFloat(fixed) !== value) {
    throw new Error('amount has more precision than the 2-decimal column');
  }
  return fixed;
}

/** Converts a decimal string (<= 2 dp) to scaled integer minor units (BigInt). */
export function toMinorUnits(amount: string): bigint {
  const negative = amount.startsWith('-');
  const unsigned = negative ? amount.slice(1) : amount;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const fracPadded = (fracPart + '0'.repeat(SCALE)).slice(0, SCALE);
  const combined = `${intPart}${fracPadded}`.replace(/^0+(?=\d)/, '');
  const value = BigInt(combined === '' ? '0' : combined);
  return negative ? -value : value;
}

/** Formats scaled integer minor units (BigInt) back to a 2-dp decimal string. */
export function fromMinorUnits(minor: bigint): string {
  const negative = minor < 0n;
  const abs = (negative ? -minor : minor).toString().padStart(SCALE + 1, '0');
  const intPart = abs.slice(0, abs.length - SCALE);
  const fracPart = abs.slice(abs.length - SCALE);
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

/** Sums a list of decimal strings exactly (no float), returning a 2-dp string. */
export function sumDecimalStrings(amounts: string[]): string {
  const total = amounts.reduce((acc, a) => acc + toMinorUnits(a), 0n);
  return fromMinorUnits(total);
}

/**
 * Subtracts `b` from `a` exactly (no float), returning a 2-dp string. The
 * result may be negative (e.g. `'10.00' - '30.00' === '-20.00'`); the BigInt
 * minor-units path and `fromMinorUnits` handle the sign correctly.
 */
export function subtractDecimalStrings(a: string, b: string): string {
  return fromMinorUnits(toMinorUnits(a) - toMinorUnits(b));
}

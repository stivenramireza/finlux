import { z } from 'zod';
import {
  TransactionCurrency,
  TransactionType,
} from '../../data-api/transaction.types.js';

/** The canonical shape every amount must end up as: a plain decimal string. */
const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

/**
 * Coerces a model-supplied `amount` into a plain decimal **string** WITHOUT
 * doing any arithmetic or ever using a float as the final value. The model
 * occasionally emits the wrong JSON *shape* — a number (`20`, `20.5`), or a
 * single-property wrapper object (`{"value":"20"}`) — instead of the plain
 * decimal string the prompt asks for. This normalizes only the *shape*; the
 * resulting string is validated by the pattern below (≤ 2 decimals, matching
 * the v2 `numeric(19,2)` column), so precision is preserved.
 */
function canonicalizeAmount(input: unknown): string | null {
  if (typeof input === 'string') {
    return input.trim();
  }
  if (typeof input === 'number') {
    return numberToDecimalString(input);
  }
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    for (const key of ['value', 'amount'] as const) {
      if (key in record) {
        const inner = record[key];
        if (typeof inner === 'string') {
          return inner.trim();
        }
        if (typeof inner === 'number') {
          return numberToDecimalString(inner);
        }
      }
    }
  }
  return null;
}

/**
 * Converts a finite JS number into a plain decimal string (no scientific
 * notation) with at most 2 fractional digits, or `null` if it cannot be
 * represented exactly within that scale.
 */
function numberToDecimalString(value: number): string | null {
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  const fixed = value.toFixed(2);
  if (Number.parseFloat(fixed) !== value) {
    return null;
  }
  return fixed.replace(/\.?0+$/, '');
}

/**
 * Positive decimal string with at most 2 fractional digits (matches the v2
 * `numeric(19,2)` column). Tolerant of the model's occasional wrong *shape*.
 */
export const amountSchema = z.preprocess(
  (input) => canonicalizeAmount(input) ?? input,
  z
    .string({ message: 'amount must be a decimal string, e.g. "20.00"' })
    .max(25)
    .regex(
      AMOUNT_PATTERN,
      'amount must be a decimal with at most 2 fractional digits',
    )
    .regex(/[1-9]/, 'amount must be strictly positive'),
);

/**
 * Converts a validated decimal `amount` string to the JSON **number** the v2
 * Data API expects (`numeric(19,2)`). The string has already passed
 * `amountSchema` (≤ 2 dp, positive), so `Number(...)` is exact within 2 dp.
 */
export function amountStringToNumber(amount: string): number {
  return Number(amount);
}

/** A `YYYY-MM-DD` calendar day. */
export const calendarDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

/** v4 uuid (transaction/conversation ids stay uuid in v2). */
export const uuidSchema = z.string().uuid();

/** Read-only view of a transaction returned to the agent (amount as string). */
export const transactionOutputSchema = z.object({
  id: z.string(),
  amount: z.string(),
  type: z.enum(TransactionType),
  currency: z.enum(TransactionCurrency),
  date: z.string(),
  description: z.string().nullable(),
});

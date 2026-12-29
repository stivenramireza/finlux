import { z } from 'zod';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import { amountNumberToDecimalString } from './decimal.js';
import {
  TransactionCurrency,
  TransactionType,
} from '../../data-api/transaction.types.js';
import {
  amountSchema,
  amountStringToNumber,
  calendarDaySchema,
  uuidSchema,
} from './schemas.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({
  id: uuidSchema,
  amount: amountSchema,
  type: z.enum(TransactionType),
  currency: z.enum(TransactionCurrency),
  date: calendarDaySchema,
  description: z.string().max(500).optional(),
});

/**
 * Replaces one of the caller's transactions via `PATCH /rest/transactions`.
 * Treated as a full replace of the mutable fields, so the agent supplies the
 * complete record (an omitted `description` clears it). A non-owned id surfaces
 * as `not-found` (RLS filters it; PATCH touches 0 rows). Token comes from the
 * server-side context (Layer 1).
 */
export function createUpdateTransactionTool(client: DataApiClient): AgentTool {
  return {
    name: 'update-transaction',
    description:
      "Replace one of the caller's own transactions by id. This is a full replace: provide ALL fields (amount, type, currency, date, and description) with their final values. An omitted description clears it.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'transaction uuid' },
        amount: {
          type: 'string',
          description:
            'The amount as a plain decimal string, e.g. "20.00" — never an object, number, or currency symbol.',
        },
        type: { type: 'string', enum: ['income', 'expense'] },
        currency: { type: 'string', enum: ['COP', 'USD'] },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        description: { type: 'string' },
      },
      required: ['id', 'amount', 'type', 'currency', 'date'],
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      const updated = await client.updateTransaction(
        args.id,
        {
          amount: amountStringToNumber(args.amount),
          type: args.type,
          currency: args.currency,
          date: args.date,
          description: args.description ?? null,
        },
        context.token,
      );
      return {
        id: updated.id,
        amount: amountNumberToDecimalString(updated.amount),
        type: updated.type,
        currency: updated.currency,
        date: updated.date,
        description: updated.description,
      };
    },
  };
}

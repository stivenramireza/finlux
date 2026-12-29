import { z } from 'zod';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import { amountNumberToDecimalString } from './decimal.js';
import { TransactionType } from '../../data-api/transaction.types.js';
import { calendarDaySchema } from './schemas.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({
  type: z.enum(TransactionType).optional(),
  dateFrom: calendarDaySchema.optional(),
  dateTo: calendarDaySchema.optional(),
});

/**
 * Lists the caller's transactions, optionally filtered by type and/or an
 * inclusive date range. Reaches data ONLY via the v2 Data API, forwarding the
 * caller's JWT from the server-side `ToolContext` (Layer 1 — `userId`/token are
 * never tool inputs). `amount` is normalized from the Data API number back to a
 * decimal string for the model.
 */
export function createListTransactionsTool(client: DataApiClient): AgentTool {
  return {
    name: 'list-transactions',
    description:
      "List the caller's own transactions, optionally filtered by type (income/expense) and/or an inclusive date range (YYYY-MM-DD).",
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['income', 'expense'] },
        dateFrom: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
        dateTo: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
      },
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      const rows = await client.listTransactions(
        { type: args.type, dateFrom: args.dateFrom, dateTo: args.dateTo },
        context.token,
      );
      return {
        transactions: rows.map((tx) => ({
          id: tx.id,
          amount: amountNumberToDecimalString(tx.amount),
          type: tx.type,
          currency: tx.currency,
          date: tx.date,
          description: tx.description,
        })),
      };
    },
  };
}

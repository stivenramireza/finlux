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
} from './schemas.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({
  amount: amountSchema,
  type: z.enum(TransactionType),
  currency: z.enum(TransactionCurrency),
  date: calendarDaySchema,
  description: z.string().max(500).optional(),
});

/**
 * Creates a transaction for the caller via `POST /rest/transactions`. This is
 * the ONLY write-create path for natural-language capture; the system prompt
 * gates it behind explicit user confirmation (the tool performs no confirmation
 * logic). Any suggested category is folded into `description`. The owner is set
 * server-side (`auth.uid()`) — this never sends `user_id`. Token comes from the
 * server-side context (Layer 1). `amount` is sent to the Data API as a number.
 */
export function createCreateTransactionTool(client: DataApiClient): AgentTool {
  return {
    name: 'create-transaction',
    description:
      'Create (save) a transaction for the caller. Only call this AFTER the user has explicitly confirmed the draft. Fold any category label into the description.',
    inputSchema: {
      type: 'object',
      properties: {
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
      required: ['amount', 'type', 'currency', 'date'],
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      const created = await client.createTransaction(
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
        id: created.id,
        amount: amountNumberToDecimalString(created.amount),
        type: created.type,
        currency: created.currency,
        date: created.date,
        description: created.description,
      };
    },
  };
}

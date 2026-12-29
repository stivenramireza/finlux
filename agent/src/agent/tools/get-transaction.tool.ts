import { z } from 'zod';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import { amountNumberToDecimalString } from './decimal.js';
import { uuidSchema } from './schemas.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({ id: uuidSchema });

/**
 * Fetches one of the caller's transactions by id via the v2 Data API. A
 * non-owned or missing id surfaces as `not-found` (RLS returns `[]`), never
 * disclosing another user's data. Token comes from the server-side context.
 */
export function createGetTransactionTool(client: DataApiClient): AgentTool {
  return {
    name: 'get-transaction',
    description: "Get one of the caller's own transactions by its id.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'transaction uuid' } },
      required: ['id'],
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      const tx = await client.getTransaction(args.id, context.token);
      return {
        id: tx.id,
        amount: amountNumberToDecimalString(tx.amount),
        type: tx.type,
        currency: tx.currency,
        date: tx.date,
        description: tx.description,
      };
    },
  };
}

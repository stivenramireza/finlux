import { z } from 'zod';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import { uuidSchema } from './schemas.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({ id: uuidSchema });

/**
 * Permanently deletes one of the caller's transactions via
 * `DELETE /rest/transactions?id=eq.<uuid>`. Scoped by the caller's JWT (RLS); a
 * non-owned or missing id surfaces as `not-found` and nothing is deleted. Token
 * comes from the server-side context (Layer 1).
 */
export function createDeleteTransactionTool(client: DataApiClient): AgentTool {
  return {
    name: 'delete-transaction',
    description:
      "Permanently delete one of the caller's own transactions by id.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'transaction uuid' } },
      required: ['id'],
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      await client.deleteTransaction(args.id, context.token);
      return { id: args.id, deleted: true };
    },
  };
}

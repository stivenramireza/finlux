import type { DataApiClient } from '../../data-api/data-api.client.js';
import { createListTransactionsTool } from './list-transactions.tool.js';
import { createGetTransactionTool } from './get-transaction.tool.js';
import { createCreateTransactionTool } from './create-transaction.tool.js';
import { createUpdateTransactionTool } from './update-transaction.tool.js';
import { createDeleteTransactionTool } from './delete-transaction.tool.js';
import { createSummarizeTransactionsTool } from './summarize-transactions.tool.js';
import { createGetCurrentDateTool } from './get-current-date.tool.js';
import type { ToolSet } from './tool.types.js';

/** Options for building the agent's tool allowlist. */
export interface BuildToolsOptions {
  /** IANA time zone used by `get-current-date` (e.g. `America/Bogota`). */
  timeZone?: string;
}

/**
 * Builds the closed allowlist of agent tools. The transaction tools are bound
 * to the v2 `DataApiClient` (PostgREST, never a DB); `get-current-date` is a
 * pure, non-user-scoped helper so the agent can resolve relative dates. Keyed
 * by tool name. There is deliberately NO money-movement tool.
 */
export function buildTransactionTools(
  client: DataApiClient,
  options: BuildToolsOptions = {},
): ToolSet {
  const tools = [
    createListTransactionsTool(client),
    createGetTransactionTool(client),
    createCreateTransactionTool(client),
    createUpdateTransactionTool(client),
    createDeleteTransactionTool(client),
    createSummarizeTransactionsTool(client),
    createGetCurrentDateTool(options.timeZone),
  ];
  return Object.fromEntries(tools.map((tool) => [tool.name, tool]));
}

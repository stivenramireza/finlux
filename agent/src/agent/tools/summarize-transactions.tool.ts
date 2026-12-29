import { z } from 'zod';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import {
  TransactionCurrency,
  TransactionType,
} from '../../data-api/transaction.types.js';
import { calendarDaySchema } from './schemas.js';
import {
  amountNumberToDecimalString,
  subtractDecimalStrings,
  sumDecimalStrings,
} from './decimal.js';
import type { AgentTool, ToolContext } from './tool.types.js';

const inputValidator = z.object({
  dateFrom: calendarDaySchema.optional(),
  dateTo: calendarDaySchema.optional(),
});

/**
 * Read-only aggregation over the caller's transactions, GROUPED BY CURRENCY.
 * Fetches rows via the v2 Data API (forwarding the caller's JWT), then per
 * currency returns the income sum, the expense sum, and the net balance
 * (income − expense) — all as exact decimal strings computed WITHOUT floating
 * point (the Data API number is normalized to a 2-dp string, then summed via
 * BigInt minor units). Currencies are never summed together (no FX). Token
 * comes from the server-side context (Layer 1).
 */
export function createSummarizeTransactionsTool(
  client: DataApiClient,
): AgentTool {
  return {
    name: 'summarize-transactions',
    description:
      "Summarize the caller's transactions grouped by currency, reporting per-currency income (sum of incomes), expense (sum of expenses), and net (income minus expense, the balance — may be negative), plus a count. Optionally filtered by an inclusive date range. Figures are exact decimal strings and are never combined across currencies.",
    inputSchema: {
      type: 'object',
      properties: {
        dateFrom: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
        dateTo: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
      },
    },
    validate: inputValidator,
    async execute(input: unknown, context: ToolContext) {
      const args = inputValidator.parse(input);
      const rows = await client.listTransactions(
        { dateFrom: args.dateFrom, dateTo: args.dateTo },
        context.token,
      );

      const groups = new Map<
        TransactionCurrency,
        { income: string[]; expense: string[]; count: number }
      >();
      for (const tx of rows) {
        const group = groups.get(tx.currency) ?? {
          income: [],
          expense: [],
          count: 0,
        };
        const amount = amountNumberToDecimalString(tx.amount);
        if (tx.type === TransactionType.INCOME) {
          group.income.push(amount);
        } else {
          group.expense.push(amount);
        }
        group.count += 1;
        groups.set(tx.currency, group);
      }

      const byCurrency = [...groups.entries()].map(([currency, group]) => {
        const income = sumDecimalStrings(group.income);
        const expense = sumDecimalStrings(group.expense);
        return {
          currency,
          income,
          expense,
          net: subtractDecimalStrings(income, expense),
          count: group.count,
        };
      });

      return { byCurrency };
    },
  };
}

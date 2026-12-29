import { describe, expect, it, vi } from 'vitest';
import type { DataApiClient } from '../../data-api/data-api.client.js';
import {
  type TransactionRow,
  TransactionCurrency,
  TransactionType,
} from '../../data-api/transaction.types.js';
import { buildTransactionTools } from './index.js';
import type { ToolContext } from './tool.types.js';

const CONTEXT: ToolContext = {
  userId: 'sub-abc-123',
  token: 'header.payload.signature',
};

/** A fully-stubbed DataApiClient with vi.fn() methods, plus handles to them. */
function mockClient(): {
  client: DataApiClient;
  mocks: {
    listTransactions: ReturnType<typeof vi.fn>;
    getTransaction: ReturnType<typeof vi.fn>;
    createTransaction: ReturnType<typeof vi.fn>;
    updateTransaction: ReturnType<typeof vi.fn>;
    deleteTransaction: ReturnType<typeof vi.fn>;
  };
} {
  const mocks = {
    listTransactions: vi.fn(),
    getTransaction: vi.fn(),
    createTransaction: vi.fn(),
    updateTransaction: vi.fn(),
    deleteTransaction: vi.fn(),
  };
  return { client: mocks as unknown as DataApiClient, mocks };
}

function txRow(over: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: 'sub-abc-123',
    amount: 20,
    type: TransactionType.EXPENSE,
    currency: TransactionCurrency.COP,
    date: '2025-01-10',
    description: 'lunch',
    created_at: 'x',
    updated_at: 'y',
    ...over,
  };
}

describe('transaction tools (v2)', () => {
  it('builds the closed allowlist with NO money-movement tool', () => {
    const tools = buildTransactionTools(mockClient().client);
    const names = Object.keys(tools).sort();
    expect(names).toEqual(
      [
        'create-transaction',
        'delete-transaction',
        'get-current-date',
        'get-transaction',
        'list-transactions',
        'summarize-transactions',
        'update-transaction',
      ].sort(),
    );
    expect(names).not.toContain('pay');
    expect(names).not.toContain('transfer');
  });

  describe('Layer 1 — token/userId are never tool inputs', () => {
    it('no tool input schema declares userId/token/accessToken', () => {
      const tools = buildTransactionTools(mockClient().client);
      for (const tool of Object.values(tools)) {
        const props = (tool.inputSchema.properties ?? {}) as Record<
          string,
          unknown
        >;
        expect(Object.keys(props)).not.toContain('userId');
        expect(Object.keys(props)).not.toContain('token');
        expect(Object.keys(props)).not.toContain('accessToken');
        expect(Object.keys(props)).not.toContain('user_id');
      }
    });
  });

  describe('list-transactions', () => {
    it('forwards filters + the context token, maps amount to a string', async () => {
      const { client, mocks } = mockClient();
      mocks.listTransactions.mockResolvedValue([txRow({ amount: 19154667 })]);
      const tool = buildTransactionTools(client)['list-transactions'];
      const out = (await tool.execute(
        { type: 'expense', dateFrom: '2025-01-01', dateTo: '2025-01-31' },
        CONTEXT,
      )) as { transactions: Array<{ amount: string }> };

      expect(mocks.listTransactions).toHaveBeenCalledWith(
        { type: 'expense', dateFrom: '2025-01-01', dateTo: '2025-01-31' },
        CONTEXT.token,
      );
      expect(out.transactions[0].amount).toBe('19154667.00');
      // Layer 1: the result must not leak the token or the userId.
      expect(JSON.stringify(out)).not.toContain(CONTEXT.token);
      expect(JSON.stringify(out)).not.toContain(CONTEXT.userId);
    });
  });

  describe('create-transaction', () => {
    it('sends amount as a number to the Data API and never a user_id', async () => {
      const { client, mocks } = mockClient();
      mocks.createTransaction.mockResolvedValue(txRow({ amount: 20 }));
      const tool = buildTransactionTools(client)['create-transaction'];
      await tool.execute(
        {
          amount: '20.00',
          type: 'expense',
          currency: 'COP',
          date: '2025-01-10',
          description: 'lunch',
        },
        CONTEXT,
      );
      const [body, token] = mocks.createTransaction.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(body).toEqual({
        amount: 20,
        type: 'expense',
        currency: 'COP',
        date: '2025-01-10',
        description: 'lunch',
      });
      expect(body).not.toHaveProperty('user_id');
      expect(token).toBe(CONTEXT.token);
    });

    it('tolerates a numeric amount shape from the model', async () => {
      const { client, mocks } = mockClient();
      mocks.createTransaction.mockResolvedValue(txRow());
      const tool = buildTransactionTools(client)['create-transaction'];
      // The validator coerces the number 20 → "20" → 20 for the Data API.
      await tool.execute(
        { amount: 20, type: 'income', currency: 'USD', date: '2025-01-10' },
        CONTEXT,
      );
      const [body] = mocks.createTransaction.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(body.amount).toBe(20);
    });

    it('rejects a non-positive amount', async () => {
      const { client, mocks } = mockClient();
      const tool = buildTransactionTools(client)['create-transaction'];
      await expect(
        tool.execute(
          {
            amount: '0.00',
            type: 'expense',
            currency: 'COP',
            date: '2025-01-10',
          },
          CONTEXT,
        ),
      ).rejects.toBeTruthy();
      expect(mocks.createTransaction).not.toHaveBeenCalled();
    });
  });

  describe('summarize-transactions', () => {
    it('groups per currency, never summing across currencies, no float', async () => {
      const { client, mocks } = mockClient();
      mocks.listTransactions.mockResolvedValue([
        txRow({
          amount: 0.1,
          type: TransactionType.INCOME,
          currency: TransactionCurrency.COP,
        }),
        txRow({
          amount: 0.2,
          type: TransactionType.INCOME,
          currency: TransactionCurrency.COP,
        }),
        txRow({
          amount: 5,
          type: TransactionType.EXPENSE,
          currency: TransactionCurrency.COP,
        }),
        txRow({
          amount: 100,
          type: TransactionType.INCOME,
          currency: TransactionCurrency.USD,
        }),
      ]);
      const tool = buildTransactionTools(client)['summarize-transactions'];
      const out = (await tool.execute({}, CONTEXT)) as {
        byCurrency: Array<{
          currency: string;
          income: string;
          expense: string;
          net: string;
          count: number;
        }>;
      };

      const cop = out.byCurrency.find((g) => g.currency === 'COP')!;
      const usd = out.byCurrency.find((g) => g.currency === 'USD')!;
      // 0.1 + 0.2 must be exactly 0.30 (no float drift), minus 5.00 → net -4.70.
      expect(cop.income).toBe('0.30');
      expect(cop.expense).toBe('5.00');
      expect(cop.net).toBe('-4.70');
      expect(cop.count).toBe(3);
      expect(usd.income).toBe('100.00');
      expect(usd.net).toBe('100.00');
      // Currencies are distinct groups — never combined.
      expect(out.byCurrency).toHaveLength(2);
    });
  });

  describe('get-current-date', () => {
    it('returns a YYYY-MM-DD day and needs no context', async () => {
      const tool = buildTransactionTools(mockClient().client)[
        'get-current-date'
      ];
      const out = (await tool.execute({}, CONTEXT)) as { date: string };
      expect(out.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });
});

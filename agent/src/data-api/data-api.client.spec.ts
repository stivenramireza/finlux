import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { DataApiClient, isAllowedOrigin } from './data-api.client.js';
import { DataApiError } from './data-api.error.js';
import {
  MessageRole,
  TransactionCurrency,
  TransactionType,
} from './transaction.types.js';

const BASE_URL = 'https://develop-iiv4--finlux.backend.amplify.app';
const API_KEY = 'publishable-key-123';
const TOKEN = 'header.payload.signature';

/** Minimal ConfigService stub returning the Data-API config. */
function config(
  overrides: Record<string, string | undefined> = {},
): ConfigService {
  const values: Record<string, string | undefined> = {
    AMPLIFY_BACKEND_URL: BASE_URL,
    AMPLIFY_BACKEND_PUBLISHABLE_KEY: API_KEY,
    ...overrides,
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

/** Shape of the `fetch(url, init)` arguments the client passes. */
interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** Reads the `init` argument of the Nth recorded fetch call, typed. */
function initOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): FetchInit {
  return fetchMock.mock.calls[call][1] as FetchInit;
}

/** Builds a fetch Response-like object. */
function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

describe('DataApiClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('construction', () => {
    it('throws if AMPLIFY_BACKEND_URL is missing', () => {
      expect(
        () => new DataApiClient(config({ AMPLIFY_BACKEND_URL: undefined })),
      ).toThrow(/AMPLIFY_BACKEND_URL/);
    });

    it('throws if the publishable key is missing', () => {
      expect(
        () =>
          new DataApiClient(
            config({ AMPLIFY_BACKEND_PUBLISHABLE_KEY: undefined }),
          ),
      ).toThrow(/AMPLIFY_BACKEND_PUBLISHABLE_KEY/);
    });
  });

  describe('headers (apikey + Bearer)', () => {
    it('sends apikey and Authorization: Bearer on every call', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await client.listTransactions({}, TOKEN);

      const init = initOf(fetchMock);
      expect(init.headers.apikey).toBe(API_KEY);
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    });
  });

  describe('listTransactions', () => {
    it('builds the PostgREST query with order and filters', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await client.listTransactions(
        {
          type: TransactionType.EXPENSE,
          dateFrom: '2025-01-01',
          dateTo: '2025-01-31',
        },
        TOKEN,
      );

      const url = new URL(fetchMock.mock.calls[0][0] as URL);
      expect(url.origin).toBe(BASE_URL);
      expect(url.pathname).toBe('/rest/transactions');
      expect(url.searchParams.get('order')).toBe('date.desc');
      expect(url.searchParams.get('type')).toBe('eq.expense');
      // The inclusive range appends two `date` predicates.
      expect(url.searchParams.getAll('date')).toEqual([
        'gte.2025-01-01',
        'lte.2025-01-31',
      ]);
    });

    it('rejects an invalid date filter before sending', async () => {
      const client = new DataApiClient(config());
      await expect(
        client.listTransactions({ dateFrom: '2025-13-40' }, TOKEN),
      ).rejects.toBeInstanceOf(DataApiError);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('getTransaction', () => {
    const id = '11111111-1111-4111-8111-111111111111';

    it('returns the first row', async () => {
      const client = new DataApiClient(config());
      const row = {
        id,
        user_id: 'sub-abc',
        amount: 20,
        type: 'expense',
        currency: 'COP',
        date: '2025-01-10',
        description: 'lunch',
        created_at: 'x',
        updated_at: 'y',
      };
      fetchMock.mockResolvedValueOnce(jsonResponse(200, [row]));
      await expect(client.getTransaction(id, TOKEN)).resolves.toEqual(row);
    });

    it('maps an empty array to not-found (not-owned ≡ non-existent)', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await expect(client.getTransaction(id, TOKEN)).rejects.toMatchObject({
        kind: 'not-found',
      });
    });

    it('rejects a non-uuid id before sending', async () => {
      const client = new DataApiClient(config());
      await expect(
        client.getTransaction('not-a-uuid', TOKEN),
      ).rejects.toMatchObject({ kind: 'invalid-field' });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('createTransaction', () => {
    it('POSTs with representation and never sends user_id', async () => {
      const client = new DataApiClient(config());
      const created = {
        id: '22222222-2222-4222-8222-222222222222',
        user_id: 'sub-abc',
        amount: 20,
        type: 'expense',
        currency: 'COP',
        date: '2025-01-10',
        description: 'lunch',
        created_at: 'x',
        updated_at: 'y',
      };
      fetchMock.mockResolvedValueOnce(jsonResponse(201, [created]));
      await client.createTransaction(
        {
          amount: 20,
          type: TransactionType.EXPENSE,
          currency: TransactionCurrency.COP,
          date: '2025-01-10',
          description: 'lunch',
        },
        TOKEN,
      );

      const init = initOf(fetchMock);
      expect(init.method).toBe('POST');
      expect(init.headers.Prefer).toBe('return=representation');
      const sent = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(sent).not.toHaveProperty('user_id');
      expect(sent.amount).toBe(20);
    });
  });

  describe('updateTransaction / deleteTransaction', () => {
    const id = '33333333-3333-4333-8333-333333333333';

    it('maps PATCH returning [] to not-found', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await expect(
        client.updateTransaction(
          id,
          {
            amount: 1,
            type: TransactionType.INCOME,
            currency: TransactionCurrency.USD,
            date: '2025-01-01',
          },
          TOKEN,
        ),
      ).rejects.toMatchObject({ kind: 'not-found' });
    });

    it('maps DELETE returning 0 rows to not-found', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await expect(client.deleteTransaction(id, TOKEN)).rejects.toMatchObject({
        kind: 'not-found',
      });
    });
  });

  describe('status mapping', () => {
    it('maps 401 to session-expired', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(401, { message: 'no' }));
      await expect(client.listTransactions({}, TOKEN)).rejects.toMatchObject({
        kind: 'session-expired',
      });
    });

    it('maps 409 to invalid-field', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(409, { message: 'no' }));
      await expect(
        client.createTransaction(
          {
            amount: 1,
            type: TransactionType.INCOME,
            currency: TransactionCurrency.USD,
            date: '2025-01-01',
          },
          TOKEN,
        ),
      ).rejects.toMatchObject({ kind: 'invalid-field' });
    });

    it('maps 5xx to service-unavailable', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
      await expect(client.listTransactions({}, TOKEN)).rejects.toMatchObject({
        kind: 'service-unavailable',
      });
    });

    it('maps a transport failure to service-unavailable', async () => {
      const client = new DataApiClient(config());
      fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      await expect(client.listTransactions({}, TOKEN)).rejects.toMatchObject({
        kind: 'service-unavailable',
      });
    });
  });

  describe('conversations & messages', () => {
    it('creates a conversation without user_id', async () => {
      const client = new DataApiClient(config());
      const row = {
        id: '44444444-4444-4444-8444-444444444444',
        user_id: 'sub-abc',
        title: null,
        created_at: 'x',
        updated_at: 'y',
      };
      fetchMock.mockResolvedValueOnce(jsonResponse(201, [row]));
      await client.createConversation(null, TOKEN);
      const sent = JSON.parse(initOf(fetchMock).body as string) as Record<
        string,
        unknown
      >;
      expect(sent).not.toHaveProperty('user_id');
    });

    it('reads recent messages newest-first with a limit', async () => {
      const client = new DataApiClient(config());
      const convId = '55555555-5555-4555-8555-555555555555';
      fetchMock.mockResolvedValueOnce(jsonResponse(200, []));
      await client.listRecentMessages(convId, 20, TOKEN);
      const url = new URL(fetchMock.mock.calls[0][0] as URL);
      expect(url.pathname).toBe('/rest/messages');
      expect(url.searchParams.get('conversation_id')).toBe(`eq.${convId}`);
      expect(url.searchParams.get('order')).toBe('created_at.desc');
      expect(url.searchParams.get('limit')).toBe('20');
    });

    it('creates a message with conversation_id, role, content', async () => {
      const client = new DataApiClient(config());
      const convId = '66666666-6666-4666-8666-666666666666';
      fetchMock.mockResolvedValueOnce(
        jsonResponse(201, [
          {
            id: 'm1',
            conversation_id: convId,
            role: 'user',
            content: 'hi',
            created_at: 'x',
          },
        ]),
      );
      await client.createMessage(convId, MessageRole.USER, 'hi', TOKEN);
      const sent = JSON.parse(initOf(fetchMock).body as string) as Record<
        string,
        unknown
      >;
      expect(sent).toEqual({
        conversation_id: convId,
        role: 'user',
        content: 'hi',
      });
    });
  });

  describe('Layer 3 — host allowlist', () => {
    it('allows the configured origin only', () => {
      const base = new URL(BASE_URL);
      expect(
        isAllowedOrigin(new URL(`${BASE_URL}/rest/transactions`), base),
      ).toBe(true);
      expect(
        isAllowedOrigin(
          new URL('https://evil.example.com/rest/transactions'),
          base,
        ),
      ).toBe(false);
    });
  });
});

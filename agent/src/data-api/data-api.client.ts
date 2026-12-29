import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataApiError } from './data-api.error.js';
import {
  type ConversationRow,
  type ListTransactionsFilter,
  type MessageRole,
  type MessageRow,
  type TransactionRow,
  TransactionType,
  type WriteTransactionBody,
} from './transaction.types.js';

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CALENDAR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True when `value` (already matching `YYYY-MM-DD`) is a real calendar day — it
 * rejects impossible dates like `2025-13-40` or `2025-02-30` that pass the shape
 * regex. Parses in UTC and round-trips the parts back to equality.
 */
function isRealCalendarDay(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** HTTP verbs the client issues against the PostgREST Data API. */
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/**
 * Layer 3 host allowlist predicate: a credentialed request may only target the
 * exact configured origin (the Amplify backend). Exported for direct testing.
 */
export function isAllowedOrigin(requestUrl: URL, baseUrl: URL): boolean {
  return requestUrl.origin === baseUrl.origin;
}

/**
 * Client for the v2 **PostgREST Data API** (spec 1), reached at
 * `<AMPLIFY_BACKEND_URL>/rest/<table>` on the user's behalf. Every call carries
 * `apikey: <publishable key>` plus `Authorization: Bearer <user JWT>`; **RLS is
 * the ownership authority** — this client never uses `service_role` and never
 * sends `user_id` (the server assigns `auth.uid()`).
 *
 * ## Token-handling security
 * - **Layer 3 (anti confused-deputy):** every URL is built from the configured
 *   `AMPLIFY_BACKEND_URL` base plus **hard-coded path templates** and
 *   **validated** params (uuid for `:id`, enums for `type`/`currency`,
 *   `YYYY-MM-DD` dates). Before attaching the bearer header, the resolved
 *   request origin is asserted equal to the configured base origin (a one-origin
 *   host allowlist); a mismatch throws BEFORE any request is sent.
 * - The caller token and request bodies (amounts, descriptions) are never
 *   logged.
 *
 * ## Status mapping (non-disclosing)
 * - `[]` on a by-id GET, or `0` rows on PATCH/DELETE → `not-found`
 *   (not-owned ≡ non-existent — RLS filters other users' rows).
 * - `409`/`400` → `invalid-field`.
 * - `401` → `session-expired` (the 15-min JWT lapsed; retriable).
 * - `5xx` / transport / missing `apikey` → `service-unavailable`.
 */
@Injectable()
export class DataApiClient {
  private readonly logger = new Logger(DataApiClient.name);
  private readonly baseUrl: URL;
  private readonly apiKey: string;

  constructor(configService: ConfigService) {
    const configured = configService.get<string>('AMPLIFY_BACKEND_URL');
    if (!configured) {
      throw new Error(
        'AMPLIFY_BACKEND_URL is not set. Define it in agent/.env (see .env.example).',
      );
    }
    try {
      this.baseUrl = new URL(configured);
    } catch {
      throw new Error(
        'AMPLIFY_BACKEND_URL is not a valid URL. Define it in agent/.env (see .env.example).',
      );
    }
    const key = configService.get<string>('AMPLIFY_BACKEND_PUBLISHABLE_KEY');
    if (!key) {
      throw new Error(
        'AMPLIFY_BACKEND_PUBLISHABLE_KEY is not set. Define it in agent/.env (see .env.example).',
      );
    }
    this.apiKey = key;
  }

  // ---- transactions -------------------------------------------------------

  /** `GET /rest/transactions?select=*&order=date.desc` with optional filters. */
  async listTransactions(
    filter: ListTransactionsFilter,
    token: string,
  ): Promise<TransactionRow[]> {
    const url = this.buildUrl('/rest/transactions');
    url.searchParams.set('select', '*');
    url.searchParams.set('order', 'date.desc');
    if (filter.type !== undefined) {
      this.assertEnum(filter.type, TransactionType, 'type');
      url.searchParams.set('type', `eq.${filter.type}`);
    }
    if (filter.dateFrom !== undefined) {
      this.assertCalendarDay(filter.dateFrom, 'dateFrom');
      url.searchParams.append('date', `gte.${filter.dateFrom}`);
    }
    if (filter.dateTo !== undefined) {
      this.assertCalendarDay(filter.dateTo, 'dateTo');
      url.searchParams.append('date', `lte.${filter.dateTo}`);
    }
    const rows = await this.send<TransactionRow[]>('GET', url, token);
    return rows ?? [];
  }

  /** `GET /rest/transactions?id=eq.<uuid>` → `[0]`; `[]` ⇒ not-found. */
  async getTransaction(id: string, token: string): Promise<TransactionRow> {
    this.assertUuid(id);
    const url = this.buildUrl('/rest/transactions');
    url.searchParams.set('select', '*');
    url.searchParams.set('id', `eq.${id}`);
    const rows = await this.send<TransactionRow[]>('GET', url, token);
    const row = rows?.[0];
    if (!row) {
      throw new DataApiError('not-found', 'transaction not found');
    }
    return row;
  }

  /**
   * `POST /rest/transactions` + `Prefer: return=representation`. Never sends
   * `user_id` — the server sets the owner from `auth.uid()`.
   */
  async createTransaction(
    body: WriteTransactionBody,
    token: string,
  ): Promise<TransactionRow> {
    const url = this.buildUrl('/rest/transactions');
    const rows = await this.send<TransactionRow[]>('POST', url, token, body, {
      Prefer: 'return=representation',
    });
    const row = rows?.[0];
    if (!row) {
      throw new DataApiError('invalid-field', 'transaction was not created');
    }
    return row;
  }

  /** `PATCH /rest/transactions?id=eq.<uuid>` + representation; `[]` ⇒ not-found. */
  async updateTransaction(
    id: string,
    body: WriteTransactionBody,
    token: string,
  ): Promise<TransactionRow> {
    this.assertUuid(id);
    const url = this.buildUrl('/rest/transactions');
    url.searchParams.set('id', `eq.${id}`);
    const rows = await this.send<TransactionRow[]>('PATCH', url, token, body, {
      Prefer: 'return=representation',
    });
    const row = rows?.[0];
    if (!row) {
      // Not-owned ≡ non-existent: RLS filtered the row, PATCH touched 0 rows.
      throw new DataApiError('not-found', 'transaction not found');
    }
    return row;
  }

  /** `DELETE /rest/transactions?id=eq.<uuid>` + representation; `[]` ⇒ not-found. */
  async deleteTransaction(id: string, token: string): Promise<void> {
    this.assertUuid(id);
    const url = this.buildUrl('/rest/transactions');
    url.searchParams.set('id', `eq.${id}`);
    const rows = await this.send<TransactionRow[]>(
      'DELETE',
      url,
      token,
      undefined,
      {
        Prefer: 'return=representation',
      },
    );
    if (!rows || rows.length === 0) {
      throw new DataApiError('not-found', 'transaction not found');
    }
  }

  // ---- conversations & messages ------------------------------------------

  /** `POST /rest/conversations` + representation; never sends `user_id`. */
  async createConversation(
    title: string | null,
    token: string,
  ): Promise<ConversationRow> {
    const url = this.buildUrl('/rest/conversations');
    const rows = await this.send<ConversationRow[]>(
      'POST',
      url,
      token,
      { title },
      { Prefer: 'return=representation' },
    );
    const row = rows?.[0];
    if (!row) {
      throw new DataApiError('invalid-field', 'conversation was not created');
    }
    return row;
  }

  /** `GET /rest/conversations?order=created_at.desc` (the caller's own). */
  async listConversations(token: string): Promise<ConversationRow[]> {
    const url = this.buildUrl('/rest/conversations');
    url.searchParams.set('select', '*');
    url.searchParams.set('order', 'created_at.desc');
    const rows = await this.send<ConversationRow[]>('GET', url, token);
    return rows ?? [];
  }

  /**
   * `GET /rest/conversations?id=eq.<uuid>` → ownership check. `[]` ⇒ not-found
   * (RLS returns no row for a conversation the caller does not own).
   */
  async getConversation(id: string, token: string): Promise<ConversationRow> {
    this.assertUuid(id);
    const url = this.buildUrl('/rest/conversations');
    url.searchParams.set('select', '*');
    url.searchParams.set('id', `eq.${id}`);
    const rows = await this.send<ConversationRow[]>('GET', url, token);
    const row = rows?.[0];
    if (!row) {
      throw new DataApiError('not-found', 'conversation not found');
    }
    return row;
  }

  /**
   * `GET /rest/messages?conversation_id=eq.<id>&order=created_at.desc&limit=N`.
   * Returns rows newest-first (the caller reverses to chronological). RLS scopes
   * to conversations the caller owns, so a foreign conversation yields `[]`.
   */
  async listRecentMessages(
    conversationId: string,
    limit: number,
    token: string,
  ): Promise<MessageRow[]> {
    this.assertUuid(conversationId);
    const url = this.buildUrl('/rest/messages');
    url.searchParams.set('select', '*');
    url.searchParams.set('conversation_id', `eq.${conversationId}`);
    url.searchParams.set('order', 'created_at.desc');
    url.searchParams.set('limit', String(limit));
    const rows = await this.send<MessageRow[]>('GET', url, token);
    return rows ?? [];
  }

  /**
   * `GET /rest/messages?conversation_id=eq.<id>&order=created_at.asc`. All turns
   * of a conversation in chronological order (ownership enforced by RLS).
   */
  async listMessages(
    conversationId: string,
    token: string,
  ): Promise<MessageRow[]> {
    this.assertUuid(conversationId);
    const url = this.buildUrl('/rest/messages');
    url.searchParams.set('select', '*');
    url.searchParams.set('conversation_id', `eq.${conversationId}`);
    url.searchParams.set('order', 'created_at.asc');
    const rows = await this.send<MessageRow[]>('GET', url, token);
    return rows ?? [];
  }

  /** `POST /rest/messages` + representation. */
  async createMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    token: string,
  ): Promise<MessageRow> {
    this.assertUuid(conversationId);
    const url = this.buildUrl('/rest/messages');
    const rows = await this.send<MessageRow[]>(
      'POST',
      url,
      token,
      { conversation_id: conversationId, role, content },
      { Prefer: 'return=representation' },
    );
    const row = rows?.[0];
    if (!row) {
      throw new DataApiError('invalid-field', 'message was not created');
    }
    return row;
  }

  // ---- internals ----------------------------------------------------------

  /** Builds a URL from the configured base + a hard-coded path (Layer 3). */
  protected buildUrl(path: string): URL {
    return new URL(path, this.baseUrl);
  }

  private assertUuid(id: string): void {
    if (!UUID_V4_RE.test(id)) {
      throw new DataApiError('invalid-field', 'id must be a v4 uuid');
    }
  }

  private assertCalendarDay(value: string, field: string): void {
    if (!CALENDAR_DAY_RE.test(value) || !isRealCalendarDay(value)) {
      throw new DataApiError('invalid-field', `${field} must be YYYY-MM-DD`);
    }
  }

  private assertEnum<T extends Record<string, string>>(
    value: string,
    enumObject: T,
    field: string,
  ): void {
    if (!Object.values(enumObject).includes(value)) {
      throw new DataApiError('invalid-field', `invalid ${field}`);
    }
  }

  /**
   * Sends the request. Enforces the one-origin host allowlist BEFORE attaching
   * the bearer header and the apikey, maps HTTP statuses to typed outcomes, and
   * never logs the token or the request body.
   */
  private async send<T>(
    method: Method,
    url: URL,
    token: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T | undefined> {
    // Layer 3 host allowlist: refuse if the resolved origin is not the
    // configured one. Checked before any credential (apikey/Bearer) is set.
    if (!isAllowedOrigin(url, this.baseUrl)) {
      throw new DataApiError(
        'service-unavailable',
        'refusing to send credentialed request to a disallowed origin',
      );
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          // `apikey` is mandatory on the Data API — without it the API answers
          // 401 even with a valid Bearer. The publishable key is NOT secret.
          apikey: this.apiKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      // Transport failure (offline, DNS, connection refused). No body/token logged.
      this.logger.error(`Data API request failed (${method})`);
      throw new DataApiError(
        'service-unavailable',
        'the data service is temporarily unavailable',
      );
    }

    return this.handleResponse<T>(method, response);
  }

  private async handleResponse<T>(
    method: Method,
    response: Response,
  ): Promise<T | undefined> {
    const { status } = response;

    if (status >= 200 && status < 300) {
      if (status === 204) {
        return undefined;
      }
      const text = await response.text();
      if (text.length === 0) {
        return undefined;
      }
      return JSON.parse(text) as T;
    }
    if (status === 401) {
      // The short-lived (15-min) JWT expired between the guard and this call.
      this.logger.warn(`Data API returned 401 (${method})`);
      throw new DataApiError(
        'session-expired',
        'your session has expired; please sign in again',
      );
    }
    if (status === 409 || status === 400) {
      throw new DataApiError('invalid-field', 'one or more fields are invalid');
    }
    // 5xx and anything else → generic unavailable; never surface internals.
    this.logger.error(`Data API returned status ${status} (${method})`);
    throw new DataApiError(
      'service-unavailable',
      'the data service is temporarily unavailable',
    );
  }
}

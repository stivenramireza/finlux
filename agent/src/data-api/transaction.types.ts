/**
 * v2 transaction domain types, decoupled from any ORM entity. The v2 agent is a
 * stateless service that reaches data over the PostgREST Data API (spec 1), so
 * these are the plain shapes the Data API returns/accepts — there is no local
 * database and no TypeORM entity.
 */

/** Closed domain of transaction kinds. */
export enum TransactionType {
  INCOME = 'income',
  EXPENSE = 'expense',
}

/** Closed set of supported ISO 4217 currency codes. */
export enum TransactionCurrency {
  COP = 'COP',
  USD = 'USD',
}

/** Author of a conversation message (closed enum). */
export enum MessageRole {
  USER = 'user',
  AGENT = 'agent',
}

/**
 * A transaction as returned by the v2 Data API (`GET /rest/transactions`).
 *
 * NOTE vs v1: `amount` is a JSON **number** here (spec-1 `numeric(19,2)`
 * serialized by PostgREST), not a decimal string. Callers that need exact
 * money math normalize it to a decimal string first (see `decimal.ts`).
 * `user_id` is the Cognito `sub` (text), assigned server-side by RLS.
 */
export interface TransactionRow {
  id: string;
  user_id: string;
  amount: number;
  type: TransactionType;
  currency: TransactionCurrency;
  date: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

/** Body accepted by `POST`/`PATCH /rest/transactions`. Never carries `user_id`. */
export interface WriteTransactionBody {
  amount: number;
  type: TransactionType;
  currency: TransactionCurrency;
  date: string;
  description?: string | null;
}

/** Validated query filters for `GET /rest/transactions`. */
export interface ListTransactionsFilter {
  type?: TransactionType;
  dateFrom?: string;
  dateTo?: string;
}

/** A conversation row as returned by the Data API (`GET /rest/conversations`). */
export interface ConversationRow {
  id: string;
  user_id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

/** A message row as returned by the Data API (`GET /rest/messages`). */
export interface MessageRow {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  created_at: string;
}

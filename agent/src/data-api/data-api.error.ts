/**
 * Kinds of non-success outcome the tools / orchestration can reason about
 * without leaking upstream internals to the model or the caller.
 */
export type DataApiErrorKind =
  | 'not-found' // [] on get, or 0 rows on PATCH/DELETE (not-owned ≡ non-existent)
  | 'invalid-field' // 409 (e.g. a WITH CHECK violation) / 400 field validation
  | 'session-expired' // 401 mid-turn: the short-lived JWT expired — retriable
  | 'service-unavailable'; // 5xx / transport / missing apikey → upstream problem

/**
 * A Data-API error carrying only a safe, consumer-facing kind/message. It never
 * contains the caller token, request bodies, amounts, or descriptions.
 */
export class DataApiError extends Error {
  constructor(
    readonly kind: DataApiErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'DataApiError';
  }
}

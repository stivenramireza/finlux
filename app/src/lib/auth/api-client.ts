/**
 * Shared authenticated API client (Design: Decision E).
 *
 * Owns the global `401 → onUnauthorized()` transition for authenticated
 * requests and attaches the `Authorization: Bearer <token>` header. Callers
 * (e.g. the chat `ChatApi`) receive the raw `Response` and map it as they need.
 *
 * Security: never logs request bodies, tokens, or credentials. The bearer
 * header is attached only when a token is available.
 */

export interface AuthApiClientOptions {
  /** Backend base URL (no trailing slash). */
  baseUrl: string;
  /** Returns the current access token, or null if unauthenticated. */
  getToken: () => string | null | Promise<string | null>;
  /**
   * Invoked when an authenticated request returns 401 (token expired/invalid
   * mid-session). The AuthProvider re-reads the Amplify session in response,
   * so a token the backend rejects does not cause a logout loop.
   */
  onUnauthorized: () => void;
}

export class AuthApiClient {
  private readonly baseUrl: string;
  private readonly getToken: AuthApiClientOptions['getToken'];
  private readonly onUnauthorized: () => void;

  constructor(options: AuthApiClientOptions) {
    this.baseUrl = options.baseUrl;
    this.getToken = options.getToken;
    this.onUnauthorized = options.onUnauthorized;
  }

  /**
   * Authenticated request helper. Attaches `Authorization: Bearer <token>` when
   * a token is available and routes a 401 through `onUnauthorized()`. Returns
   * the raw `Response` so callers map it as they need.
   */
  async authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.getToken();
    const headers = new Headers(init.headers);
    headers.set('Content-Type', 'application/json');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (response.status === 401) {
      // Token expired/invalid mid-session → discard + return to auth screen.
      this.onUnauthorized();
    }

    return response;
  }
}

/**
 * The authenticated principal resolved from a verified v2 JWT (spec 2). `userId`
 * is the Cognito `sub` — the canonical owner id (`auth.uid()` = spec-1
 * `user_id`). It is NOT a uuid.
 */
export interface AuthenticatedUser {
  /** Cognito `sub` — the canonical user id (text, not uuid). */
  userId: string;
  /** The user's email, when present in the token. */
  email?: string;
}

/** Express request augmented with the authenticated principal + raw token. */
export interface AuthenticatedRequest {
  user?: AuthenticatedUser;
  /** The raw bearer token, stashed by the guard for forwarding to the Data API. */
  accessToken?: string;
  headers: Record<string, string | string[] | undefined>;
}

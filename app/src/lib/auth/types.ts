/**
 * Shared auth types.
 *
 * The v2 identity comes from the Amplify session (`sub` = canonical Finlux
 * user id). `PublicUser` is the UI-facing view consumed by the AuthProvider.
 */

/** Public view of the signed-in user. */
export interface PublicUser {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: string;
  updatedAt: string;
}

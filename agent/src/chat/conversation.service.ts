import { Injectable } from '@nestjs/common';
import { DataApiClient } from '../data-api/data-api.client.js';
import {
  type ConversationRow,
  type MessageRole,
  type MessageRow,
} from '../data-api/transaction.types.js';

/**
 * Conversation/message persistence for the stateless v2 agent, backed by the
 * **v2 Data API** (PostgREST, spec 1) — NOT TypeORM. Every call forwards the
 * caller's JWT, so RLS scopes reads/writes to the caller: one user can never
 * reach another user's conversation, and a non-owned or missing id is
 * indistinguishable from non-existent (the Data API returns `[]` → the client
 * raises `not-found`).
 *
 * `conversations` is immutable in v2 (no `updated_at`, no touch); "most recent"
 * orders by `created_at`.
 */
@Injectable()
export class ConversationService {
  constructor(private readonly dataApi: DataApiClient) {}

  createConversation(
    title: string | null,
    token: string,
  ): Promise<ConversationRow> {
    return this.dataApi.createConversation(title, token);
  }

  /** Lists the caller's conversations, most recently created first. */
  findAll(token: string): Promise<ConversationRow[]> {
    return this.dataApi.listConversations(token);
  }

  /** Ownership check: raises `not-found` if the caller does not own `id`. */
  findOneOrFail(id: string, token: string): Promise<ConversationRow> {
    return this.dataApi.getConversation(id, token);
  }

  /** Appends a message to a conversation (ownership enforced by RLS). */
  addMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    token: string,
  ): Promise<MessageRow> {
    return this.dataApi.createMessage(conversationId, role, content, token);
  }

  /** Lists a conversation's messages in turn order (ownership checked first). */
  async listMessages(id: string, token: string): Promise<MessageRow[]> {
    await this.dataApi.getConversation(id, token);
    return this.dataApi.listMessages(id, token);
  }

  /**
   * Loads the last `limit` messages of a conversation (ownership checked),
   * returned in chronological order for use as agent context.
   */
  async loadRecentContext(
    id: string,
    limit: number,
    token: string,
  ): Promise<MessageRow[]> {
    await this.dataApi.getConversation(id, token);
    const recent = await this.dataApi.listRecentMessages(id, limit, token);
    return recent.reverse();
  }
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataApiClient } from '../data-api/data-api.client.js';
import { DataApiError } from '../data-api/data-api.error.js';
import {
  type ConversationRow,
  MessageRole,
  type MessageRow,
} from '../data-api/transaction.types.js';
import { ConversationService } from './conversation.service.js';

const TOKEN = 'header.payload.signature';
const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';

function conversationRow(over: Partial<ConversationRow> = {}): ConversationRow {
  return {
    id: CONVERSATION_ID,
    user_id: 'sub-a',
    title: null,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    ...over,
  };
}

function messageRow(over: Partial<MessageRow> = {}): MessageRow {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    conversation_id: CONVERSATION_ID,
    role: MessageRole.USER,
    content: 'hi',
    created_at: '2025-01-01T00:00:00Z',
    ...over,
  };
}

/** A fully-stubbed DataApiClient with vi.fn() handles for the methods used. */
function mockClient(): {
  service: ConversationService;
  mocks: {
    createConversation: ReturnType<typeof vi.fn>;
    listConversations: ReturnType<typeof vi.fn>;
    getConversation: ReturnType<typeof vi.fn>;
    createMessage: ReturnType<typeof vi.fn>;
    listMessages: ReturnType<typeof vi.fn>;
    listRecentMessages: ReturnType<typeof vi.fn>;
  };
} {
  const mocks = {
    createConversation: vi.fn(),
    listConversations: vi.fn(),
    getConversation: vi.fn(),
    createMessage: vi.fn(),
    listMessages: vi.fn(),
    listRecentMessages: vi.fn(),
  };
  const service = new ConversationService(mocks as unknown as DataApiClient);
  return { service, mocks };
}

describe('ConversationService (Data-API backed)', () => {
  let service: ConversationService;
  let mocks: ReturnType<typeof mockClient>['mocks'];

  beforeEach(() => {
    ({ service, mocks } = mockClient());
  });

  it('createConversation forwards title + token to the Data API', async () => {
    mocks.createConversation.mockResolvedValue(conversationRow());
    await service.createConversation('Groceries', TOKEN);
    expect(mocks.createConversation).toHaveBeenCalledWith('Groceries', TOKEN);
  });

  it('findAll lists the caller conversations with the forwarded token', async () => {
    mocks.listConversations.mockResolvedValue([conversationRow()]);
    const result = await service.findAll(TOKEN);
    expect(mocks.listConversations).toHaveBeenCalledWith(TOKEN);
    expect(result).toHaveLength(1);
  });

  it('findOneOrFail delegates the ownership check to the Data API', async () => {
    mocks.getConversation.mockResolvedValue(conversationRow());
    await service.findOneOrFail(CONVERSATION_ID, TOKEN);
    expect(mocks.getConversation).toHaveBeenCalledWith(CONVERSATION_ID, TOKEN);
  });

  it('findOneOrFail propagates not-found (RLS returned []) for a non-owned id', async () => {
    mocks.getConversation.mockRejectedValue(
      new DataApiError('not-found', 'not found'),
    );
    await expect(
      service.findOneOrFail(CONVERSATION_ID, TOKEN),
    ).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('addMessage forwards conversationId/role/content/token', async () => {
    mocks.createMessage.mockResolvedValue(messageRow());
    await service.addMessage(
      CONVERSATION_ID,
      MessageRole.AGENT,
      'reply',
      TOKEN,
    );
    expect(mocks.createMessage).toHaveBeenCalledWith(
      CONVERSATION_ID,
      MessageRole.AGENT,
      'reply',
      TOKEN,
    );
  });

  describe('listMessages', () => {
    it('checks ownership BEFORE listing, then returns the messages', async () => {
      mocks.getConversation.mockResolvedValue(conversationRow());
      mocks.listMessages.mockResolvedValue([messageRow()]);

      const result = await service.listMessages(CONVERSATION_ID, TOKEN);

      // Ownership check is invoked before the list (by call order).
      const ownOrder = mocks.getConversation.mock.invocationCallOrder[0];
      const listOrder = mocks.listMessages.mock.invocationCallOrder[0];
      expect(ownOrder).toBeLessThan(listOrder);
      expect(mocks.getConversation).toHaveBeenCalledWith(
        CONVERSATION_ID,
        TOKEN,
      );
      expect(result).toHaveLength(1);
    });

    it('does NOT list when the ownership check fails (non-disclosing)', async () => {
      mocks.getConversation.mockRejectedValue(
        new DataApiError('not-found', 'not found'),
      );
      await expect(
        service.listMessages(CONVERSATION_ID, TOKEN),
      ).rejects.toMatchObject({ kind: 'not-found' });
      expect(mocks.listMessages).not.toHaveBeenCalled();
    });
  });

  describe('loadRecentContext', () => {
    it('checks ownership, then returns the last-N messages in chronological order', async () => {
      // Data API returns most-recent-first; the service reverses to chronological.
      mocks.getConversation.mockResolvedValue(conversationRow());
      mocks.listRecentMessages.mockResolvedValue([
        messageRow({ id: 'm3', content: 'third' }),
        messageRow({ id: 'm2', content: 'second' }),
        messageRow({ id: 'm1', content: 'first' }),
      ]);

      const result = await service.loadRecentContext(
        CONVERSATION_ID,
        20,
        TOKEN,
      );

      expect(mocks.getConversation).toHaveBeenCalledWith(
        CONVERSATION_ID,
        TOKEN,
      );
      expect(mocks.listRecentMessages).toHaveBeenCalledWith(
        CONVERSATION_ID,
        20,
        TOKEN,
      );
      expect(result.map((m) => m.content)).toEqual([
        'first',
        'second',
        'third',
      ]);
    });

    it('does NOT fetch messages when the ownership check fails', async () => {
      mocks.getConversation.mockRejectedValue(
        new DataApiError('not-found', 'not found'),
      );
      await expect(
        service.loadRecentContext(CONVERSATION_ID, 20, TOKEN),
      ).rejects.toMatchObject({ kind: 'not-found' });
      expect(mocks.listRecentMessages).not.toHaveBeenCalled();
    });
  });
});

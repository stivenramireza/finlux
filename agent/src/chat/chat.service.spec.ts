import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadGatewayException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AgentRunner } from '../agent/agent-runner.js';
import { DataApiError } from '../data-api/data-api.error.js';
import {
  type ConversationRow,
  MessageRole,
  type MessageRow,
} from '../data-api/transaction.types.js';
import { ChatService } from './chat.service.js';
import type { ConversationService } from './conversation.service.js';

const USER_ID = 'sub-a';
const TOKEN = 'header.payload.signature';
const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';

function conversationRow(): ConversationRow {
  return {
    id: CONVERSATION_ID,
    user_id: USER_ID,
    title: null,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  };
}

function messageRow(role: MessageRole, content: string): MessageRow {
  return {
    id: `${role}-${content}`,
    conversation_id: CONVERSATION_ID,
    role,
    content,
    created_at: '2025-01-01T00:00:00Z',
  };
}

interface Harness {
  service: ChatService;
  conv: {
    createConversation: ReturnType<typeof vi.fn>;
    loadRecentContext: ReturnType<typeof vi.fn>;
    addMessage: ReturnType<typeof vi.fn>;
  };
  runTurn: ReturnType<typeof vi.fn>;
}

function build(configValues: Record<string, string | undefined> = {}): Harness {
  const conv = {
    createConversation: vi.fn(),
    loadRecentContext: vi.fn(),
    addMessage: vi.fn(),
  };
  const runTurn = vi.fn();
  // ChatService reads AGENT_CONTEXT_MAX_MESSAGES at construction (via
  // requirePositiveInt); default it to 20 so tests that don't override it get
  // the production default cap. Individual tests can override any key.
  const values: Record<string, string | undefined> = {
    AGENT_CONTEXT_MAX_MESSAGES: '20',
    ...configValues,
  };
  const configService = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
  const agentRunner = { runTurn } as unknown as AgentRunner;

  // addMessage echoes a row so results are inspectable.
  conv.addMessage.mockImplementation(
    (_id, role: MessageRole, content: string) =>
      Promise.resolve(messageRow(role, content)),
  );

  const service = new ChatService(
    conv as unknown as ConversationService,
    configService,
    agentRunner,
  );
  return { service, conv, runTurn };
}

describe('ChatService (turn orchestration)', () => {
  let h: Harness;

  beforeEach(() => {
    h = build();
  });

  describe('startConversation', () => {
    it('creates a conversation, runs the agent, and persists user + agent turns in order', async () => {
      h.conv.createConversation.mockResolvedValue(conversationRow());
      h.runTurn.mockResolvedValue({ text: 'agent reply', toolCalls: [] });

      const result = await h.service.startConversation(
        USER_ID,
        TOKEN,
        'I spent 20 on lunch',
        'Lunch',
      );

      expect(h.conv.createConversation).toHaveBeenCalledWith('Lunch', TOKEN);
      // Agent ran with the new user message (no prior context on a fresh convo).
      expect(h.runTurn).toHaveBeenCalledWith(USER_ID, TOKEN, [
        { role: 'user', content: 'I spent 20 on lunch' },
      ]);
      // Both turns persisted, user first then agent.
      const roles = (
        h.conv.addMessage.mock.calls as [string, MessageRole, string, string][]
      ).map((c) => c[1]);
      expect(roles).toEqual([MessageRole.USER, MessageRole.AGENT]);
      expect(result.conversation.id).toBe(CONVERSATION_ID);
      expect(result.messages.map((m) => m.content)).toEqual([
        'I spent 20 on lunch',
        'agent reply',
      ]);
    });

    it('defaults the title to null when omitted', async () => {
      h.conv.createConversation.mockResolvedValue(conversationRow());
      h.runTurn.mockResolvedValue({ text: 'ok', toolCalls: [] });
      await h.service.startConversation(USER_ID, TOKEN, 'hi');
      expect(h.conv.createConversation).toHaveBeenCalledWith(null, TOKEN);
    });
  });

  describe('sendMessage (continue)', () => {
    it('loads last-N context (ownership checked), maps roles, runs, and persists', async () => {
      h.conv.loadRecentContext.mockResolvedValue([
        messageRow(MessageRole.USER, 'earlier user'),
        messageRow(MessageRole.AGENT, 'earlier agent'),
      ]);
      h.runTurn.mockResolvedValue({ text: 'new reply', toolCalls: [] });

      const result = await h.service.sendMessage(
        USER_ID,
        TOKEN,
        CONVERSATION_ID,
        'and today?',
      );

      // Context load is the ownership gate (default cap 20).
      expect(h.conv.loadRecentContext).toHaveBeenCalledWith(
        CONVERSATION_ID,
        20,
        TOKEN,
      );
      // Prior AGENT turn maps to 'assistant'; USER stays 'user'; new user appended.
      expect(h.runTurn).toHaveBeenCalledWith(USER_ID, TOKEN, [
        { role: 'user', content: 'earlier user' },
        { role: 'assistant', content: 'earlier agent' },
        { role: 'user', content: 'and today?' },
      ]);
      expect(result.messages.map((m) => m.content)).toEqual([
        'and today?',
        'new reply',
      ]);
    });

    it('propagates not-found from the ownership check and never runs the agent', async () => {
      h.conv.loadRecentContext.mockRejectedValue(
        new DataApiError('not-found', 'not found'),
      );
      await expect(
        h.service.sendMessage(USER_ID, TOKEN, CONVERSATION_ID, 'hi'),
      ).rejects.toMatchObject({ kind: 'not-found' });
      expect(h.runTurn).not.toHaveBeenCalled();
      expect(h.conv.addMessage).not.toHaveBeenCalled();
    });

    it('honors a configured AGENT_CONTEXT_MAX_MESSAGES', async () => {
      const h5 = build({ AGENT_CONTEXT_MAX_MESSAGES: '5' });
      h5.conv.loadRecentContext.mockResolvedValue([]);
      h5.runTurn.mockResolvedValue({ text: 'r', toolCalls: [] });
      await h5.service.sendMessage(USER_ID, TOKEN, CONVERSATION_ID, 'hi');
      expect(h5.conv.loadRecentContext).toHaveBeenCalledWith(
        CONVERSATION_ID,
        5,
        TOKEN,
      );
    });
  });

  describe('failure handling (nothing persisted on a failed generate)', () => {
    it('maps a provider failure to 502 and persists nothing', async () => {
      h.conv.createConversation.mockResolvedValue(conversationRow());
      h.runTurn.mockRejectedValue(new Error('bedrock exploded'));

      await expect(
        h.service.startConversation(USER_ID, TOKEN, 'hi'),
      ).rejects.toBeInstanceOf(BadGatewayException);
      expect(h.conv.addMessage).not.toHaveBeenCalled();
    });

    it('maps a mid-turn Data-API session-expired to a retriable 401, not 502', async () => {
      h.conv.createConversation.mockResolvedValue(conversationRow());
      h.runTurn.mockRejectedValue(
        new DataApiError('session-expired', 'jwt expired'),
      );

      await expect(
        h.service.startConversation(USER_ID, TOKEN, 'hi'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(h.conv.addMessage).not.toHaveBeenCalled();
    });
  });
});

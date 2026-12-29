import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AGENT_RUNNER } from '../agent/agent-runner.js';
import type { AgentMessage, AgentRunner } from '../agent/agent-runner.js';
import { DataApiError } from '../data-api/data-api.error.js';
import {
  type ConversationRow,
  MessageRole,
  type MessageRow,
} from '../data-api/transaction.types.js';
import { ConversationService } from './conversation.service.js';

const DEFAULT_CONTEXT_MAX_MESSAGES = 20;

/** Result of starting a conversation: the conversation and its first turn. */
export interface StartConversationResult {
  conversation: ConversationRow;
  messages: MessageRow[];
}

/** Result of continuing a conversation: the user + agent messages of the turn. */
export interface SendMessageResult {
  messages: MessageRow[];
}

/**
 * Orchestrates a single chat turn for the stateless v2 agent. Loads/owns the
 * conversation (or creates one), assembles the last-N messages plus the new
 * user message as agent context, runs the agent, and persists the user + agent
 * messages TOGETHER only after a successful generate — so a failed turn leaves
 * the conversation unchanged (the v1 invariant).
 *
 * Ownership is always the authenticated caller (the forwarded JWT; RLS is the
 * authority). A Data-API `session-expired` (the 15-min JWT lapsed mid-turn) is
 * surfaced as a retriable `401`, not a `502`.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly contextMaxMessages: number;

  constructor(
    private readonly conversationService: ConversationService,
    private readonly configService: ConfigService,
    @Inject(AGENT_RUNNER) private readonly agentRunner: AgentRunner,
  ) {
    const configured = Number(
      this.configService.get<string>('AGENT_CONTEXT_MAX_MESSAGES'),
    );
    this.contextMaxMessages =
      Number.isInteger(configured) && configured > 0
        ? configured
        : DEFAULT_CONTEXT_MAX_MESSAGES;
  }

  /** Starts a new conversation owned by the caller and runs the first turn. */
  async startConversation(
    userId: string,
    accessToken: string,
    message: string,
    title?: string,
  ): Promise<StartConversationResult> {
    const conversation = await this.conversationService.createConversation(
      title ?? null,
      accessToken,
    );
    const messages = await this.runTurn(
      userId,
      accessToken,
      conversation.id,
      message,
      [],
    );
    return { conversation, messages };
  }

  /** Appends a turn to an existing conversation the caller owns. */
  async sendMessage(
    userId: string,
    accessToken: string,
    conversationId: string,
    message: string,
  ): Promise<SendMessageResult> {
    // Ownership check (raises not-found → 404 if not owned/missing) + context load.
    const prior = await this.conversationService.loadRecentContext(
      conversationId,
      this.contextMaxMessages,
      accessToken,
    );
    const context: AgentMessage[] = prior.map((m) => ({
      role: m.role === MessageRole.AGENT ? 'assistant' : 'user',
      content: m.content,
    }));
    const messages = await this.runTurn(
      userId,
      accessToken,
      conversationId,
      message,
      context,
    );
    return { messages };
  }

  /**
   * Runs the agent for one user message and, on success, persists the user and
   * agent messages together. A provider failure/timeout is mapped to a safe
   * `502` and nothing is persisted; a mid-turn session expiry is a `401`.
   */
  private async runTurn(
    userId: string,
    accessToken: string,
    conversationId: string,
    userMessage: string,
    priorContext: AgentMessage[],
  ): Promise<MessageRow[]> {
    const agentMessages: AgentMessage[] = [
      ...priorContext,
      { role: 'user', content: userMessage },
    ];

    let reply: string;
    try {
      const result = await this.agentRunner.runTurn(
        userId,
        accessToken,
        agentMessages,
      );
      reply = result.text;
    } catch (error) {
      // A mid-turn Data-API 401 (short-lived JWT expired) is retriable → 401.
      if (error instanceof DataApiError && error.kind === 'session-expired') {
        throw new UnauthorizedException('Your session has expired');
      }
      // Any other failure: do not persist anything; surface a generic 502.
      this.logger.error('Agent generate failed; turn not persisted');
      throw new BadGatewayException('The agent is temporarily unavailable');
    }

    // Persist both turns only after a successful generate (non-atomic; a failed
    // second insert leaves a benign orphan user turn — see design Decision 6).
    const userRow = await this.conversationService.addMessage(
      conversationId,
      MessageRole.USER,
      userMessage,
      accessToken,
    );
    const agentRow = await this.conversationService.addMessage(
      conversationId,
      MessageRole.AGENT,
      reply,
      accessToken,
    );
    return [userRow, agentRow];
  }
}

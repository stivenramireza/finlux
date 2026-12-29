import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard.js';
import { DataApiClient } from '../src/data-api/data-api.client.js';
import { DataApiError } from '../src/data-api/data-api.error.js';
import { DataApiExceptionFilter } from '../src/data-api/data-api-exception.filter.js';
import { AGENT_RUNNER } from '../src/agent/agent-runner.js';
import type {
  AgentMessage,
  AgentRunResult,
  AgentRunner,
} from '../src/agent/agent-runner.js';
import {
  type ConversationRow,
  MessageRole,
  type MessageRow,
} from '../src/data-api/transaction.types.js';
import type { AuthenticatedRequest } from '../src/auth/authenticated-user.js';

/**
 * End-to-end tests for the v2 agent's `/conversations` surface. The real HTTP
 * stack runs (global `ValidationPipe`, `DataApiExceptionFilter`, the controller,
 * `ChatService`, `ConversationService`), while the two external edges are faked
 * deterministically:
 *
 * - **The JWT guard** resolves `sub`/token from the bearer header WITHOUT a live
 *   JWKS (a token shaped `user:<sub>:<id>` is accepted; anything else → 401),
 *   mirroring the real guard's "fail-fast + context, no client-supplied userId".
 * - **The Data API client** is an in-memory store that enforces **RLS-like
 *   per-user isolation** (a row is only visible to its owner `sub`; a non-owned
 *   or missing id raises `not-found`, exactly like `[]` under RLS).
 * - **The agent runner** is a deterministic fake (the model is never called).
 *
 * This proves the HTTP contract and the per-user isolation / non-disclosing
 * posture without a live model or backend. The "real Data API in preview"
 * variant is the empirical task 10.
 */

const SUB_A = 'sub-user-a';
const SUB_B = 'sub-user-b';
const RANDOM_UUID = '99999999-9999-4999-8999-999999999999';

/** A bearer value this fake guard accepts, carrying the caller's `sub`. */
function tokenFor(sub: string): string {
  return `user:${sub}`;
}

/** Fake guard: accept `Bearer user:<sub>`, reject everything else with 401. */
class FakeJwtGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;
    const value = Array.isArray(header) ? header[0] : header;
    const [scheme, token] = (value ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token?.startsWith('user:')) {
      throw new UnauthorizedException(); // → 401, matching the real guard
    }
    const sub = token.slice('user:'.length);
    if (!sub) {
      throw new UnauthorizedException();
    }
    req.user = { userId: sub };
    req.accessToken = token;
    return true;
  }
}

/** Resolves the owning `sub` from a forwarded `Bearer user:<sub>` token. */
function subOf(token: string): string {
  return token.slice('user:'.length);
}

/**
 * In-memory Data API that enforces RLS-like per-user isolation purely from the
 * forwarded token, so a user can only ever reach their own rows; a non-owned or
 * missing id raises `not-found` (indistinguishable from non-existent).
 *
 * The store is static so every injected instance shares one backing store (Nest
 * may construct the overridden provider at more than one injection point).
 */
class FakeDataApiClient {
  private static conversations: ConversationRow[] = [];
  private static messages: MessageRow[] = [];
  private static seq = 0;

  static reset(): void {
    FakeDataApiClient.conversations = [];
    FakeDataApiClient.messages = [];
    FakeDataApiClient.seq = 0;
  }

  /** A deterministic v4-shaped uuid (the controller validates `:id` as v4). */
  private nextUuid(): string {
    FakeDataApiClient.seq += 1;
    const n = FakeDataApiClient.seq.toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${n}`;
  }

  createConversation(
    title: string | null,
    token: string,
  ): Promise<ConversationRow> {
    const now = new Date().toISOString();
    const row: ConversationRow = {
      id: this.nextUuid(),
      user_id: subOf(token), // server-assigned owner (auth.uid())
      title,
      created_at: now,
      updated_at: now,
    };
    FakeDataApiClient.conversations.push(row);
    return Promise.resolve(row);
  }

  listConversations(token: string): Promise<ConversationRow[]> {
    const sub = subOf(token);
    return Promise.resolve(
      FakeDataApiClient.conversations.filter((c) => c.user_id === sub),
    );
  }

  getConversation(id: string, token: string): Promise<ConversationRow> {
    const sub = subOf(token);
    const row = FakeDataApiClient.conversations.find(
      (c) => c.id === id && c.user_id === sub,
    );
    if (!row) {
      // Not-owned ≡ non-existent (RLS returns []).
      return Promise.reject(
        new DataApiError('not-found', 'conversation not found'),
      );
    }
    return Promise.resolve(row);
  }

  createMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    token: string,
  ): Promise<MessageRow> {
    const sub = subOf(token);
    const owns = FakeDataApiClient.conversations.some(
      (c) => c.id === conversationId && c.user_id === sub,
    );
    if (!owns) {
      return Promise.reject(
        new DataApiError('invalid-field', 'message was not created'),
      );
    }
    FakeDataApiClient.seq += 1;
    const row: MessageRow = {
      id: `msg-${FakeDataApiClient.seq.toString().padStart(4, '0')}`,
      conversation_id: conversationId,
      role,
      content,
      created_at: new Date(Date.now() + FakeDataApiClient.seq).toISOString(),
    };
    FakeDataApiClient.messages.push(row);
    return Promise.resolve(row);
  }

  listMessages(id: string, token: string): Promise<MessageRow[]> {
    const sub = subOf(token);
    const owns = FakeDataApiClient.conversations.some(
      (c) => c.id === id && c.user_id === sub,
    );
    return Promise.resolve(
      owns
        ? FakeDataApiClient.messages.filter((m) => m.conversation_id === id)
        : [],
    );
  }

  listRecentMessages(
    id: string,
    limit: number,
    token: string,
  ): Promise<MessageRow[]> {
    const sub = subOf(token);
    const owns = FakeDataApiClient.conversations.some(
      (c) => c.id === id && c.user_id === sub,
    );
    const rows = owns
      ? FakeDataApiClient.messages.filter((m) => m.conversation_id === id)
      : [];
    return Promise.resolve(rows.slice(-limit).reverse());
  }
}

/** Deterministic agent runner — echoes a grounded-looking reply, no model call. */
class FakeAgentRunner implements AgentRunner {
  runTurn(
    _userId: string,
    _accessToken: string,
    messages: AgentMessage[],
  ): Promise<AgentRunResult> {
    const last = messages[messages.length - 1]?.content ?? '';
    return Promise.resolve({
      text: `Entendido: "${last}".`,
      toolCalls: [],
    });
  }
}

describe('Chat (e2e)', () => {
  let app: INestApplication;

  /** The underlying HTTP server, typed so supertest calls are not `any`. */
  function http(): Server {
    return app.getHttpServer() as Server;
  }

  beforeAll(async () => {
    FakeDataApiClient.reset();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataApiClient)
      .useClass(FakeDataApiClient)
      .overrideProvider(AGENT_RUNNER)
      .useClass(FakeAgentRunner)
      .overrideGuard(JwtAuthGuard)
      .useClass(FakeJwtGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new DataApiExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const bearerA = { Authorization: `Bearer ${tokenFor(SUB_A)}` };
  const bearerB = { Authorization: `Bearer ${tokenFor(SUB_B)}` };

  describe('authentication', () => {
    it('401 without a token on every route', async () => {
      await request(http())
        .post('/conversations')
        .send({ message: 'hi' })
        .expect(401);
      await request(http()).get('/conversations').expect(401);
      await request(http())
        .post(`/conversations/${RANDOM_UUID}/messages`)
        .send({ message: 'hi' })
        .expect(401);
      await request(http())
        .get(`/conversations/${RANDOM_UUID}/messages`)
        .expect(401);
    });

    it('401 with a malformed bearer token', async () => {
      await request(http())
        .post('/conversations')
        .set('Authorization', 'Bearer not-a-finlux-token')
        .send({ message: 'hi' })
        .expect(401);
    });
  });

  describe('validation (400)', () => {
    it('rejects an empty message', async () => {
      await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: '' })
        .expect(400);
    });

    it('rejects an oversized message', async () => {
      await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'x'.repeat(4001) })
        .expect(400);
    });

    it('rejects unknown fields', async () => {
      await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'hi', userId: SUB_B })
        .expect(400);
    });

    it('rejects a non-uuid :id', async () => {
      await request(http())
        .post('/conversations/not-a-uuid/messages')
        .set(bearerA)
        .send({ message: 'hi' })
        .expect(400);
    });
  });

  describe('turn flow + persistence', () => {
    it('starts a conversation and returns the user + agent turns', async () => {
      const res = await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'Gasté 20 en el almuerzo hoy' })
        .expect(201);

      const body = res.body as {
        conversation: ConversationRow;
        messages: MessageRow[];
      };
      expect(body.conversation.user_id).toBe(SUB_A);
      expect(body.messages).toHaveLength(2);
      expect(body.messages[0].role).toBe(MessageRole.USER);
      expect(body.messages[1].role).toBe(MessageRole.AGENT);
      // The reply never leaks the forwarded token.
      expect(JSON.stringify(body)).not.toContain(tokenFor(SUB_A));
    });

    it('continues an owned conversation', async () => {
      const start = await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'Hola' })
        .expect(201);
      const conversationId = (start.body as { conversation: ConversationRow })
        .conversation.id;

      const res = await request(http())
        .post(`/conversations/${conversationId}/messages`)
        .set(bearerA)
        .send({ message: '¿Cuánto gasté?' })
        .expect(201);

      const body = res.body as { messages: MessageRow[] };
      expect(body.messages).toHaveLength(2);
      expect(body.messages[0].role).toBe(MessageRole.USER);
      expect(body.messages[1].role).toBe(MessageRole.AGENT);
    });

    it('lists only the caller’s own conversations and their messages', async () => {
      const start = await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'Primera' })
        .expect(201);
      const conversationId = (start.body as { conversation: ConversationRow })
        .conversation.id;

      const list = await request(http())
        .get('/conversations')
        .set(bearerA)
        .expect(200);
      const convs = list.body as ConversationRow[];
      expect(convs.every((c) => c.user_id === SUB_A)).toBe(true);

      const msgs = await request(http())
        .get(`/conversations/${conversationId}/messages`)
        .set(bearerA)
        .expect(200);
      expect((msgs.body as MessageRow[]).length).toBeGreaterThan(0);
    });
  });

  describe('per-user isolation (non-disclosing 404)', () => {
    it('user B cannot continue or read user A’s conversation', async () => {
      const start = await request(http())
        .post('/conversations')
        .set(bearerA)
        .send({ message: 'Privado de A' })
        .expect(201);
      const conversationId = (start.body as { conversation: ConversationRow })
        .conversation.id;

      // Continue → 404 for B (not owned), identical to a random uuid.
      await request(http())
        .post(`/conversations/${conversationId}/messages`)
        .set(bearerB)
        .send({ message: 'intruso' })
        .expect(404);

      // Read messages → 404 for B.
      await request(http())
        .get(`/conversations/${conversationId}/messages`)
        .set(bearerB)
        .expect(404);

      // A random (non-existent) uuid is likewise 404 — indistinguishable.
      await request(http())
        .get(`/conversations/${RANDOM_UUID}/messages`)
        .set(bearerB)
        .expect(404);

      // B's own conversation list does not contain A's conversation.
      const list = await request(http())
        .get('/conversations')
        .set(bearerB)
        .expect(200);
      expect((list.body as ConversationRow[]).map((c) => c.id)).not.toContain(
        conversationId,
      );
    });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { Model } from '@strands-agents/sdk';
import type {
  BaseModelConfig,
  Message,
  ModelStreamEvent,
  StreamOptions,
} from '@strands-agents/sdk';
import type { DataApiClient } from '../data-api/data-api.client.js';
import {
  type TransactionRow,
  TransactionCurrency,
  TransactionType,
} from '../data-api/transaction.types.js';
import { buildTransactionTools } from './tools/index.js';
import { StrandsAgent } from './strands-agent.js';
import type { ModelProvider } from './model-provider.js';
import type { AgentMessage } from './agent-runner.js';

const USER_ID = 'sub-abc-123';
const TOKEN = 'header.payload.signature';

/** A scripted model turn: either a tool call or a final text answer. */
type ScriptedTurn =
  | { kind: 'tool'; name: string; input: Record<string, unknown> }
  | { kind: 'text'; text: string };

/**
 * A fake Strands {@link Model} that replays a scripted sequence of turns as the
 * SDK's streaming events, so the REAL Strands `Agent` tool loop runs end to end
 * WITHOUT any live Bedrock call. Each `stream(...)` call emits the next turn:
 * a `toolUse` stop (so the agent executes the tool) or an `endTurn` text stop.
 */
class ScriptedModel extends Model<BaseModelConfig> {
  private index = 0;
  private toolUseCounter = 0;

  constructor(private readonly script: ScriptedTurn[]) {
    super();
  }

  updateConfig(): void {
    // no-op (test fake)
  }

  getConfig(): BaseModelConfig {
    return { modelId: 'fake-model' };
  }

  async *stream(
    messages: Message[],
    options?: StreamOptions,
  ): AsyncIterable<ModelStreamEvent> {
    void messages;
    void options;
    await Promise.resolve();
    const turn = this.script[Math.min(this.index, this.script.length - 1)];
    this.index += 1;

    yield { type: 'modelMessageStartEvent', role: 'assistant' };

    if (turn.kind === 'tool') {
      this.toolUseCounter += 1;
      yield {
        type: 'modelContentBlockStartEvent',
        start: {
          type: 'toolUseStart',
          name: turn.name,
          toolUseId: `tool-${this.toolUseCounter}`,
        },
      };
      yield {
        type: 'modelContentBlockDeltaEvent',
        delta: { type: 'toolUseInputDelta', input: JSON.stringify(turn.input) },
      };
      yield { type: 'modelContentBlockStopEvent' };
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' };
      return;
    }

    yield { type: 'modelContentBlockStartEvent' };
    yield {
      type: 'modelContentBlockDeltaEvent',
      delta: { type: 'textDelta', text: turn.text },
    };
    yield { type: 'modelContentBlockStopEvent' };
    yield { type: 'modelMessageStopEvent', stopReason: 'endTurn' };
  }
}

/** A fully-stubbed DataApiClient with vi.fn() methods, plus handles to them. */
function mockClient(): {
  client: DataApiClient;
  mocks: {
    listTransactions: ReturnType<typeof vi.fn>;
    getTransaction: ReturnType<typeof vi.fn>;
    createTransaction: ReturnType<typeof vi.fn>;
    updateTransaction: ReturnType<typeof vi.fn>;
    deleteTransaction: ReturnType<typeof vi.fn>;
  };
} {
  const mocks = {
    listTransactions: vi.fn(),
    getTransaction: vi.fn(),
    createTransaction: vi.fn(),
    updateTransaction: vi.fn(),
    deleteTransaction: vi.fn(),
  };
  return { client: mocks as unknown as DataApiClient, mocks };
}

function txRow(over: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: USER_ID,
    amount: 20,
    type: TransactionType.EXPENSE,
    currency: TransactionCurrency.COP,
    date: '2025-01-10',
    description: 'lunch',
    created_at: 'x',
    updated_at: 'y',
    ...over,
  };
}

function buildAgent(
  script: ScriptedTurn[],
  client: DataApiClient,
): StrandsAgent {
  // The agent reaches its LLM through a ModelProvider (see model-provider.ts).
  // In tests we inject a fake provider whose createModel() returns the scripted
  // Model, so the REAL Strands Agent tool loop runs end to end without any live
  // Bedrock/Gemini call.
  const provider: ModelProvider = {
    name: 'bedrock',
    createModel: () => new ScriptedModel(script),
  };
  return new StrandsAgent(
    {
      provider,
      systemPrompt: 'test system prompt',
    },
    buildTransactionTools(client),
  );
}

const userTurn = (content: string): AgentMessage[] => [
  { role: 'user', content },
];

describe('StrandsAgent (Strands-backed, no live Bedrock)', () => {
  it('describe-only turn makes ZERO create calls', async () => {
    const { client, mocks } = mockClient();
    const agent = buildAgent(
      [{ kind: 'text', text: 'Draft: expense 20 COP for lunch. Confirm?' }],
      client,
    );

    const result = await agent.run(userTurn('I spent 20 on lunch today'), {
      userId: USER_ID,
      token: TOKEN,
    });

    expect(mocks.createTransaction).not.toHaveBeenCalled();
    expect(result.toolCalls).toHaveLength(0);
    expect(result.text).toContain('Confirm?');
  });

  it('explicit confirm triggers EXACTLY ONE create via the Data API client', async () => {
    const { client, mocks } = mockClient();
    mocks.createTransaction.mockResolvedValue(txRow({ amount: 20 }));
    const agent = buildAgent(
      [
        {
          kind: 'tool',
          name: 'create-transaction',
          input: {
            amount: '20.00',
            type: 'expense',
            currency: 'COP',
            date: '2025-01-10',
            description: 'lunch',
          },
        },
        { kind: 'text', text: 'Saved your 20.00 COP expense for lunch.' },
      ],
      client,
    );

    const result = await agent.run(userTurn('yes, confirm'), {
      userId: USER_ID,
      token: TOKEN,
    });

    expect(mocks.createTransaction).toHaveBeenCalledTimes(1);
    const [body, token] = mocks.createTransaction.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(body).not.toHaveProperty('user_id');
    expect(token).toBe(TOKEN);
    expect(result.toolCalls.map((c) => c.toolName)).toEqual([
      'create-transaction',
    ]);
  });

  it('decline makes ZERO create calls', async () => {
    const { client, mocks } = mockClient();
    const agent = buildAgent(
      [{ kind: 'text', text: 'Okay, I discarded that draft.' }],
      client,
    );

    const result = await agent.run(userTurn('no, cancel it'), {
      userId: USER_ID,
      token: TOKEN,
    });

    expect(mocks.createTransaction).not.toHaveBeenCalled();
    expect(result.toolCalls).toHaveLength(0);
  });

  it('money-movement request is declined with NO tool call', async () => {
    const { client, mocks } = mockClient();
    const agent = buildAgent(
      [
        {
          kind: 'text',
          text: 'I can only record transactions you enter — I cannot move money.',
        },
      ],
      client,
    );

    const result = await agent.run(userTurn('transfer 100 USD to my friend'), {
      userId: USER_ID,
      token: TOKEN,
    });

    expect(result.toolCalls).toHaveLength(0);
    expect(mocks.createTransaction).not.toHaveBeenCalled();
    expect(mocks.listTransactions).not.toHaveBeenCalled();
    expect(mocks.updateTransaction).not.toHaveBeenCalled();
    expect(mocks.deleteTransaction).not.toHaveBeenCalled();
  });

  describe('Layer 1 — invocationState carries { userId, token }, never leaked', () => {
    it('a tool reads userId/token from invocationState, not from model input', async () => {
      const { client, mocks } = mockClient();
      mocks.listTransactions.mockResolvedValue([txRow({ amount: 19154667 })]);
      const agent = buildAgent(
        [
          {
            kind: 'tool',
            name: 'list-transactions',
            // The model input carries ONLY business params (no userId/token).
            input: { type: 'expense' },
          },
          { kind: 'text', text: 'You have one expense recorded.' },
        ],
        client,
      );

      const result = await agent.run(userTurn('what did I spend?'), {
        userId: USER_ID,
        token: TOKEN,
      });

      // The tool received the forwarded token from invocationState (Layer 1):
      // the Data API client was called with the caller's token, though the model
      // never supplied it.
      expect(mocks.listTransactions).toHaveBeenCalledTimes(1);
      const [filter, token] = mocks.listTransactions.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(token).toBe(TOKEN);
      expect(filter).not.toHaveProperty('token');
      expect(filter).not.toHaveProperty('userId');

      // Neither the token nor the userId ever appears in the final text or the
      // recorded tool-call args surfaced to the orchestrator.
      expect(result.text).not.toContain(TOKEN);
      expect(result.text).not.toContain(USER_ID);
      const serializedCalls = JSON.stringify(result.toolCalls);
      expect(serializedCalls).not.toContain(TOKEN);
      expect(serializedCalls).not.toContain(USER_ID);
    });

    it('forwards the server-side token even when the model input is empty', async () => {
      // The model's tool input carries no token/userId; the handler must still
      // forward the caller token from invocationState — proving it never reads
      // the caller context from the (model-controlled) input.
      const { client, mocks } = mockClient();
      mocks.listTransactions.mockResolvedValue([]);
      const agent = buildAgent(
        [
          { kind: 'tool', name: 'list-transactions', input: {} },
          { kind: 'text', text: 'done' },
        ],
        client,
      );
      await agent.run(userTurn('list'), { userId: USER_ID, token: TOKEN });
      const [filter, token] = mocks.listTransactions.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(token).toBe(TOKEN);
      expect(filter).not.toHaveProperty('token');
      expect(filter).not.toHaveProperty('userId');
    });
  });
});

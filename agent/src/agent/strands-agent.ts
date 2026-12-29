import {
  Agent,
  FunctionTool,
  type ToolList,
} from '@strands-agents/sdk';
import type {
  Model,
  ToolContext as StrandsToolContext,
} from '@strands-agents/sdk';
import type { JSONValue } from '@strands-agents/sdk';
import type { AgentMessage, AgentToolCall } from './agent-runner.js';
import type { ModelProvider } from './model-provider.js';
import type { ToolContext, ToolSet } from './tools/tool.types.js';

/** Config needed to run the Strands-backed agent. */
export interface StrandsAgentConfig {
  /** LLM backend. Tests can pass `{ name, createModel: () => fakeModel }`. */
  provider: ModelProvider;
  /** System prompt. */
  systemPrompt: string;
}

/**
 * The keys under which the per-turn, server-side values live in Strands'
 * `invocationState`. They are NOT part of any tool input schema, so the model
 * can neither read nor set them (Layer 1); the orchestrator writes them into
 * `invocationState` for each `invoke(...)`, and tool handlers read them back.
 */
const USER_ID_KEY = '__finlux_userId';
const TOKEN_KEY = '__finlux_token';
/** Internal key under which tool calls are recorded for the turn (tests/telemetry). */
const TOOL_CALLS_KEY = '__finlux_toolCalls';

/** Internal result of running one Strands turn. */
export interface StrandsRunResult {
  text: string;
  toolCalls: AgentToolCall[];
}

/**
 * Reads the server-side {@link ToolContext} out of Strands' `invocationState`.
 * Throws if the orchestrator failed to seed it (a programming error — it must
 * never be a model-fillable input).
 */
function readToolContext(
  invocationState: Record<string, unknown>,
): ToolContext {
  const userId = invocationState[USER_ID_KEY];
  const token = invocationState[TOKEN_KEY];
  if (typeof userId !== 'string' || typeof token !== 'string') {
    throw new Error('missing server-side tool context');
  }
  return { userId, token };
}

/**
 * Builds the Finlux agent on **Strands Agents** (design Decision 4): Strands
 * owns the model call and the tool loop, and the LLM is reached through the
 * {@link ModelProvider} (Bedrock or Gemini). The agent is given ONLY
 * the Finlux transaction tools (no built-in/vended Strands tools), so the tool
 * surface is minimal.
 *
 * ## Layer 1 (credential/data channel split)
 * The caller's `{ userId, token }` are passed per turn through Strands'
 * `invocationState` (not a tool input), so the model can neither read nor set
 * them. Each tool handler reads them back from `invocationState` and forwards
 * the token to the Data API. The token is never a tool input, never in a tool
 * result, and never logged. Tool inputs the model fills are validated by each
 * tool's zod schema before the handler runs (model output is untrusted).
 */
export class StrandsAgent {
  private readonly model: Model;
  private readonly systemPrompt: string;
  private readonly strandsTools: ToolList;

  constructor(
    config: StrandsAgentConfig,
    private readonly tools: ToolSet,
  ) {
    // The model and tool wrappers hold no conversation state: safe to share.
    this.model = config.provider.createModel();
    this.systemPrompt = config.systemPrompt;
    this.strandsTools = this.buildStrandsTools();
  }

  /**
   * A Strands `Agent` keeps the message history between invocations, so a new
   * one is built per turn. Sharing it would leak data across users.
   */
  private createAgent(): Agent {
    return new Agent({
      model: this.model,
      systemPrompt: this.systemPrompt,
      // Only the Finlux transaction tools — no built-in/vended Strands tools.
      tools: this.strandsTools,
      // Never print the conversation/tool activity to the console.
      printer: false,
      // A single attempt: no Strands-level retries.
      retryStrategy: null,
    });
  }

  /** Wraps each framework-agnostic tool as a Strands `FunctionTool`. */
  private buildStrandsTools(): ToolList {
    return Object.values(this.tools).map((tool) => {
      return new FunctionTool({
        name: tool.name,
        description: tool.description,
        // The model-facing JSON Schema carries ONLY business params (Layer 1);
        // it never declares userId/token.
        inputSchema: tool.inputSchema,
        callback: async (input: unknown, toolContext?: StrandsToolContext) => {
          const invocationState = toolContext?.invocationState ?? {};
          // Layer 1: read the caller context from invocationState, not input.
          const context = readToolContext(invocationState);
          this.recordToolCall(invocationState, tool.name, input);
          // Validate the (untrusted) model input, then run the thin wrapper.
          const parsed = tool.validate.parse(input);
          const output = await tool.execute(parsed, context);
          return output as JSONValue;
        },
      });
    });
  }

  /** Appends a tool call to the per-turn record kept in `invocationState`. */
  private recordToolCall(
    invocationState: Record<string, unknown>,
    toolName: string,
    args: unknown,
  ): void {
    const existing = invocationState[TOOL_CALLS_KEY];
    const calls: AgentToolCall[] = Array.isArray(existing)
      ? (existing as AgentToolCall[])
      : [];
    calls.push({ toolName, args });
    invocationState[TOOL_CALLS_KEY] = calls;
  }

  /**
   * Runs one agent turn. `context` carries the server-side `{ userId, token }`,
   * which are placed in Strands' `invocationState` (never a tool input, never
   * logged). Returns the final text plus the tool calls performed.
   */
  async run(
    messages: AgentMessage[],
    context: ToolContext,
  ): Promise<StrandsRunResult> {
    const invocationState: Record<string, unknown> = {
      [USER_ID_KEY]: context.userId,
      [TOKEN_KEY]: context.token,
      [TOOL_CALLS_KEY]: [] as AgentToolCall[],
    };

    const result = await this.createAgent().invoke(
      messages.map((m) => ({
        role: m.role,
        content: [{ text: m.content }],
      })),
      { invocationState },
    );

    const recorded = result.invocationState[TOOL_CALLS_KEY];
    const toolCalls: AgentToolCall[] = Array.isArray(recorded)
      ? (recorded as AgentToolCall[])
      : [];
    return { text: result.toString().trim(), toolCalls };
  }
}

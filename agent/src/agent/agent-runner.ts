/**
 * Port over the LLM agent so the HTTP/orchestration layer never depends on the
 * concrete model/SDK. The real implementation drives Amazon Bedrock Converse
 * directly (`AgentService`); tests inject a deterministic fake. The model is
 * never called in tests.
 */

/** A chat message in the agent's wire format (assistant === the agent). */
export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A tool invocation the agent performed during a turn (surfaced for tests). */
export interface AgentToolCall {
  toolName: string;
  args?: unknown;
}

/** Result of a single agent turn. */
export interface AgentRunResult {
  text: string;
  toolCalls: AgentToolCall[];
}

/** The injectable port. */
export interface AgentRunner {
  /**
   * Runs one agent turn for `userId` over the provided message history. Both
   * `userId` and the caller's raw JWT `accessToken` are captured server-side
   * and passed to every tool (so each tool is scoped to the caller and forwards
   * the token to the Data API); neither is ever part of any tool input the
   * model fills (Layer 1).
   */
  runTurn(
    userId: string,
    accessToken: string,
    messages: AgentMessage[],
  ): Promise<AgentRunResult>;
}

/** DI token for the {@link AgentRunner} port. */
export const AGENT_RUNNER = Symbol('AGENT_RUNNER');

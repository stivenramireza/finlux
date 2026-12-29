import type { ZodType } from 'zod';

/**
 * The per-turn, server-side context every data tool receives. Both the caller's
 * `userId` (the Cognito `sub`) and the caller's raw JWT `token` are captured
 * server-side by the orchestrator (`AgentService`) and passed to the tool
 * handler — they are **never** part of the tool's input schema, so the model can
 * neither read nor set them (Layer 1). The handler forwards `token` to the Data
 * API; RLS is the ownership authority.
 */
export interface ToolContext {
  userId: string;
  token: string;
}

/**
 * A framework-agnostic agent tool. Decoupled from any specific agent framework
 * (Strands/Mastra) so the orchestration can drive it over Bedrock Converse
 * directly. `inputSchema` is a Bedrock Converse JSON Schema (for the model);
 * `validate` is the zod guard applied to the model's (untrusted) output before
 * the handler runs.
 */
export interface AgentTool<Output = unknown> {
  /** Tool id the model calls (must match the Converse `toolSpec.name`). */
  readonly name: string;
  /** Human/model-facing description. */
  readonly description: string;
  /** Bedrock Converse JSON Schema for the tool input. */
  readonly inputSchema: Record<string, unknown>;
  /** Zod validator for the model's tool input (defense against bad output). */
  readonly validate: ZodType;
  /**
   * Executes the tool. `input` has already passed `validate`. `context` carries
   * the server-side `{ userId, token }` — never surfaced to the model.
   */
  execute(input: unknown, context: ToolContext): Promise<Output>;
}

/** A keyed set of tools (by tool name). */
export type ToolSet = Record<string, AgentTool>;

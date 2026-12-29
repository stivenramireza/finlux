import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataApiClient } from '../data-api/data-api.client.js';
import { buildTransactionTools } from './tools/index.js';
import type { ToolSet } from './tools/tool.types.js';
import { StrandsAgent } from './strands-agent.js';
import { FINLUX_SYSTEM_PROMPT } from './prompts/system-prompt.js';
import { requireEnv } from '../env.js';
import { createModelProvider } from './model-provider.js';
import { scrubJwtLike } from './egress-guardrail.js';
import type {
  AgentMessage,
  AgentRunResult,
  AgentRunner,
} from './agent-runner.js';

/**
 * Real, Strands-backed {@link AgentRunner}. Builds the Strands {@link Agent}
 * once (over the v2 Data API tools), failing fast if the region/model config is
 * invalid. Per turn it builds a server-side {@link ToolContext} carrying the
 * caller's `userId` + raw JWT and runs the agent; Strands owns the model call
 * and the tool loop (Bedrock or Gemini). Every tool is scoped to the
 * caller and forwards the JWT to the Data API via Strands' `invocationState`
 * (Layer 1 — never a tool input, never logged). The model is never invoked in
 * tests — tests use a fake runner instead of this service.
 */
@Injectable()
export class AgentService implements AgentRunner {
  private readonly logger = new Logger(AgentService.name);
  private readonly agent: StrandsAgent;
  private readonly tools: ToolSet;

  constructor(
    private readonly configService: ConfigService,
    private readonly dataApiClient: DataApiClient,
  ) {
    const timeZone = requireEnv(this.configService, 'AGENT_TIME_ZONE');

    this.tools = buildTransactionTools(this.dataApiClient, { timeZone });
    // Fails fast if the provider config is missing or unknown.
    this.agent = new StrandsAgent(
      {
        provider: createModelProvider(this.configService),
        systemPrompt: FINLUX_SYSTEM_PROMPT,
      },
      this.tools,
    );
  }

  async runTurn(
    userId: string,
    accessToken: string,
    messages: AgentMessage[],
  ): Promise<AgentRunResult> {
    // Both values live ONLY here, server-side: passed to the tools via Strands'
    // invocationState, never a tool input, never in the prompt, never logged (Layer 1).
    try {
      const result = await this.agent.run(messages, {
        userId,
        token: accessToken,
      });
      // Egress guardrail (Layer 1): scrub any JWT-shaped substring before the
      // reply leaves the backend.
      const text = scrubJwtLike(result.text);
      return { text, toolCalls: result.toolCalls };
    } catch (error) {
      // Never log message bodies, amounts, descriptions, or tokens.
      this.logger.error(
        `Agent turn failed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw error;
    }
  }
}

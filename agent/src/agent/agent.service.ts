import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataApiClient } from '../data-api/data-api.client.js';
import { buildTransactionTools } from './tools/index.js';
import type { ToolSet } from './tools/tool.types.js';
import { StrandsAgent } from './strands-agent.js';
import { FINLUX_SYSTEM_PROMPT } from './prompts/system-prompt.js';
import { scrubJwtLike } from './egress-guardrail.js';
import type {
  AgentMessage,
  AgentRunResult,
  AgentRunner,
} from './agent-runner.js';

const DEFAULT_MODEL_ID = 'us.amazon.nova-pro-v1:0';
const DEFAULT_REGION = 'us-east-2';
const DEFAULT_MAX_TOKENS = 1024;

/**
 * Real, Strands-backed {@link AgentRunner}. Builds the Strands {@link Agent}
 * once (over the v2 Data API tools), failing fast if the region/model config is
 * missing. Per turn it builds a server-side {@link ToolContext} carrying the
 * caller's `userId` + raw JWT and runs the agent; Strands owns the model call
 * and the tool loop (Bedrock via `BedrockModel`). Every tool is scoped to the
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
    const region = this.resolveRegion();
    const modelId =
      this.configService.get<string>('AGENT_MODEL_ID') ?? DEFAULT_MODEL_ID;
    const maxTokens = this.resolveMaxTokens();
    const timeZone = this.configService.get<string>('AGENT_TIME_ZONE');

    this.tools = buildTransactionTools(this.dataApiClient, { timeZone });
    this.agent = new StrandsAgent(
      {
        region,
        modelId,
        maxTokens,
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

  /**
   * Resolves the AWS region. In Lambda the runtime provides `AWS_REGION`; a
   * configured `AWS_REGION` wins, else the single-Region default (us-east-2).
   */
  private resolveRegion(): string {
    const region = this.configService.get<string>('AWS_REGION');
    if (region && region.trim().length > 0) {
      return region;
    }
    return DEFAULT_REGION;
  }

  private resolveMaxTokens(): number {
    const configured = Number(
      this.configService.get<string>('AGENT_MAX_TOKENS'),
    );
    return Number.isInteger(configured) && configured > 0
      ? configured
      : DEFAULT_MAX_TOKENS;
  }
}

import type { ConfigService } from '@nestjs/config';
import type { Model } from '@strands-agents/sdk';
import { BedrockModel } from '@strands-agents/sdk/models/bedrock';
import { GoogleModel } from '@strands-agents/sdk/models/google';
import { requireEnv, requirePositiveInt } from '../env.js';

/** Contract every LLM backend implements so the agent can swap between them. */
export interface ModelProvider {
  readonly name: 'bedrock' | 'gemini';
  createModel(): Model;
}

export interface BedrockProviderOptions {
  region: string;
  modelId: string;
  maxTokens: number;
}

export interface GeminiProviderOptions {
  apiKey: string;
  modelId: string;
  maxTokens: number;
}

export class BedrockModelProvider implements ModelProvider {
  readonly name = 'bedrock';

  constructor(private readonly options: BedrockProviderOptions) {}

  createModel(): Model {
    return new BedrockModel({
      ...this.options,
      // A single attempt: no AWS SDK retries.
      clientConfig: { maxAttempts: 1 },
    });
  }
}

export class GeminiModelProvider implements ModelProvider {
  readonly name = 'gemini';

  constructor(private readonly options: GeminiProviderOptions) {}

  createModel(): Model {
    const { apiKey, modelId, maxTokens } = this.options;
    return new GoogleModel({
      apiKey,
      modelId,
      params: { maxOutputTokens: maxTokens },
      // A single attempt: no Google SDK retries.
      clientConfig: { httpOptions: { retryOptions: { attempts: 1 } } },
    });
  }
}

/** Picks the provider from `AGENT_PROVIDER` (`bedrock` or `gemini`). */
export function createModelProvider(config: ConfigService): ModelProvider {
  const provider = requireEnv(config, 'AGENT_PROVIDER');
  const maxTokens = requirePositiveInt(config, 'AGENT_MAX_TOKENS');

  switch (provider) {
    case 'bedrock':
      return new BedrockModelProvider({
        region: requireEnv(config, 'AWS_REGION'),
        modelId: requireEnv(config, 'BEDROCK_MODEL_ID'),
        maxTokens,
      });
    case 'gemini':
      return new GeminiModelProvider({
        apiKey: requireEnv(config, 'GEMINI_API_KEY'),
        modelId: requireEnv(config, 'GEMINI_MODEL_ID'),
        maxTokens,
      });
    default:
      throw new Error(`Unknown AGENT_PROVIDER: ${provider}`);
  }
}

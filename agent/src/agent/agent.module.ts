import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DataApiModule } from '../data-api/data-api.module.js';
import { AgentService } from './agent.service.js';
import { AGENT_RUNNER } from './agent-runner.js';

/**
 * Wires the conversational agent. Imports `DataApiModule` for the PostgREST Data
 * API client (the only data path — no direct DB access) and `ConfigModule` for
 * the Bedrock model/region config. Exposes the agent behind the
 * {@link AGENT_RUNNER} port so the chat layer (and tests) depend on the port,
 * not on Bedrock directly.
 */
@Module({
  imports: [ConfigModule, DataApiModule],
  providers: [
    AgentService,
    { provide: AGENT_RUNNER, useExisting: AgentService },
  ],
  exports: [AGENT_RUNNER],
})
export class AgentModule {}

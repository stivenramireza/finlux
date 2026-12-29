import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AgentModule } from '../agent/agent.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DataApiModule } from '../data-api/data-api.module.js';
import { ConversationService } from './conversation.service.js';
import { ChatService } from './chat.service.js';
import { ChatController } from './chat.controller.js';

/**
 * Wires the chat/agent HTTP layer (v2, stateless): the Data-API-backed
 * conversation/message persistence, the turn orchestration (`ChatService`), and
 * the controller. Imports `AgentModule` for the `AGENT_RUNNER` port,
 * `DataApiModule` for the PostgREST client, `AuthModule` for the JWKS guard, and
 * `ConfigModule` for the context-window bound. No TypeORM — there is no local
 * database.
 */
@Module({
  imports: [ConfigModule, DataApiModule, AgentModule, AuthModule],
  controllers: [ChatController],
  providers: [ChatService, ConversationService],
})
export class ChatModule {}

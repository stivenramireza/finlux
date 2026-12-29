import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { DataApiModule } from './data-api/data-api.module.js';
import { AgentModule } from './agent/agent.module.js';
import { ChatModule } from './chat/chat.module.js';

/**
 * Root module of the **stateless v2 agent service** (spec 3). No local database,
 * crypto, users, sessions, or mail — the agent reaches the user's data over the
 * v2 Data API (spec 1) on the user's behalf (JWT from spec 2), and runs the
 * Finlux agent against Amazon Bedrock. Feature modules:
 * - `AuthModule` — the JWKS-verifying JWT guard (fail-fast + context).
 * - `DataApiModule` — the PostgREST Data API client (the only data path).
 * - `AgentModule` — the Bedrock-backed agent behind the `AGENT_RUNNER` port.
 * - `ChatModule` — the `/conversations` HTTP surface + turn orchestration.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    AuthModule,
    DataApiModule,
    AgentModule,
    ChatModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}

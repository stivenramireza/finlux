import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DataApiClient } from './data-api.client.js';

/**
 * Owns the v2 Data API boundary: the PostgREST `DataApiClient` is the ONLY data
 * path for the stateless agent (transactions, conversations, messages) — there
 * is no local database and no TypeORM. Every call is made on the user's behalf
 * (JWT forwarded), with RLS as the ownership authority. Exported so the agent
 * and chat layers can reach the user's data.
 */
@Module({
  imports: [ConfigModule],
  providers: [DataApiClient],
  exports: [DataApiClient],
})
export class DataApiModule {}

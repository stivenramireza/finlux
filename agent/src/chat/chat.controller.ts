import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { AccessToken } from '../auth/access-token.decorator.js';
import { ChatService } from './chat.service.js';
import type {
  SendMessageResult,
  StartConversationResult,
} from './chat.service.js';
import { ConversationService } from './conversation.service.js';
import type {
  ConversationRow,
  MessageRow,
} from '../data-api/transaction.types.js';
import { StartConversationDto } from './dto/start-conversation.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';

/**
 * Authenticated conversational-agent surface (v2, stateless). Every handler is
 * scoped to the caller: `@CurrentUser('userId')` gives the Cognito `sub` (for
 * context) and `@AccessToken()` gives the raw JWT the services forward to the
 * Data API, where RLS is the ownership authority. Ownership is never taken from
 * the body/query/path. The `:id` param is validated as a v4 uuid (transaction/
 * conversation ids stay uuid in v2), so a malformed id is `400` before any
 * service runs; a well-formed but non-owned id is `404` (RLS returns `[]`).
 */
@Controller('conversations')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly conversationService: ConversationService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  startConversation(
    @CurrentUser('userId') userId: string,
    @AccessToken() accessToken: string,
    @Body() dto: StartConversationDto,
  ): Promise<StartConversationResult> {
    return this.chatService.startConversation(
      userId,
      accessToken,
      dto.message,
      dto.title,
    );
  }

  @Post(':id/messages')
  @HttpCode(HttpStatus.CREATED)
  sendMessage(
    @CurrentUser('userId') userId: string,
    @AccessToken() accessToken: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SendMessageDto,
  ): Promise<SendMessageResult> {
    return this.chatService.sendMessage(userId, accessToken, id, dto.message);
  }

  @Get()
  findAll(@AccessToken() accessToken: string): Promise<ConversationRow[]> {
    return this.conversationService.findAll(accessToken);
  }

  @Get(':id/messages')
  listMessages(
    @AccessToken() accessToken: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<MessageRow[]> {
    return this.conversationService.listMessages(id, accessToken);
  }
}

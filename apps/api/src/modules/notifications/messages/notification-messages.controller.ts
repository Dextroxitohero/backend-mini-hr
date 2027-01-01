import {
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { CurrentAuthorization, RequirePermissions } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import {
  MESSAGE_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
} from '@app/notifications';
import { AuditDenied } from '../../rbac';
import { GetMessageUseCase } from './get-message.use-case';
import { ListMessagesUseCase } from './list-messages.use-case';
import { MessageIdPipe, messageIdOrNull } from './message-id.pipe';
import {
  DEFAULT_MESSAGE_SORT,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  MESSAGE_SORTS,
  parseListMessages,
} from './message-input';
import {
  MESSAGE_PAGE_SCHEMA,
  MESSAGE_SCHEMA,
  toMessagePageResponse,
  toMessageResponse,
} from './message-response';
import type { MessagePageResponse, MessageResponse } from './message-response';
import { RetryMessageUseCase } from './retry-message.use-case';

/** Registro de mensajes del tenant (contracts/API.md §12.2). */
@Controller('notifications/messages')
export class NotificationMessagesController {
  constructor(
    private readonly listMessages: ListMessagesUseCase,
    private readonly getMessage: GetMessageUseCase,
    private readonly retryMessage: RetryMessageUseCase,
  ) {}

  @Get()
  @RequirePermissions('notifications:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Mensajes enviados por el tenant',
    description: 'Requiere `notifications:read`.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_PAGE_LIMIT,
      default: DEFAULT_PAGE_LIMIT,
    },
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      '`page.nextCursor` de la página anterior, con el mismo `sort` y los mismos filtros.',
    schema: { type: 'string' },
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    schema: {
      type: 'string',
      enum: [...MESSAGE_SORTS],
      default: DEFAULT_MESSAGE_SORT,
    },
  })
  @ApiQuery({
    name: 'status',
    required: false,
    schema: { type: 'string', enum: [...MESSAGE_STATUSES] },
  })
  @ApiQuery({
    name: 'channel',
    required: false,
    schema: { type: 'string', enum: [...NOTIFICATION_CHANNELS] },
  })
  @ApiQuery({
    name: 'eventType',
    required: false,
    schema: { type: 'string', enum: [...NOTIFICATION_EVENT_TYPES] },
  })
  @ApiOkResponse({
    description: 'Página de mensajes, sin su contenido.',
    schema: MESSAGE_PAGE_SCHEMA,
  })
  async list(
    @CurrentAuthorization() context: AuthorizationContext,
    @Query() query: Record<string, unknown>,
  ): Promise<MessagePageResponse> {
    const input = parseListMessages(query);
    const page = await this.listMessages.execute(context, input);
    return toMessagePageResponse(page, input.limit);
  }

  @Get(':messageId')
  @RequirePermissions('notifications:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Un mensaje',
    description: 'Requiere `notifications:read`.',
  })
  @ApiOkResponse({
    description: 'El mensaje, sin su contenido.',
    schema: MESSAGE_SCHEMA,
  })
  async get(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('messageId', MessageIdPipe) messageId: string,
  ): Promise<MessageResponse> {
    return toMessageResponse(await this.getMessage.execute(context, messageId));
  }

  /** No lee el cuerpo: la clave idempotente la genera el servidor. */
  @Post(':messageId/retry')
  @HttpCode(202)
  @RequirePermissions('notifications:retry')
  @AuditDenied(
    'notification-message.retry',
    'notification-message',
    ({ messageId }) => messageIdOrNull(messageId),
  )
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Reintenta un mensaje fallido',
    description:
      'Requiere `notifications:retry`. `409` si no es reintentable, también si ya no se conservan sus datos o llevaba un código o enlace secreto.',
  })
  @ApiAcceptedResponse({
    description: 'El mensaje, otra vez `queued`.',
    schema: MESSAGE_SCHEMA,
  })
  async retry(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('messageId', MessageIdPipe) messageId: string,
  ): Promise<MessageResponse> {
    return toMessageResponse(
      await this.retryMessage.execute(context, messageId),
    );
  }
}

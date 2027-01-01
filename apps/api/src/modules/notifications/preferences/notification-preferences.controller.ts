import { Body, Controller, Get, Header, Put } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger';
import { CurrentAuthorization, RequireSession } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
} from '@app/notifications';
import type { NotificationPreference } from '@app/notifications';
import { GetPreferencesUseCase } from './get-preferences.use-case';
import { MAX_PREFERENCE_ITEMS, parsePreferences } from './preference-input';
import { preferenceOwnerOf } from './preference-owner';
import { UpdatePreferencesUseCase } from './update-preferences.use-case';

interface PreferencesResponse {
  readonly items: readonly NotificationPreference[];
}

const SETTING_PROPERTIES: Record<string, SchemaObject> = {
  eventType: { type: 'string', enum: [...NOTIFICATION_EVENT_TYPES] },
  channel: { type: 'string', enum: [...NOTIFICATION_CHANNELS] },
  allowed: { type: 'boolean' },
};

const RESPONSE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: [...Object.keys(SETTING_PROPERTIES), 'critical'],
        properties: {
          ...SETTING_PROPERTIES,
          critical: {
            type: 'boolean',
            description: 'Si es `true`, `allowed` siempre es `true`.',
          },
        },
      },
    },
  },
};

/** Preferencias propias del usuario de la sesión (contracts/API.md §12.2). */
@Controller('notification-preferences')
export class NotificationPreferencesController {
  constructor(
    private readonly getPreferences: GetPreferencesUseCase,
    private readonly updatePreferences: UpdatePreferencesUseCase,
  ) {}

  @Get()
  @RequireSession()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Preferencias de notificación propias',
    description: 'Requiere sesión en un tenant; no exige ningún permiso.',
  })
  @ApiOkResponse({
    description: 'Todas las combinaciones de evento y canal.',
    schema: RESPONSE_SCHEMA,
  })
  async get(
    @CurrentAuthorization() context: AuthorizationContext,
  ): Promise<PreferencesResponse> {
    const owner = preferenceOwnerOf(context);
    return { items: await this.getPreferences.execute(owner) };
  }

  @Put()
  @RequireSession()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Cambia las preferencias de notificación propias indicadas',
    description:
      'Requiere sesión en un tenant. Idempotente. Un tipo crítico desactivado rechaza el lote completo.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['items'],
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_PREFERENCE_ITEMS,
          description: 'Sin combinaciones repetidas.',
          items: {
            type: 'object',
            required: Object.keys(SETTING_PROPERTIES),
            additionalProperties: false,
            properties: SETTING_PROPERTIES,
          },
        },
      },
    },
  })
  @ApiOkResponse({
    description: 'Todas las combinaciones, igual que el `GET`.',
    schema: RESPONSE_SCHEMA,
  })
  async update(
    @CurrentAuthorization() context: AuthorizationContext,
    @Body() body: unknown,
  ): Promise<PreferencesResponse> {
    // Antes de validar el cuerpo: en plataforma responde 403, no 400.
    this.updatePreferences.assertOwner(context);
    const settings = parsePreferences(body);
    return { items: await this.updatePreferences.execute(context, settings) };
  }
}

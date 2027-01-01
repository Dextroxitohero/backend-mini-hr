import { Injectable } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { AppException } from '@app/common';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const isMessageId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/** El id tal como se guarda, o `null` si no puede ser de un mensaje. */
export const messageIdOrNull = (value: unknown): string | null =>
  isMessageId(value) ? value.toLowerCase() : null;

/**
 * Id de mensaje en la ruta. Los genera el servidor y son UUID: con otro formato
 * no puede existir, y responde 404 sin llegar al repositorio, porque PostgreSQL
 * falla al convertirlo.
 */
@Injectable()
export class MessageIdPipe implements PipeTransform<string, string> {
  transform(id: string): string {
    const messageId = messageIdOrNull(id);
    if (messageId === null) throw new AppException('NOT_FOUND');
    return messageId;
  }
}

import { Injectable } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { isAuditId } from '@app/audit';
import { AppException } from '@app/common';

/**
 * Id de evento en la ruta. Es opaco, pero con caracteres de control o más de 128
 * no puede existir: responde 404 sin llegar al repositorio.
 */
@Injectable()
export class AuditEventIdPipe implements PipeTransform<string, string> {
  transform(id: string): string {
    if (!isAuditId(id)) throw new AppException('NOT_FOUND');
    return id;
  }
}

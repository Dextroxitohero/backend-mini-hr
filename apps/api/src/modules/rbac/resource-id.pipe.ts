import { Injectable } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { AppException } from '@app/common';
import { hasControlCharacter } from './request-input';

/**
 * Id de recurso en la ruta. Con caracteres de control no puede existir: responde
 * 404 sin llegar al repositorio, porque PostgreSQL falla con un NUL.
 */
@Injectable()
export class ResourceIdPipe implements PipeTransform<string, string> {
  transform(id: string): string {
    if (hasControlCharacter(id)) throw new AppException('NOT_FOUND');
    return id;
  }
}

import { Catch, Logger } from '@nestjs/common';
import { AppException, HttpErrorFilter } from '@app/common';

/**
 * Mismo envelope que el filtro global, pero sus 5xx van a `debug`: quien lanza un
 * `AppException` en el webhook ya registró el motivo, y el filtro global añadiría
 * un `error` con su stack por cada petición de un tercero. Un error inesperado
 * no es un `AppException` y sigue en el filtro global.
 */
@Catch(AppException)
export class EmailWebhookErrorFilter extends HttpErrorFilter {
  constructor() {
    const logger = new Logger(EmailWebhookErrorFilter.name);
    const debug = (entry: unknown) => logger.debug(entry);
    super({ log: debug, warn: debug, error: debug, debug });
  }
}

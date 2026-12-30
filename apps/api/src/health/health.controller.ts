import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common';
import { Public } from '@app/authz';
import type { Response } from 'express';
import { ReadinessService } from './readiness.service';

/**
 * `/health` y `/ready` de la API interna: solo red interna (los consume el
 * Gateway y el orquestador del contenedor), sin prefijo `/api/v1` (BE-01-005).
 * El Gateway no los reenvía: su proxy solo cubre `/api/v1/*`.
 */
@Controller()
export class HealthController {
  constructor(private readonly readiness: ReadinessService) {}

  /** Liveness: el proceso responde. No consulta dependencias. */
  @Get('health')
  @Public()
  @Header('Cache-Control', 'no-store')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: 200 si PostgreSQL y Redis responden; si no, 503 con el mismo cuerpo. */
  @Get('ready')
  @Public()
  @Header('Cache-Control', 'no-store')
  async ready(@Res() res: Response): Promise<void> {
    const body = await this.readiness.check();
    res
      .status(
        body.status === 'ready'
          ? HttpStatus.OK
          : HttpStatus.SERVICE_UNAVAILABLE,
      )
      .json(body);
  }
}

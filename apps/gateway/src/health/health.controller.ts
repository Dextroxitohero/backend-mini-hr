import {
  Controller,
  Get,
  Header,
  HttpStatus,
  Inject,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { API_READINESS_CLIENT, toReadinessBody } from './readiness.types';
import type { ApiReadinessClient } from './readiness.types';

/**
 * Endpoints operativos del Gateway (contracts/API.md §8): sin autenticación,
 * sin versión y sin secretos, hostnames, versiones ni mensajes de error de
 * dependencias. `X-Request-Id` lo añade el middleware de contexto.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(API_READINESS_CLIENT) private readonly api: ApiReadinessClient,
  ) {}

  /** Liveness: el proceso del Gateway está vivo. No consulta dependencias. */
  @Get('health')
  @Header('Cache-Control', 'no-store')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: 200 si api, database y redis están `up`; si no, 503 con el mismo cuerpo. */
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Req() req: Request, @Res() res: Response): Promise<void> {
    const requestId = req.headers['x-request-id'];
    const body = toReadinessBody(
      await this.api.check(
        typeof requestId === 'string' ? requestId : undefined,
      ),
    );
    res
      .status(
        body.status === 'ready'
          ? HttpStatus.OK
          : HttpStatus.SERVICE_UNAVAILABLE,
      )
      .json(body);
  }
}

import { Agent, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, Get, Logger, Module, Res } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  AppException,
  HttpErrorFilter,
  JsonLogger,
  RequestContext,
  requestContextMiddleware,
} from '@app/common';
import { ContextualProcessor, JobProducer } from '@app/queue';
import type { JobEnvelope } from '@app/queue';
import type { Job } from 'bullmq';
import type { Response } from 'express';
import { GatewayModule } from './gateway.module';
import { configureHttpApp } from './http-app';

/**
 * Gateway → API → job → Worker por HTTP y sin Redis: la cola guarda lo que
 * recibe (12-audit, regla 8). La API usa las mismas capas de `@app/common` que su
 * `configureHttpApp`, que no se importa: una app no depende de otra.
 */
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const enqueued: JobEnvelope[] = [];
const producer = new JobProducer({
  name: 'email',
  add: (_name: string, data: JobEnvelope) => {
    enqueued.push(data);
    return Promise.resolve({ id: '1' });
  },
} as never);

@Controller('api/v1/correlation')
class CorrelationController {
  @Get()
  async enqueue(): Promise<{ requestId: string | undefined }> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await producer.enqueue('send', {});
    return { requestId: RequestContext.requestId() };
  }

  @Get('denied')
  denied(): never {
    throw new AppException('FORBIDDEN');
  }

  /** Empieza a responder y se queda a medias. */
  @Get('stalled')
  stalled(@Res() res: Response): void {
    res.write('{');
  }
}

@Module({ controllers: [CorrelationController] })
class CorrelationModule {}

class LoggingProcessor extends ContextualProcessor {
  protected handle(): Promise<void> {
    this.logger.log({ msg: 'job' });
    return Promise.resolve();
  }
}

interface LogLine {
  msg: string;
  path?: string;
  requestId?: string;
}

function collector(service: string) {
  const lines: LogLine[] = [];
  const logger = new JsonLogger({
    service,
    levels: ['log', 'warn', 'error'],
    write: (line) => lines.push(JSON.parse(line) as LogLine),
  });
  return { lines, logger };
}

describe('correlación Gateway → API → job → Worker', () => {
  let api: NestExpressApplication;
  let gateway: NestExpressApplication;
  let agent: Agent;
  let base: string;
  let apiLog: ReturnType<typeof collector>;
  let gatewayLog: ReturnType<typeof collector>;

  beforeEach(async () => {
    enqueued.length = 0;
    apiLog = collector('api');
    gatewayLog = collector('gateway');
    // Una sola conexión: el contexto no puede quedarse pegado al socket.
    agent = new Agent({ keepAlive: true, maxSockets: 1 });

    const apiRef = await Test.createTestingModule({
      imports: [CorrelationModule],
    }).compile();
    api = apiRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    api.use(requestContextMiddleware(apiLog.logger));
    api.useGlobalFilters(new HttpErrorFilter(apiLog.logger));
    await api.listen(0, '127.0.0.1');

    const config = {
      NODE_ENV: 'test' as const,
      API_INTERNAL_URL: `http://127.0.0.1:${(api.getHttpServer().address() as AddressInfo).port}`,
      GATEWAY_READINESS_TIMEOUT_MS: 500,
      GATEWAY_PROXY_TIMEOUT_MS: 500,
      GATEWAY_MAX_BODY_BYTES: 1024,
      GATEWAY_TRUSTED_PROXY_HOPS: 0,
      GATEWAY_WEBHOOK_RATE_LIMIT: 600,
    };
    const gatewayRef = await Test.createTestingModule({
      imports: [GatewayModule.forRoot(config)],
    }).compile();
    gateway = gatewayRef.createNestApplication<NestExpressApplication>({
      logger: false,
      bodyParser: false,
    });
    configureHttpApp(gateway, config, gatewayLog.logger);
    await gateway.listen(0, '127.0.0.1');
    base = await gateway.getUrl();
  });

  afterEach(async () => {
    agent.destroy();
    await gateway.close();
    await api.close();
  });

  function get(path: string, requestId?: string | string[]) {
    return new Promise<{ header: unknown; body: unknown }>(
      (resolve, reject) => {
        const headers =
          requestId === undefined ? {} : { 'x-request-id': requestId };
        request(
          `${base}/api/v1/correlation${path}`,
          { agent, headers },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => (text += chunk));
            res.on('error', reject);
            res.on('end', () =>
              resolve({
                header: res.headers['x-request-id'],
                body: JSON.parse(text),
              }),
            );
          },
        )
          .on('error', reject)
          .end();
      },
    );
  }

  const accessIds = (lines: LogLine[]) =>
    lines
      .filter(({ msg }) => msg === 'request completed')
      .map(({ requestId }) => requestId);

  /** El Worker procesa lo encolado; devuelve el requestId de sus logs. */
  async function workerIds(): Promise<(string | undefined)[]> {
    const { lines, logger } = collector('worker');
    Logger.overrideLogger(logger);
    try {
      for (const data of enqueued) {
        await new LoggingProcessor().process({
          id: '1',
          name: 'send',
          queueName: 'email',
          data,
          attemptsMade: 0,
          opts: {},
        } as unknown as Job);
      }
    } finally {
      Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    }
    return lines.map(({ requestId }) => requestId);
  }

  it('un requestId válido llega igual a los tres procesos', async () => {
    const { header, body } = await get('', 'cliente-1.A_b');
    expect(header).toBe('cliente-1.A_b');
    expect(body).toEqual({ requestId: 'cliente-1.A_b' });
    expect(accessIds(gatewayLog.lines)).toEqual(['cliente-1.A_b']);
    expect(accessIds(apiLog.lines)).toEqual(['cliente-1.A_b']);
    expect(enqueued[0].meta.requestId).toBe('cliente-1.A_b');
    expect(await workerIds()).toEqual(['cliente-1.A_b']);
  });

  it.each<[string, string | string[] | undefined]>([
    ['ausente', undefined],
    ['inválido', 'con espacio'],
    ['demasiado largo', 'x'.repeat(129)],
    ['repetido', ['a', 'b']],
  ])(
    '%s: el Gateway genera uno y es el de toda la cadena',
    async (_n, sent) => {
      const { header, body } = await get('', sent);
      expect(header).toMatch(UUID_V4);
      expect(body).toEqual({ requestId: header });
      expect(accessIds(gatewayLog.lines)).toEqual([header]);
      expect(accessIds(apiLog.lines)).toEqual([header]);
      expect(await workerIds()).toEqual([header]);
      expect(JSON.stringify([gatewayLog.lines, apiLog.lines])).not.toContain(
        'con espacio',
      );
    },
  );

  it('el envelope de error de la API lleva el mismo requestId', async () => {
    const { header, body } = await get('/denied', 'cliente-2');
    expect(header).toBe('cliente-2');
    expect(body).toMatchObject({
      error: { code: 'FORBIDDEN', requestId: 'cliente-2' },
    });
  });

  it('el aviso de una respuesta cortada lleva el requestId de su petición', async () => {
    // La primera deja abierta la conexión con la API, que se reutiliza.
    await get('', 'anterior');
    await expect(get('/stalled', 'atascada')).rejects.toThrow();
    expect(
      gatewayLog.lines.find(({ msg }) => msg === 'upstream response stalled'),
    ).toMatchObject({ requestId: 'atascada' });
  });

  it('peticiones seguidas por la misma conexión no mezclan su requestId', async () => {
    const ids = ['uno', 'dos', 'tres'];
    const replies = await Promise.all(ids.map((id) => get('', id)));
    expect(replies.map(({ body }) => body)).toEqual(
      ids.map((requestId) => ({ requestId })),
    );
    expect(accessIds(gatewayLog.lines)).toEqual(ids);
    expect(accessIds(apiLog.lines)).toEqual(ids);
    expect(await workerIds()).toEqual(ids);
  });
});

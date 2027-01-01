import type { LoggerService, LogLevel } from '@nestjs/common';
import { RequestContext } from '../http/request-context';
import { LineBudget, freeName, redact } from './redact';

export type { LogLevel };

/** Nivel de salida en el JSON (nombres estándar). */
const OUTPUT_LEVEL: Record<LogLevel, string> = {
  fatal: 'fatal',
  error: 'error',
  warn: 'warn',
  log: 'info',
  debug: 'debug',
  verbose: 'trace',
};

export type NodeEnvLike = 'development' | 'test' | 'staging' | 'production';

/** Niveles activos por ambiente: sin debug/verbose en staging y producción. */
export function logLevelsFor(nodeEnv: NodeEnvLike): LogLevel[] {
  return nodeEnv === 'staging' || nodeEnv === 'production'
    ? ['fatal', 'error', 'warn', 'log']
    : ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'];
}

export interface JsonLoggerOptions {
  /** Nombre del servicio: gateway, api o worker. */
  readonly service: string;
  readonly levels?: LogLevel[];
  /** Destino de cada línea JSON (por defecto stdout; error/fatal a stderr). */
  readonly write?: (line: string, level: LogLevel) => void;
  readonly now?: () => Date;
}

function defaultWrite(line: string, level: LogLevel): void {
  const stream =
    level === 'error' || level === 'fatal' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

/**
 * Logger estructurado: una línea JSON por evento con `time` (UTC), `level`,
 * `service`, `context`, `requestId` (si hay petición o job en curso),
 * `tenantId` (si el contexto lo define, p. ej. en jobs) y `msg`.
 * Los objetos se registran con claves sensibles redactadas, y todos los textos
 * (mensaje, stack, contexto) sin credenciales y con longitud acotada.
 * La línea completa no pasa de `MAX_LINE_BYTES`.
 */
export class JsonLogger implements LoggerService {
  private levels: Set<LogLevel>;
  private readonly write: (line: string, level: LogLevel) => void;
  private readonly now: () => Date;

  constructor(private readonly options: JsonLoggerOptions) {
    this.levels = new Set(options.levels ?? logLevelsFor('production'));
    this.write = options.write ?? defaultWrite;
    this.now = options.now ?? (() => new Date());
  }

  setLogLevels(levels: LogLevel[]): void {
    this.levels = new Set(levels);
  }

  log(message: unknown, ...params: unknown[]): void {
    this.emit('log', message, params);
  }
  error(message: unknown, ...params: unknown[]): void {
    this.emit('error', message, params);
  }
  warn(message: unknown, ...params: unknown[]): void {
    this.emit('warn', message, params);
  }
  debug(message: unknown, ...params: unknown[]): void {
    this.emit('debug', message, params);
  }
  verbose(message: unknown, ...params: unknown[]): void {
    this.emit('verbose', message, params);
  }
  fatal(message: unknown, ...params: unknown[]): void {
    this.emit('fatal', message, params);
  }

  private emit(level: LogLevel, message: unknown, params: unknown[]): void {
    if (!this.levels.has(level)) return;

    // Convención de Nest: el último parámetro string es el contexto; en
    // error(), un string previo es el stack.
    const rest = [...params];
    const context =
      typeof rest.at(-1) === 'string' ? (rest.pop() as string) : undefined;
    const isErrorLevel = level === 'error' || level === 'fatal';
    const stack =
      isErrorLevel && typeof rest[0] === 'string'
        ? (rest.shift() as string)
        : undefined;
    // `new Logger(ctx).error(obj)` de Nest envía el stack como `undefined`
    // explícito antes del contexto: no es un parámetro extra.
    if (isErrorLevel && rest.length === 1 && rest[0] === undefined) rest.pop();

    const base = {
      time: this.now().toISOString(),
      level: OUTPUT_LEVEL[level],
      service: this.options.service,
    };
    const line = stringifyEntry(base, () => {
      const budget = new LineBudget();
      const own: Record<string, unknown> = { ...base };
      if (context) own.context = redact(context, budget);
      const ctx = RequestContext.current();
      if (ctx?.requestId) own.requestId = redact(ctx.requestId, budget);
      // Solo si el contexto lo define (jobs del Worker): `null` = sin tenant.
      if (ctx && ctx.tenantId !== undefined) {
        own.tenantId = redact(ctx.tenantId, budget);
      }
      // El stack se calcula antes que el mensaje, aunque se escriba después: un
      // objeto enorme no debe dejarlo fuera de la línea.
      const tail: Record<string, unknown> = {};
      if (stack) tail.stack = redact(stack, budget);
      const fields = messageFields(message, budget);
      if (rest.length > 0) tail.extra = redact(rest, budget);
      return mergeFields(own, fields, tail);
    });
    this.write(line, level);
  }
}

function messageFields(message: unknown, budget: LineBudget): object {
  if (message instanceof Error) {
    return {
      msg: redact(message.message, budget),
      err: redact(message, budget),
    };
  }
  const safe =
    message !== null && typeof message === 'object'
      ? redact(message, budget)
      : redact(String(message), budget);
  // Un objeto puede quedar en texto (Date, binario, `toJSON`).
  return safe !== null && typeof safe === 'object' ? safe : { msg: safe };
}

/**
 * Une los campos de la línea con los del objeto registrado. Un campo del objeto
 * que coincide con uno propio de la línea sale con `_` delante (los que hagan
 * falta hasta dar con un nombre libre): no lo sustituye ni se pierde.
 */
function mergeFields(own: object, fields: object, tail: object): object {
  const reserved = new Set([...Object.keys(own), ...Object.keys(tail)]);
  const used = new Set([...reserved, ...Object.keys(fields)]);
  return Object.fromEntries([
    ...Object.entries(own),
    ...Object.entries(fields).map(([key, value]): [string, unknown] => [
      reserved.has(key) ? freeName(key, used) : key,
      value,
    ]),
    ...Object.entries(tail),
  ]);
}

/** Construye y serializa la línea; si algún valor lanza, la reemplaza. */
function stringifyEntry(base: object, build: () => object): string {
  try {
    return JSON.stringify(build());
  } catch {
    return JSON.stringify({ ...base, msg: '[log no serializable]' });
  }
}

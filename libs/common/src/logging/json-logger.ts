import type { LoggerService, LogLevel } from '@nestjs/common';
import { RequestContext } from '../http/request-context';
import { redact } from './redact';
import { redactText } from './redact-text';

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

    const entry: Record<string, unknown> = {
      time: this.now().toISOString(),
      level: OUTPUT_LEVEL[level],
      service: this.options.service,
    };
    const line = stringifyEntry(entry, () => {
      if (context) entry.context = redactText(context);
      const ctx = RequestContext.current();
      if (ctx?.requestId) entry.requestId = redactText(ctx.requestId);
      // Solo si el contexto lo define (jobs del Worker): `null` = sin tenant.
      if (ctx && ctx.tenantId !== undefined) entry.tenantId = ctx.tenantId;
      addMessage(entry, message);
      if (stack) entry.stack = redactText(stack);
      if (rest.length > 0) entry.extra = redact(rest);
    });
    this.write(line, level);
  }
}

function addMessage(entry: Record<string, unknown>, message: unknown): void {
  if (message instanceof Error) {
    entry.msg = redactText(message.message);
    entry.err = redact(message);
    return;
  }
  const safe =
    message !== null && typeof message === 'object'
      ? redact(message)
      : redactText(String(message));
  // Un objeto puede quedar en texto (Date, binario, `toJSON`).
  if (typeof safe === 'object') Object.assign(entry, safe);
  else entry.msg = safe;
}

/** Completa y serializa la línea; si algún valor lanza, la reemplaza. */
function stringifyEntry(
  entry: Record<string, unknown>,
  fill: () => void,
): string {
  const { time, level, service } = entry;
  try {
    fill();
    return JSON.stringify(entry);
  } catch {
    return JSON.stringify({
      time,
      level,
      service,
      msg: '[log no serializable]',
    });
  }
}

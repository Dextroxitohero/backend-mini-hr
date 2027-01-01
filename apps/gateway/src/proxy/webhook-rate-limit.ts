import { isIPv6 } from 'node:net';
import { AppException } from '@app/common';
import type { NextFunction, Request, Response } from 'express';
import { discardUnusedBody } from './discard-body';
import { isProxiedWebhook } from './upstream-path';

/** Ventana del límite. */
export const WEBHOOK_RATE_WINDOW_MS = 60_000;
/** IP recordadas a la vez: acota la memoria ante un origen distribuido. */
export const WEBHOOK_RATE_MAX_CLIENTS = 10_000;

interface Window {
  count: number;
  readonly endsAt: number;
}

/**
 * Peticiones por cliente en ventanas fijas de un minuto, en memoria: cada réplica
 * del Gateway lleva su cuenta. Las ventanas duran todas lo mismo y se guardan al
 * empezar, así que el `Map` está ordenado por su final y las vencidas van delante.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = () => performance.now(),
    private readonly maxClients = WEBHOOK_RATE_MAX_CLIENTS,
  ) {}

  /** Cuenta una petición. Devuelve 0 si cabe, o los segundos que debe esperar. */
  hit(client: string): number {
    const now = this.now();
    for (const [key, { endsAt }] of this.windows) {
      if (endsAt > now) break;
      this.windows.delete(key);
    }
    const current = this.windows.get(client);
    if (current) {
      current.count += 1;
      return current.count > this.limit
        ? Math.ceil((current.endsAt - now) / 1_000)
        : 0;
    }
    if (this.windows.size >= this.maxClients) {
      const [oldest] = this.windows.keys();
      this.windows.delete(oldest);
    }
    this.windows.set(client, {
      count: 1,
      endsAt: now + WEBHOOK_RATE_WINDOW_MS,
    });
    return 0;
  }

  get size(): number {
    return this.windows.size;
  }
}

/**
 * Clave de un cliente: su IPv4, o el prefijo /64 de su IPv6, porque quien tiene
 * una dirección IPv6 suele disponer del /64 entero.
 */
export function clientKey(ip: string | undefined): string {
  if (ip === undefined) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const rest = tail === '' ? 0 : tail.split(':').length;
    while (groups.length + rest < 8) groups.push('0');
    if (tail !== '') groups.push(...tail.split(':'));
  }
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':');
}

/**
 * Límite por IP de los webhooks que el Gateway reenvía: son las únicas rutas de
 * negocio sin sesión. Va antes del proxy, así que lo que se rechaza (`429` con
 * `Retry-After`) no llega a la API. La IP es la de `trust proxy`, la misma que se
 * reenvía: con un balanceador delante hay que declarar sus saltos en
 * `GATEWAY_TRUSTED_PROXY_HOPS`, o todos los clientes compartirían la suya.
 */
export function webhookRateLimit(options: {
  readonly perMinute: number;
  readonly maxBodyBytes: number;
}) {
  const limiter = new FixedWindowLimiter(options.perMinute);
  return (req: Request, res: Response, next: NextFunction): void => {
    const retryAfterSeconds = isProxiedWebhook(req.originalUrl)
      ? limiter.hit(clientKey(req.ip))
      : 0;
    if (retryAfterSeconds === 0) {
      next();
      return;
    }
    discardUnusedBody(req, res, options.maxBodyBytes);
    next(new AppException('RATE_LIMITED', { retryAfterSeconds }));
  };
}

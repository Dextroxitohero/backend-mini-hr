import { Inject, Injectable, createParamDecorator } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { AppException } from '@app/common';
import type { Request, Response } from 'express';
import { AUTHORIZATION_CONTEXT_PROVIDER } from './authorization-context';
import type {
  AuthorizationContext,
  AuthorizationContextProvider,
} from './authorization-context';
import { isAuthorizationContext } from './has-permissions';
import { PermissionEvaluator } from './permission-evaluator';
import { getRouteAccess } from './route-access';

/** Contexto con el que se autorizó cada petición; el cliente no lo alcanza. */
const authorizedContexts = new WeakMap<object, AuthorizationContext>();

/**
 * Guard global de permisos, cerrado por defecto: una ruta sin `@Public`,
 * `@RequireSession` ni `@RequirePermissions` responde 403. Sin sesión, 401; sin
 * permiso o con un contexto fuera de tipo, 403.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    @Inject(AUTHORIZATION_CONTEXT_PROVIDER)
    private readonly contextProvider: AuthorizationContextProvider,
    private readonly evaluator: PermissionEvaluator,
  ) {}

  async canActivate(execution: ExecutionContext): Promise<boolean> {
    const access = getRouteAccess(execution.getHandler());
    if (access?.kind === 'public') return true;

    const http = execution.switchToHttp();
    try {
      if (!access) throw new AppException('FORBIDDEN');
      const request = http.getRequest<Request>();
      const context = await this.contextProvider.getContext(request);
      if (!context) throw new AppException('UNAUTHENTICATED');
      if (!isAuthorizationContext(context)) throw new AppException('FORBIDDEN');

      if (access.kind !== 'session') {
        const required = access.alternatives.find(
          ({ scope }) => scope === undefined || scope === context.scope,
        );
        const granted =
          required !== undefined &&
          (await this.evaluator.isGranted(context, required.permissions));
        if (granted !== true) throw new AppException('FORBIDDEN');
      }

      authorizedContexts.set(request, context);
      return true;
    } catch (error) {
      // Nest aplica `@Header` después de los guards: sin esto, la denegación
      // saldría sin `no-store`.
      http.getResponse<Response>().setHeader('Cache-Control', 'no-store');
      throw error;
    }
  }
}

/**
 * Parámetro con el contexto que autorizó `PermissionsGuard`. En una ruta
 * `@Public` no hay contexto y responde 401.
 */
export const CurrentAuthorization = createParamDecorator(
  (_data: unknown, execution: ExecutionContext): AuthorizationContext => {
    const request = execution.switchToHttp().getRequest<Request>();
    const context = authorizedContexts.get(request);
    if (!context) throw new AppException('UNAUTHENTICATED');
    return context;
  },
);

import { Inject, Injectable, SetMetadata } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { AuditSink, isAuditResourceId } from '@app/audit';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  PermissionEvaluator,
  PermissionsGuard,
  isAuthorizationContext,
} from '@app/authz';
import type {
  AuthorizationContext,
  AuthorizationContextProvider,
} from '@app/authz';
import { AppException } from '@app/common';
import type { Request } from 'express';
import { recordContextAudit } from './record-context-audit';
import type { ContextAuditAttempt } from './record-context-audit';

type RouteParams = Readonly<Record<string, string>>;

interface RouteAudit extends Pick<
  ContextAuditAttempt,
  'action' | 'resourceType'
> {
  /** Id del recurso según la ruta; `null` si no tiene o no es válido. */
  readonly resourceId: (params: RouteParams) => string | null;
}

const ROUTE_AUDIT_METADATA = Symbol('ROUTE_AUDIT_METADATA');

/**
 * Audita el `403` con el que el guard deniega esta ruta. Solo para operaciones
 * de un tenant que cambian algo: las lecturas no se auditan.
 */
export const AuditDenied = (
  action: RouteAudit['action'],
  resourceType: RouteAudit['resourceType'],
  resourceId: RouteAudit['resourceId'] = () => null,
): MethodDecorator =>
  SetMetadata(ROUTE_AUDIT_METADATA, {
    action,
    resourceType,
    resourceId,
  } satisfies RouteAudit);

/**
 * `PermissionsGuard` que además audita las denegaciones de las rutas con
 * {@link AuditDenied}. No cambia ninguna decisión ni resuelve el contexto otra
 * vez. Un `401` no se audita: no hay actor ni tenant.
 */
@Injectable()
export class AuditedPermissionsGuard extends PermissionsGuard {
  /** Contexto resuelto en cada petición, también si se deniega. */
  private readonly contexts: WeakMap<object, AuthorizationContext>;

  constructor(
    @Inject(AUTHORIZATION_CONTEXT_PROVIDER)
    provider: AuthorizationContextProvider,
    evaluator: PermissionEvaluator,
    private readonly audit: AuditSink,
  ) {
    const contexts = new WeakMap<object, AuthorizationContext>();
    super(
      {
        getContext: async (request) => {
          const context = await provider.getContext(request);
          if (context) contexts.set(request as object, context);
          return context;
        },
      },
      evaluator,
    );
    this.contexts = contexts;
  }

  override async canActivate(execution: ExecutionContext): Promise<boolean> {
    try {
      return await super.canActivate(execution);
    } catch (error) {
      if (error instanceof AppException && error.code === 'FORBIDDEN') {
        this.recordDenied(execution);
      }
      throw error;
    }
  }

  private recordDenied(execution: ExecutionContext): void {
    const route = Reflect.getOwnMetadata(
      ROUTE_AUDIT_METADATA,
      execution.getHandler(),
    ) as RouteAudit | undefined;
    const request = execution
      .switchToHttp()
      .getRequest<Request<Record<string, string>>>();
    const context = this.contexts.get(request);
    if (!route || !context) return;

    const resourceId = route.resourceId(request.params);
    recordContextAudit(
      this.audit,
      context,
      {
        action: route.action,
        resourceType: route.resourceType,
        // Lo escribe el cliente: uno que no puede existir no se registra.
        resourceId: isAuditResourceId(resourceId) ? resourceId : null,
        // El recurso no se ha leído: no se sabe de qué empresa es.
        companyId: null,
      },
      denialReasonOf(context),
    );
  }
}

/** Los permisos de las rutas con `AuditDenied` son todos de tenant. */
function denialReasonOf(context: AuthorizationContext): string {
  if (!isAuthorizationContext(context)) return 'invalid_input';
  return context.scope === 'tenant'
    ? 'permission_missing'
    : 'actor_scope_not_allowed';
}

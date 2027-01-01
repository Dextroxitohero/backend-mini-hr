import type { AuditAction, AuditResourceType } from './audit-catalog';
import type { AuditEvent, AuditOutcome, NewAuditEvent } from './audit-event';

/**
 * Qué eventos puede ver quien consulta (12-audit, regla 6). Es obligatorio y
 * sale siempre del contexto del servidor, nunca de la petición.
 */
export type AuditScope =
  /** Todos los eventos del tenant. */
  | { readonly kind: 'tenant'; readonly tenantId: string }
  /** Solo los de esas empresas; los eventos sin `companyId` quedan fuera. */
  | {
      readonly kind: 'companies';
      readonly tenantId: string;
      readonly companyIds: readonly string[];
    }
  /** Solo los que tienen `tenantId = null`, nunca los de un tenant. */
  | { readonly kind: 'platform' };

/** Último evento de una página: el siguiente va justo detrás. */
export type AuditPosition = Pick<AuditEvent, 'occurredAt' | 'id'>;

/** Filtros de contracts/API.md §13.2, ya validados. Se combinan con «y». */
export interface AuditSearchQuery {
  readonly actorId?: string;
  readonly resourceType?: AuditResourceType;
  readonly resourceId?: string;
  readonly action?: AuditAction;
  readonly outcome?: AuditOutcome;
  readonly requestId?: string;
  /** Incluido. El rango es obligatorio: ninguna búsqueda queda sin acotar. */
  readonly from: Date;
  /** Excluido. */
  readonly to: Date;
  readonly descending: boolean;
  readonly limit: number;
  readonly after?: AuditPosition;
}

/**
 * Puerto de eventos guardados. Solo permite añadir y consultar: no hay forma de
 * cambiar ni borrar un evento (12-audit, regla 5).
 */
export abstract class AuditRepository {
  /** Guarda el evento con un id y una fecha que pone el adaptador. */
  abstract append(event: NewAuditEvent): Promise<AuditEvent>;

  /**
   * El evento con ese id, o `null` si no existe o está fuera del ámbito: quien
   * consulta no puede distinguirlos. No aplica ningún rango de fechas.
   */
  abstract findById(
    scope: AuditScope,
    eventId: string,
  ): Promise<AuditEvent | null>;

  /**
   * Como mucho `limit` eventos del ámbito posteriores a `after`, ordenados por
   * `occurredAt` y, si empatan, por `id`; `descending` invierte los dos. Las
   * fechas tienen precisión de milisegundos: con más, el cursor saltaría o
   * repetiría eventos.
   */
  abstract search(
    scope: AuditScope,
    query: AuditSearchQuery,
  ): Promise<readonly AuditEvent[]>;
}

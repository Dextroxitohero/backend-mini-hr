import { Injectable } from '@nestjs/common';
import { AuditSink } from '@app/audit';
import type { AuditChange } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import {
  NotificationPreferenceRepository,
  isCriticalEvent,
  resolvePreferences,
} from '@app/notifications';
import type {
  NotificationPreference,
  NotificationPreferenceSetting,
} from '@app/notifications';
import { recordContextAudit } from '../../rbac';
import { preferenceOwnerOf } from './preference-owner';
import type { PreferenceOwner } from './preference-owner';

type PreferenceDenialReason =
  'actor_scope_not_allowed' | 'critical_preference' | 'out_of_scope';

/** Sustituye las preferencias propias indicadas, lo audita y devuelve todas. */
@Injectable()
export class UpdatePreferencesUseCase {
  constructor(
    private readonly preferences: NotificationPreferenceRepository,
    private readonly audit: AuditSink,
  ) {}

  /** `preferenceOwnerOf`, que audita el 403 de un contexto de plataforma. */
  assertOwner(context: AuthorizationContext): PreferenceOwner {
    return this.audited(context, 'actor_scope_not_allowed', () =>
      preferenceOwnerOf(context),
    );
  }

  async execute(
    context: AuthorizationContext,
    settings: readonly NotificationPreferenceSetting[],
  ): Promise<NotificationPreference[]> {
    const { tenantId, userId } = this.assertOwner(context);
    this.audited(context, 'critical_preference', () =>
      assertNoCriticalDisabled(settings),
    );
    const saved = await this.preferences.save(tenantId, userId, settings);
    // Un registro ajeno es un 404 auditado. Si el adaptador no cumple el puerto
    // (p. ej. sin `before`), es un fallo suyo: 500 y ningún evento.
    const [before, after] = this.audited(context, 'out_of_scope', () =>
      [saved.before, saved.after].map((records) =>
        resolvePreferences(tenantId, userId, records),
      ),
    );
    // Lo efectivo, no lo guardado: registrar lo que ya valía no cambia nada.
    const changes = after
      .filter(({ allowed }, index) => allowed !== before[index].allowed)
      .map(({ eventType, channel }): AuditChange => ({
        field: `${eventType}.${channel}.allowed`,
        change: 'updated',
      }));
    if (changes.length > 0) this.record(context, { changes });
    return after;
  }

  /**
   * Ejecuta `check` y, si deniega, lo audita. Las denegaciones son siempre
   * `AppException`; cualquier otro error es un fallo interno y solo se propaga.
   */
  private audited<T>(
    context: AuthorizationContext,
    reason: PreferenceDenialReason,
    check: () => T,
  ): T {
    try {
      return check();
    } catch (error) {
      if (error instanceof AppException) this.record(context, {}, reason);
      throw error;
    }
  }

  private record(
    context: AuthorizationContext,
    changes: { readonly changes?: readonly AuditChange[] },
    reason?: PreferenceDenialReason,
  ): void {
    recordContextAudit(
      this.audit,
      context,
      {
        action: 'notification-preference.update',
        resourceType: 'notification-preference',
        // Se identifican por su dueño, que es el actor. En plataforma no hay.
        resourceId: context.tenantId === null ? null : context.userId,
        companyId: null,
        ...changes,
      },
      reason,
    );
  }
}

/** Un solo tipo crítico desactivado rechaza el lote completo (§12.3). */
function assertNoCriticalDisabled(
  settings: readonly NotificationPreferenceSetting[],
): void {
  const disabled = new Set(
    settings
      .filter(
        ({ eventType, allowed }) => !allowed && isCriticalEvent(eventType),
      )
      .map(({ eventType }) => eventType),
  );
  if (disabled.size === 0) return;
  throw new AppException('NOTIFICATIONS_CRITICAL_PREFERENCE', {
    status: 422,
    message: 'Las notificaciones de seguridad no se pueden desactivar.',
    details: [...disabled].map((eventType) => ({
      field: 'items',
      issue: 'critical_preference',
      eventType,
    })),
  });
}

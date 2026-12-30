interface AuthorizationContextBase {
  readonly userId: string;
  /** Empresas con alcance; vacío si aplica a todo el tenant o no aplica. */
  readonly companyIds: readonly string[];
  /** Claves de los permisos efectivos en el ámbito activo. */
  readonly permissions: readonly string[];
}

/** Identidad y permisos de la petición, resueltos siempre en el servidor. */
export type AuthorizationContext =
  | (AuthorizationContextBase & {
      readonly scope: 'platform';
      readonly tenantId: null;
    })
  | (AuthorizationContextBase & {
      readonly scope: 'tenant' | 'self';
      readonly tenantId: string;
    });

/** Token de inyección de {@link AuthorizationContextProvider}. */
export const AUTHORIZATION_CONTEXT_PROVIDER = Symbol(
  'AUTHORIZATION_CONTEXT_PROVIDER',
);

/**
 * Puerto que obtiene el contexto de autorización de una petición. `null`
 * significa sin sesión válida (401).
 *
 * Un adaptador solo puede derivarlo de una sesión verificada en el servidor;
 * nunca de identidad, tenant o permisos declarados por el cliente en
 * cabeceras, query o cuerpo.
 */
export interface AuthorizationContextProvider {
  getContext(request: unknown): Promise<AuthorizationContext | null>;
}

/**
 * Adaptador de runtime mientras no haya autenticación (ADR-004): no hay sesión
 * y no lee la petición, así que toda ruta protegida responde 401.
 */
export class NoSessionAuthorizationContextProvider implements AuthorizationContextProvider {
  getContext(): Promise<null> {
    return Promise.resolve(null);
  }
}

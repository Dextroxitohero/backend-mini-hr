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
 * Identidad verificada de la sesión en el ámbito activo. No lleva permisos: se
 * calculan con los roles de la membresía.
 *
 * `companyIds` vacío da alcance a todo el tenant. Para una membresía
 * restringida a empresas que no tiene ninguna, el adaptador no debe devolverla.
 */
export type AuthorizationIdentity = {
  readonly userId: string;
  readonly membershipId: string;
  readonly companyIds: readonly string[];
} & (
  | { readonly scope: 'platform'; readonly tenantId: null }
  | { readonly scope: 'tenant' | 'self'; readonly tenantId: string }
);

/**
 * Puerto que obtiene la identidad de una petición; `null` si no hay sesión
 * válida (401). Se aplica la misma regla: solo desde una sesión verificada en
 * el servidor, nunca de lo que declare el cliente.
 */
export abstract class AuthorizationIdentityProvider {
  abstract getIdentity(request: unknown): Promise<AuthorizationIdentity | null>;
}

/**
 * Adaptador de runtime mientras no haya autenticación (ADR-004): no hay sesión
 * y no lee la petición, así que toda ruta protegida responde 401.
 */
export class NoSessionAuthorizationIdentityProvider extends AuthorizationIdentityProvider {
  getIdentity(): Promise<null> {
    return Promise.resolve(null);
  }
}

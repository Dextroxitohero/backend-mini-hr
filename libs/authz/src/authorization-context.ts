/** Sin restricción de empresa: todo el tenant, o no aplica (plataforma). */
export interface UnrestrictedCompanyAccess {
  readonly kind: 'unrestricted';
}

/**
 * Alcance de empresa (contracts/API.md §11.5). `restricted` sin empresas es
 * inválido: esa membresía no tiene contexto y toda ruta protegida responde 403.
 */
export type CompanyAccess =
  | UnrestrictedCompanyAccess
  | { readonly kind: 'restricted'; readonly companyIds: readonly string[] };

/** Rol que aportó permisos al contexto. Informativo: no decide el acceso. */
export interface ContextRole {
  readonly id: string;
  readonly name: string;
  readonly type: 'system' | 'custom';
}

interface AuthorizationContextBase {
  readonly userId: string;
  readonly roles: readonly ContextRole[];
  /** Claves de los permisos efectivos en el ámbito activo. */
  readonly permissions: readonly string[];
}

/**
 * Identidad y permisos de la petición, resueltos siempre en el servidor. Es la
 * forma interna; la del contrato (§11.1) la da `toPublicAuthorizationContext`.
 */
export type AuthorizationContext =
  | (AuthorizationContextBase & {
      readonly scope: 'platform';
      readonly tenantId: null;
      readonly companyAccess: UnrestrictedCompanyAccess;
    })
  | (AuthorizationContextBase & {
      readonly scope: 'tenant' | 'self';
      readonly tenantId: string;
      readonly companyAccess: CompanyAccess;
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
 * El adaptador indica siempre si la membresía está restringida a empresas. Si
 * lo está y no le queda ninguna, devuelve `restricted` con la lista vacía, que
 * se deniega con 403; nunca `unrestricted`.
 */
export type AuthorizationIdentity = {
  readonly userId: string;
  readonly membershipId: string;
} & (
  | {
      readonly scope: 'platform';
      readonly tenantId: null;
      readonly companyAccess: UnrestrictedCompanyAccess;
    }
  | {
      readonly scope: 'tenant' | 'self';
      readonly tenantId: string;
      readonly companyAccess: CompanyAccess;
    }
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

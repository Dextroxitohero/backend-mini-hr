import { FieldError, FieldSpec, readField } from './fields';

export type ConfigSchema = Readonly<
  Record<string, FieldSpec<unknown, boolean>>
>;

type ValueOf<F> = F extends FieldSpec<infer T, boolean> ? T : never;
type RequiredKeys<S extends ConfigSchema> = {
  [K in keyof S]: S[K] extends FieldSpec<unknown, false> ? never : K;
}[keyof S];

/** Tipo de la configuración resultante de un esquema. */
export type ConfigOf<S extends ConfigSchema> = Readonly<
  { [K in RequiredKeys<S>]: ValueOf<S[K]> } & {
    [K in Exclude<keyof S, RequiredKeys<S>>]?: ValueOf<S[K]>;
  }
>;

export interface ConfigIssue {
  readonly key: string;
  readonly reason: string;
}

/**
 * Error de configuración. Lista todos los problemas a la vez, sin incluir
 * valores (ni secretos ni de otro tipo).
 */
export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly ConfigIssue[]) {
    super(
      `Configuración inválida (${issues.length} problema${issues.length === 1 ? '' : 's'}):\n` +
        issues.map((i) => `- ${i.key}: ${i.reason}`).join('\n'),
    );
    this.name = 'ConfigValidationError';
  }
}

export type Env = Readonly<Record<string, string | undefined>>;

/**
 * Valida y tipa la configuración. Fail-fast: si hay cualquier problema lanza
 * `ConfigValidationError` y la app no debe arrancar.
 */
export function loadConfig<S extends ConfigSchema>(
  schema: S,
  env: Env = process.env,
): ConfigOf<S> {
  const result: Record<string, unknown> = {};
  const issues: ConfigIssue[] = [];

  for (const [key, spec] of Object.entries(schema)) {
    try {
      const value = readField(spec, env[key]);
      if (value !== undefined) result[key] = value;
    } catch (error) {
      if (!(error instanceof FieldError)) throw error;
      issues.push({ key, reason: error.message });
    }
  }

  if (issues.length > 0) throw new ConfigValidationError(issues);
  return Object.freeze(result) as ConfigOf<S>;
}

export interface VariableDoc {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly secret: boolean;
  /** Default documentable; nunca existe para secretos. */
  readonly defaultValue?: string;
}

/** Describe un esquema (nombres, propósito, obligatoriedad) sin valores reales. */
export function describeSchema(schema: ConfigSchema): VariableDoc[] {
  return Object.entries(schema).map(([name, spec]) => ({
    name,
    description: spec.description,
    required: spec.required && spec.defaultValue === undefined,
    secret: spec.secret,
    ...(spec.defaultValue !== undefined && !spec.secret
      ? { defaultValue: formatDefault(spec.defaultValue) }
      : {}),
  }));
}

function formatDefault(value: unknown): string {
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value);
}

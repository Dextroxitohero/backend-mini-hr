/**
 * Puerto con los avisos ya atendidos; también es el token de Nest.
 *
 * La clave es global, `(provider, eventId)`, sin tenant: el aviso no lo trae y el
 * proveedor no repite el id entre mensajes. No guarda nada más del aviso.
 */
export abstract class ProcessedEventStore {
  abstract has(provider: string, eventId: string): Promise<boolean>;

  /** Guardar uno que ya está no es un error. */
  abstract add(provider: string, eventId: string): Promise<void>;
}

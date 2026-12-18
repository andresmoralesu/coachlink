/**
 * Quién es quien llama, según nuestras tablas (spec 005 D1: el token solo prueba identidad;
 * los permisos salen de aquí). `ambiguo` es una identidad que figura como entrenador y como
 * cliente a la vez, cosa que ninguna restricción de base de datos puede impedir entre dos
 * tablas: ante la duda se niega.
 */
export type Perfil =
  | { tipo: "entrenador"; trainerId: string }
  | { tipo: "cliente"; clientId: string }
  | { tipo: "desconocido" }
  | { tipo: "ambiguo" };

/** Los permisos son por acción, no por rol (spec 005 D7). */
export type Accion =
  | "registrar-entrenamiento"
  | "leer-entrenamientos"
  | "crear-entrenador"
  | "crear-cliente"
  | "canjear-invitacion"
  | "reemitir-invitacion";

export interface Peticion {
  perfil: Perfil;
  accion: Accion;
  /**
   * El cliente sobre cuyos datos se actúa, el de la ruta. Las acciones de cuenta no lo llevan. En
   * las de cliente, si falta no coincide con nada y la decisión es negar (falla cerrado).
   */
  clientId?: string;
  /**
   * El entrenador de ese cliente, o null si el cliente no existe. Solo hace falta en las acciones
   * sobre un cliente; si falta, no coincide con ningún entrenador y se niega.
   */
  entrenadorDelCliente?: string | null;
}

/**
 * Decide si se permite la acción. Es pura: no toca la base de datos. Todo lo que no está
 * permitido de forma explícita se niega (spec 005 D4), incluido un cliente que no existe.
 */
export function decidir({ perfil, accion, clientId, entrenadorDelCliente }: Peticion): boolean {
  // La matriz dice quién puede intentar cada acción, no cuál será el resultado: que quien ya
  // tiene perfil reciba un 409 y no un 403 lo decide la operación, que ve los datos (spec 006).
  switch (perfil.tipo) {
    case "cliente":
      switch (accion) {
        // Un cliente registra y lee, pero solo lo suyo.
        case "registrar-entrenamiento":
        case "leer-entrenamientos":
          return perfil.clientId === clientId;
        // Puede repetir el canje de su propia invitación (reintento idempotente, spec 006 C8);
        // la operación comprueba que el código sea el suyo.
        case "canjear-invitacion":
          return true;
        default:
          return false;
      }
    case "entrenador":
      switch (accion) {
        // Un entrenador lee los registros de sus clientes y reemite sus invitaciones. Nunca
        // registra: lo hace el cliente. Un cliente que no existe (null) o que no se indicó
        // (undefined) nunca coincide con un entrenador, así que se niega.
        case "leer-entrenamientos":
        case "reemitir-invitacion":
          return entrenadorDelCliente === perfil.trainerId;
        // Puede repetir 'hacerse entrenador' (reintento idempotente, spec 006 C2) y dar de alta
        // a sus clientes.
        case "crear-entrenador":
        case "crear-cliente":
          return true;
        default:
          return false;
      }
    case "desconocido":
      // Una cuenta sin perfil solo puede empezar uno: hacerse entrenador o canjear una invitación.
      return accion === "crear-entrenador" || accion === "canjear-invitacion";
    default:
      return false;
  }
}

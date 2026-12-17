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
export type Accion = "registrar-entrenamiento" | "leer-entrenamientos";

export interface Peticion {
  perfil: Perfil;
  accion: Accion;
  /** El cliente sobre cuyos datos se actúa, el de la ruta. */
  clientId: string;
  /** El entrenador de ese cliente, o null si el cliente no existe. */
  entrenadorDelCliente: string | null;
}

/**
 * Decide si se permite la acción. Es pura: no toca la base de datos. Todo lo que no está
 * permitido de forma explícita se niega (spec 005 D4), incluido un cliente que no existe.
 */
export function decidir({ perfil, accion, clientId, entrenadorDelCliente }: Peticion): boolean {
  switch (perfil.tipo) {
    case "cliente":
      // Un cliente registra y lee, pero solo lo suyo.
      return (
        (accion === "registrar-entrenamiento" || accion === "leer-entrenamientos") &&
        perfil.clientId === clientId
      );
    case "entrenador":
      // Un entrenador lee los registros de sus clientes. Nunca registra: lo hace el cliente.
      // Un cliente que no existe (null) nunca coincide con un entrenador, así que se niega.
      return accion === "leer-entrenamientos" && entrenadorDelCliente === perfil.trainerId;
    default:
      return false;
  }
}

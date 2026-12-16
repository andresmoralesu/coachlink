import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { JSONWebKeySet } from "jose";

export interface ServidorDeJwks {
  /** La URL completa del JWKS, como la publicaría el proveedor. */
  url: string;
  /** Cambia las claves publicadas: simula la rotación de claves del proveedor. */
  publicar(jwks: JSONWebKeySet): void;
  /** Hace que el proveedor conteste con ese estado HTTP y ese cuerpo en lugar del JWKS. */
  responder(estado: number, cuerpo: string): void;
  /** Hace que el proveedor acepte la petición y no conteste nunca. */
  colgar(): void;
  /** Cuántas veces han pedido el JWKS. */
  peticiones(): number;
  /** Apaga el servidor: simula que el proveedor cae. Se puede llamar más de una vez. */
  cerrar(): Promise<void>;
}

/** Un servidor HTTP local en un puerto libre que sirve un JWKS. Solo para tests. */
export async function crearServidorDeJwks(jwks: JSONWebKeySet): Promise<ServidorDeJwks> {
  let actual = jwks;
  let peticiones = 0;
  let cerrado = false;
  let falla: { estado: number; cuerpo: string } | "colgado" | undefined;
  const servidor = createServer((_peticion, respuesta) => {
    peticiones += 1;
    if (falla === "colgado") return;
    respuesta.setHeader("content-type", "application/json");
    if (falla) {
      respuesta.statusCode = falla.estado;
      respuesta.end(falla.cuerpo);
      return;
    }
    respuesta.end(JSON.stringify(actual));
  });
  await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", resolver));
  const { port } = servidor.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/.well-known/jwks.json`,
    publicar(nuevo) {
      actual = nuevo;
      falla = undefined;
    },
    responder(estado, cuerpo) {
      falla = { estado, cuerpo };
    },
    colgar() {
      falla = "colgado";
    },
    peticiones: () => peticiones,
    async cerrar() {
      if (cerrado) return;
      cerrado = true;
      servidor.closeAllConnections();
      await new Promise<void>((resolver) => servidor.close(() => resolver()));
    },
  };
}

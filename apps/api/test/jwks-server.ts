import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { JSONWebKeySet } from "jose";

export interface ServidorDeJwks {
  /** La URL completa del JWKS, como la publicaría el proveedor. */
  url: string;
  /** Cambia las claves publicadas: simula la rotación de claves del proveedor. */
  publicar(jwks: JSONWebKeySet): void;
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
  const servidor = createServer((_peticion, respuesta) => {
    peticiones += 1;
    respuesta.setHeader("content-type", "application/json");
    respuesta.end(JSON.stringify(actual));
  });
  await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", resolver));
  const { port } = servidor.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/.well-known/jwks.json`,
    publicar(nuevo) {
      actual = nuevo;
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

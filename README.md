# coachlink

Plataforma para entrenadores y clientes: registro de entrenamientos que funciona sin conexión, con variaciones semanales propuestas por IA que solo ve el entrenador.

**Estado:** en desarrollo. Lo que existe hoy es la API (`apps/api`) y los contratos que comparte con el cliente (`packages/contracts`).

## Límites conocidos

- **La API no tiene autenticación.** Quien conozca el identificador de un cliente puede leer y escribir sus registros. Mientras no exista, solo debe contener datos de prueba, nunca datos reales. La autenticación y la autorización tendrán su propia spec antes de abrir la aplicación a usuarios finales.

## Desarrollo

```powershell
pnpm install
pnpm check
```

`pnpm check` ejecuta la comprobación de tipos, el lint y los tests. Los tests que usan la base de datos necesitan `DATABASE_URL` apuntando a un Postgres local; sin ella se saltan, salvo que `REQUIRE_DB=1`, en cuyo caso fallan. Esos tests **borran tablas**: nunca los apuntes a una base con datos que quieras conservar.

## Documentación

- `docs/specs/`: qué se construye y cómo se verifica.
- `docs/adr/`: decisiones de arquitectura y su justificación.

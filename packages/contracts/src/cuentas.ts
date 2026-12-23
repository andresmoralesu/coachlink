import { z } from "zod";

/** Los errores de las rutas de cuentas e invitaciones (spec 006). Cada código tiene un solo significado. */
export const AccountErrorCode = z.enum([
  "already_has_profile",
  "invalid_code",
  "invitation_not_found",
  "invitation_expired",
  "invitation_already_used",
  "no_profile",
  "forbidden",
  "client_already_linked",
]);

export type AccountErrorCode = z.infer<typeof AccountErrorCode>;

export const AccountErrorResponse = z.object({ error: AccountErrorCode });

export type AccountErrorResponse = z.infer<typeof AccountErrorResponse>;

/** Respuesta de POST /trainers: 201 si se creó ahora, 200 si la cuenta ya era entrenador. */
export const TrainerResponse = z.object({ trainerId: z.uuid() });

export type TrainerResponse = z.infer<typeof TrainerResponse>;

/**
 * Cuerpo de POST /clients (spec 006, C4). El nombre se recorta y debe quedar con 1 a 80
 * caracteres. El correo es opcional, se recorta, se guarda en minúsculas y debe tener formato
 * válido; `null` y ausente son equivalentes. No es único ni sirve para autenticar (D10).
 */
export const CreateClientRequest = z.object({
  name: z.string().trim().min(1).max(80),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email())
    .nullish()
    .transform((email) => email ?? null),
});

export type CreateClientRequest = z.infer<typeof CreateClientRequest>;

/** Un código de invitación: 32 bytes aleatorios en base64url, sin relleno (spec 006, D3). */
const InvitationCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** El código solo se devuelve en esta respuesta: no se puede volver a obtener (spec 006, C4). */
export const CreateClientResponse = z.object({
  clientId: z.uuid(),
  code: InvitationCode,
});

export type CreateClientResponse = z.infer<typeof CreateClientResponse>;

/**
 * Cuerpo de POST /invitations/redeem. Cualquier texto es válido para el esquema: que el código
 * esté bien formado lo decide el canje, que responde `invalid_code` y respeta el orden de la
 * spec 006 (D6): formato, perfil, existencia, caducidad, uso.
 */
export const RedeemRequest = z.object({ code: z.string() });

export type RedeemRequest = z.infer<typeof RedeemRequest>;

export const RedeemResponse = z.object({ clientId: z.uuid() });

export type RedeemResponse = z.infer<typeof RedeemResponse>;

/** Respuesta de GET /me: quién eres según nuestras tablas (spec 006, C15). */
export const MeResponse = z.discriminatedUnion("role", [
  z.object({ role: z.literal("trainer"), trainerId: z.uuid() }),
  z.object({ role: z.literal("client"), clientId: z.uuid() }),
]);

export type MeResponse = z.infer<typeof MeResponse>;

/**
 * Respuesta de POST /clients/:clientId/invitations (spec 006, C13). Es el código nuevo, que como
 * el del alta solo se devuelve aquí. La petición no lleva cuerpo: cliente y entrenador salen de la
 * ruta y del token.
 */
export const ReissueInvitationResponse = z.object({ code: InvitationCode });

export type ReissueInvitationResponse = z.infer<typeof ReissueInvitationResponse>;

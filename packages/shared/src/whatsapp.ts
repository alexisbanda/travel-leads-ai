import { z } from "zod";
import { Ulid } from "./lead.js";

/**
 * Esquemas de la ingesta de WhatsApp (spec 006, ADR 0007).
 *
 * Como en `lead.ts`, las marcas de tiempo son `Date`: la conversión desde y hacia
 * los `Timestamp` de Firestore se hace en `functions/`, no aquí.
 */

/** Tipo de un mensaje entrante. Lo que el motor no distingue queda como `other`. */
export const WhatsappMessageType = z.enum([
  "text",
  "image",
  "audio",
  "video",
  "document",
  "location",
  "button",
  "interactive",
  "other",
]);
export type WhatsappMessageType = z.infer<typeof WhatsappMessageType>;

/** Estado de un mensaje saliente que notifica el BSP. */
export const WhatsappDeliveryStatus = z.enum(["sent", "delivered", "read", "failed"]);
export type WhatsappDeliveryStatus = z.infer<typeof WhatsappDeliveryStatus>;

/** Origen del mensaje cuando el viajero llega desde un anuncio o publicación (click-to-WhatsApp). */
export const WhatsappReferral = z
  .object({
    sourceType: z.enum(["ad", "post", "other"]),
    sourceId: z.string().min(1).optional(),
    ctwaClid: z.string().min(1).optional(),
    headline: z.string().optional(),
  })
  .strict();
export type WhatsappReferral = z.infer<typeof WhatsappReferral>;

/** ID de mensaje del BSP (`wamid` en la Cloud API). */
const WhatsappMessageId = z.string().min(1);

/** Mensaje entrante del viajero, normalizado por el adaptador del BSP. */
export const WhatsappInboundEvent = z
  .object({
    kind: z.literal("inbound"),
    messageId: WhatsappMessageId,
    /** `wa_id` del remitente: solo dígitos, sin `+`. */
    from: z.string().regex(/^[0-9]+$/, { message: "remitente inválido: solo dígitos, sin +" }),
    /** Hora del BSP, no la de proceso. */
    timestamp: z.date(),
    type: WhatsappMessageType,
    /** Solo en `text`, `button` o `interactive`. */
    text: z.string().optional(),
    profileName: z.string().optional(),
    referral: WhatsappReferral.optional(),
  })
  .strict();
export type WhatsappInboundEvent = z.infer<typeof WhatsappInboundEvent>;

/** Cambio de estado de un mensaje saliente, normalizado por el adaptador del BSP. */
export const WhatsappStatusEvent = z
  .object({
    kind: z.literal("status"),
    messageId: WhatsappMessageId,
    status: WhatsappDeliveryStatus,
    /** Hora del BSP, no la de proceso. */
    timestamp: z.date(),
    /** Código de error del BSP (solo en `failed`). */
    errorCode: z.number().int().optional(),
  })
  .strict();
export type WhatsappStatusEvent = z.infer<typeof WhatsappStatusEvent>;

/** Evento normalizado del adaptador de BSP (spec 006, «Contratos»). */
export const WhatsappEvent = z.discriminatedUnion("kind", [
  WhatsappInboundEvent,
  WhatsappStatusEvent,
]);
export type WhatsappEvent = z.infer<typeof WhatsappEvent>;

/** Estado de proceso de un documento de `inbox` (spec 004). Ausente = pendiente. */
export const InboxProcessStatus = z.enum(["pending", "processed", "error"]);
export type InboxProcessStatus = z.infer<typeof InboxProcessStatus>;

/**
 * Documento `inbox/{inboxId}` de WhatsApp: el evento lo escribe `whatsappWebhook` y
 * los campos de proceso (spec 004) los añade `processWhatsappInbox`.
 */
export const WhatsappInboxDoc = z
  .object({
    source: z.literal("whatsapp"),
    event: WhatsappEvent,
    receivedAt: z.date(),
    /** `receivedAt` + 7 días (TTL de `inbox`). */
    expiresAt: z.date(),
    status: InboxProcessStatus.optional(),
    leadId: Ulid.optional(),
    deduplicated: z.boolean().optional(),
    processedAt: z.date().optional(),
    attempts: z.number().int().min(0).optional(),
    /** Código del último error, sin datos personales. */
    error: z.string().optional(),
    lastAttemptAt: z.date().optional(),
    /** Detalle del resultado, p. ej. `unknown_message`. */
    detail: z.string().optional(),
  })
  .strict();
export type WhatsappInboxDoc = z.infer<typeof WhatsappInboxDoc>;

/** Prefijo común de los documentos de `inbox` de WhatsApp. */
export const WHATSAPP_INBOX_PREFIX = "wa_";
/** Prefijo de `inbox` para mensajes entrantes: `wa_in_{messageId}`. */
export const WHATSAPP_INBOUND_INBOX_PREFIX = "wa_in_";
/** Prefijo de `inbox` para estados de salientes: `wa_st_{messageId}_{status}`. */
export const WHATSAPP_STATUS_INBOX_PREFIX = "wa_st_";

/**
 * Parte de un ID de documento de Firestore derivada de un `wamid`. Los `wamid` reales van
 * en base64 y pueden contener `/`, que Firestore no admite en IDs: se sustituye cada `/`
 * por `_`. Es inyectiva porque el base64 estándar no usa `_`. El `messageId` original se
 * guarda tal cual dentro de los documentos; esto solo afecta al ID (`inbox/`, `messages/`,
 * `waOutbound/`).
 */
export function whatsappDocId(messageId: string): string {
  return messageId.replaceAll("/", "_");
}

/**
 * ID determinista del documento de `inbox` de un evento (sin la colección):
 * `wa_in_{messageId}` o `wa_st_{messageId}_{status}`, con el `messageId` pasado por
 * `whatsappDocId`. Una entrega repetida da el mismo ID.
 */
export function whatsappInboxId(event: WhatsappEvent): string {
  const id = whatsappDocId(event.messageId);
  return event.kind === "inbound"
    ? `${WHATSAPP_INBOUND_INBOX_PREFIX}${id}`
    : `${WHATSAPP_STATUS_INBOX_PREFIX}${id}_${event.status}`;
}
